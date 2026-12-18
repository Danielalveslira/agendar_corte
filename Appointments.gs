/**
 * Appointments.gs — Criação transacional, trava de 1 agendamento ativo por usuário e gestão.
 */

const Appointments = (function () {
  const ACTIVE_STATUSES = ['scheduled', 'confirmed'];

  function isActiveStatus_(status) {
    return ACTIVE_STATUSES.indexOf(String(status || '').toLowerCase()) !== -1;
  }

  /* Contratos de resposta por consumidor. Nenhuma linha crua de APPOINTMENTS sai do backend:
   * cliente: só o próprio agendamento (sem telefone, sem ids internos, sem trilha de operações);
   * profissional: dados operacionais da própria agenda (sem token de confirmação, ids de cliente/requisição,
   *   operações, autoria de status, campanha de origem); Modo TV e IA têm projeções próprias (Code.gs/Conversation.gs). */
  const AGENDA_COLUMNS=['appointment_id','user_id','appointment_date','start_time','end_time','status','customer_name','customer_phone','service_id','service_name','service_price','payment_state'];
  function priceOrNull_(value) {return value===''||value==null?null:Number(value);}
  function paymentView_(payment) {
    return payment?{amount:payment.amount,method:payment.method,date:payment.date}:null;
  }
  function professionalView_(apt,payment) {
    const view={
      appointment_id:apt.appointment_id,
      appointment_date:apt.appointment_date,
      start_time:apt.start_time,
      end_time:apt.end_time,
      status:apt.status,
      customer_name:apt.customer_name,
      customer_phone:apt.customer_phone||'',
      service_id:apt.service_id||'',
      service_name:apt.service_name||'',
      service_price:apt.service_price===''||apt.service_price==null?null:apt.service_price,
      payment_state:apt.payment_state||''
    };
    if(payment!==undefined)view.payment=paymentView_(payment);
    return view;
  }
  function withPayments_(rows,userId) {
    return Payments.attach(rows,userId).map(r=>professionalView_(r,r.payment));
  }
  function formatBookingResponse_(apt, proUser) {
    return {
      appointment_id: apt.appointment_id,
      appointment_date: apt.appointment_date,
      start_time: apt.start_time,
      end_time: apt.end_time,
      service_id: apt.service_id || "default",
      service_name: apt.service_name || "Corte de cabelo",
      service_price: priceOrNull_(apt.service_price),
      revision: apt.last_request_id || apt.request_id || "legacy",
      status: apt.status,
      confirmation_token: apt.confirmation_token,
      professional: proUser ? Users.toPublicView(proUser) : null
    };
  }

  function activeFor_(rows,userId) {
    return upcomingFor_(rows,userId)[0]||null;
  }
  function upcomingFor_(rows,userId) {
    const today=Utils.todayStr(),now=Utils.nowMinutes();
    const day=Date.parse(today+'T00:00:00Z');
    return rows.filter(r=>{
      if(!isActiveStatus_(r.status)||r.client_user_id!==userId)return false;
      const days=(Date.parse(r.appointment_date+'T00:00:00Z')-day)/86400000;
      return days*1440+Utils.timeToMinutes(r.end_time)-now>0;
    })
      .sort((a,b)=>(a.appointment_date+' '+a.start_time).localeCompare(b.appointment_date+' '+b.start_time));
  }
  const readCols_ = (sheet, cols) => typeof DB.readColumns === 'function' ? DB.readColumns(sheet, cols) : DB.readAll(sheet);
  const readByKey_ = (sheet, key, val) => typeof DB.readByKey === 'function' ? DB.readByKey(sheet, key, val) : (DB.readAll(sheet).find(r => String(r[key]) === String(val)) || null);
  function getUpcomingForUser(user) {
    return DB.withReadMemo(()=>upcomingFor_(DB.readAll('APPOINTMENTS'),user.user_id).map(apt=>formatBookingResponse_(apt,Users.findById(apt.user_id))));
  }
  function getMyActiveAppointment(authToken) {
    const user=Auth.requireAuth(authToken);
    return getActiveForUser(user);
  }
  function getActiveForUser(user) {
    return getUpcomingForUser(user)[0] || null;
  }
  function requestId_(value) {
    if(typeof value!=='string'||!/^[a-zA-Z0-9_-]{16,80}$/.test(value)) Utils.throwError('Identificador de operação inválido.','INVALID_INPUT');
    return value;
  }
  function withLock_(handler) {
    const lock=LockService.getScriptLock();
    if(!lock.tryLock(10000)) Utils.throwError('Sistema ocupado. Tente novamente.','BUSY');
    try {return DB.withReadMemo(handler);} finally {lock.releaseLock();}
  }
  function validateQuote_(payload,price) {
    if(Object.prototype.hasOwnProperty.call(payload,'expected_price')&&payload.expected_price!==price) Utils.throwError('O preço do serviço mudou. Consulte o valor e confirme novamente.','PRICE_CHANGED');
  }
  function createAppointment(authToken,payload) {
    if(!payload||typeof payload!=='object') Utils.throwError('Dados inválidos.','INVALID_INPUT');
    const req=requestId_(payload.request_id);
    const date=Validation.validateDateStr(payload.date,'Data');
    const time=Validation.validateTimeStr(payload.start_time,'Horário',false);
    const booking=withLock_(function(){
      const user=Auth.requireAuth(authToken);
      const pro=Availability.resolveProfessional(payload.slug||'');
      if(payload.origin_slug&& !Users.colleagues(Availability.resolveProfessional(payload.origin_slug)).some(p=>p.user_id===pro.user_id)) Utils.throwError('Profissional não pertence mais ao estabelecimento.','FORBIDDEN');
      const fresh=Users.findById(pro.user_id,true);
      if(!Users.isPublicProfessional(fresh)) Utils.throwError('Profissional indisponível.','NOT_FOUND');
      const rows=DB.readAll('APPOINTMENTS');
      const duplicate=rows.find(r=>r.client_user_id===user.user_id&&r.request_id===req);
      if(duplicate) {
        if(duplicate.user_id!==pro.user_id||duplicate.appointment_date!==date||duplicate.start_time!==time||(payload.service_id&&duplicate.service_id!==payload.service_id)||!isActiveStatus_(duplicate.status)) Utils.throwError('Solicitação já utilizada.','REQUEST_USED');
        return formatBookingResponse_(duplicate,fresh);
      }
      if(activeFor_(rows,user.user_id)) Utils.throwError('Você já possui um agendamento ativo.','ACTIVE_BOOKING_EXISTS');
      const service=Rules.service(pro.user_id,payload.service_id,true);
      validateQuote_(payload,service.price);
      const timeline=Availability.computeDayTimeline(pro.user_id,date,true,service.id);
      const slot=timeline.slots.find(s=>s.time===time&&s.status==='available');
      if(!slot) Utils.throwError('Horário indisponível. Escolha outro.','SLOT_TAKEN');
      const now=Utils.nowIso();
      const campaignId=user.role==='client'?AdEvents.attribute(payload.ad_token||'',pro.user_id,user.user_id):'';
      const apt={appointment_id:Utils.generateId('apt'),user_id:pro.user_id,customer_name:user.name,customer_phone:user.phone||'',appointment_date:date,start_time:time,end_time:slot.endTime,status:'scheduled',confirmation_token:Utils.generateConfirmationToken(),created_at:now,updated_at:now,client_user_id:user.user_id,request_id:req,last_request_id:req,service_id:service.id,service_name:service.name,service_category_id:service.category_id||'',service_category_name:service.category_name||'',service_price:service.price==null?'':Number(service.price).toFixed(2),status_changed_at:now,status_changed_by:user.user_id,status_reason:'created',operation_ids:JSON.stringify([req]),last_operation:'create',ad_campaign_id:campaignId};
      DB.appendRows('APPOINTMENTS',[apt]);SpreadsheetApp.flush();AppCache.invalidateDaySlots(pro.user_id,date);AppCache.bumpPlatformVersion(['campaigns','analytics']);Security.audit('appointment_created',apt.appointment_id);
      if(typeof Waitlist!=='undefined')Waitlist.onBooked(user.user_id,apt);   // encerra a solicitação de espera compatível (nunca lança)
      return formatBookingResponse_(apt,fresh);
    });
    return {booking};
  }
  function change_(authToken,appointmentId,kind,payload) {
    const req=requestId_(payload && payload.request_id);
    const id=Validation.requireString(appointmentId,'agendamento',3,80);
    return withLock_(function(){
      const user=Auth.requireAuth(authToken);
      if(kind==='reschedule'&&payload.origin_slug&&!Users.colleagues(Availability.resolveProfessional(payload.origin_slug)).some(p=>p.slug===payload.context_slug)) Utils.throwError('Contexto profissional mudou.','FORBIDDEN');
      const found=readByKey_('APPOINTMENTS','appointment_id',id);
      const apt=found && found.client_user_id===user.user_id ? found : null;
      if(!apt) Utils.throwError('Agendamento não localizado.','NOT_FOUND');
      const ids=JSON.parse(apt.operation_ids||'[]');
      if(ids.indexOf(req)!==-1) {
        if(apt.last_request_id!==req||apt.last_operation!==kind||(kind==='reschedule'&&(apt.appointment_date!==payload.date||apt.start_time!==payload.start_time||(payload.service_id&&apt.service_id!==payload.service_id)))) Utils.throwError('Solicitação já utilizada.','REQUEST_USED');
        return kind==='cancel'?{cancelled:apt.status==='cancelled',appointment_id:id}:{booking:formatBookingResponse_(apt,Users.findById(apt.user_id))};
      }
      if(ids.length>=100) Utils.throwError('Limite de alterações atingido. Fale com o profissional.','LIMIT');
      if(!isActiveStatus_(apt.status)) Utils.throwError('Agendamento não está ativo.','INVALID_STATUS');
      if(payload.revision!==undefined && payload.revision!==(apt.last_request_id||apt.request_id||'legacy')) Utils.throwError('Agendamento foi alterado. Consulte novamente.','STALE_ACTION');
      Rules.checkChange(apt,kind);
      const patch={last_request_id:req,last_operation:kind,operation_ids:JSON.stringify(ids.concat([req])),updated_at:Utils.nowIso()};
      const oldDate=apt.appointment_date;
      if(kind==='cancel') Object.assign(patch,{status:'cancelled',status_changed_at:patch.updated_at,status_changed_by:user.user_id,status_reason:'client_cancelled'});
      else {
        const date=Validation.validateDateStr(payload.date,'Data');
        const time=Validation.validateTimeStr(payload.start_time,'Horário',false);
        const pro=Users.findById(apt.user_id,true);
        CommercialPolicy.requireEligible(pro);
        const service=Rules.service(apt.user_id,payload.service_id||apt.service_id||undefined,true);
        const price=service.id===apt.service_id?(apt.service_price===''||apt.service_price==null?null:Number(apt.service_price)):service.price;
        validateQuote_(payload,price);
        const tl=Availability.computeDayTimeline(apt.user_id,date,true,service.id,apt.appointment_id);
        const slot=tl.slots.find(s=>s.time===time&&s.status==='available');
        if(!slot) Utils.throwError('Novo horário indisponível. Seu horário original foi mantido.','SLOT_TAKEN');
        Object.assign(patch,{appointment_date:date,start_time:time,end_time:slot.endTime,service_id:service.id,service_name:service.id===apt.service_id?apt.service_name:service.name,service_category_id:service.id===apt.service_id?apt.service_category_id:service.category_id||'',service_category_name:service.id===apt.service_id?apt.service_category_name:service.category_name||'',rescheduled_at:patch.updated_at,service_price:service.id===apt.service_id?(apt.service_price||''):(service.price==null?'':Number(service.price).toFixed(2)),status:'scheduled',status_changed_at:patch.updated_at,status_changed_by:user.user_id,status_reason:'rescheduled'});
      }
      // Intenção de e-mail gravada na MESMA escrita da linha (outbox): nenhum envio aqui, nenhuma escrita extra, nunca falha a operação.
      if(typeof Notifications!=='undefined')Object.assign(patch,Notifications.recordIntent(apt,kind==='cancel'?'cancelled':'rescheduled',{revision:req,at:patch.updated_at,after:Object.assign({},apt,patch)}));
      // Vaga liberada (diário da lista de espera) gravada na MESMA escrita: só existe se a mudança for persistida.
      if(typeof Waitlist!=='undefined')Object.assign(patch,Waitlist.recordRelease(apt,kind==='cancel'?'cancelled':'rescheduled',{revision:req,at:patch.updated_at}));
      const updated=DB.updateRowByKey('APPOINTMENTS','appointment_id',id,patch);
      if(!updated) Utils.throwError('Agendamento não localizado.','NOT_FOUND');
      SpreadsheetApp.flush();AppCache.invalidateDaySlots(apt.user_id,oldDate);
      if(updated.appointment_date!==oldDate) AppCache.invalidateDaySlots(apt.user_id,updated.appointment_date);
      if(kind==='reschedule'&&typeof Waitlist!=='undefined')Waitlist.onBooked(user.user_id,updated);
      AppCache.bumpPlatformVersion(['campaigns','analytics']);
      Security.audit(kind==='cancel'?'appointment_cancelled':'appointment_rescheduled',id);
      return kind==='cancel'?{cancelled:true,appointment_id:id}:{booking:formatBookingResponse_(updated,Users.findById(apt.user_id))};
    });
  }
  function cancelMyAppointment(authToken,id,payload) {return change_(authToken,id,'cancel',payload);}
  function reschedule(authToken,id,payload) {return change_(authToken,id,'reschedule',payload);}
  /** Owner-scoped read for rescheduling: the caller's own active, upcoming appointment frees its own slot (excludeId). Never writes.
   *  Foreign and unknown ids share one NOT_FOUND so appointment ids cannot be probed. */
  function rescheduleRead_(authToken,appointmentId,read) {
    const id=Validation.requireString(appointmentId,'agendamento',3,80);
    return DB.withReadMemo(function(){
      const user=Auth.requireAuth(authToken);
      const found=readByKey_('APPOINTMENTS','appointment_id',id);
      const apt=found&&found.client_user_id===user.user_id?found:null;
      if(!apt) Utils.throwError('Agendamento não localizado.','NOT_FOUND');
      if(!isActiveStatus_(apt.status)||!upcomingFor_([apt],user.user_id).length) Utils.throwError('Agendamento não está ativo.','INVALID_STATUS');
      const pro=Users.findById(apt.user_id,true);
      if(!pro||!Users.isPublicProfessional(pro)) Utils.throwError('Profissional indisponível.','NOT_FOUND');
      return read(pro.slug,apt.service_id||undefined,apt.appointment_id);
    });
  }
  function rescheduleMonth(authToken,appointmentId,monthKey) {
    return rescheduleRead_(authToken,appointmentId,(slug,serviceId,excludeId)=>Availability.getMonthAvailability(slug,monthKey,serviceId,excludeId));
  }
  function rescheduleDay(authToken,appointmentId,dateStr) {
    return rescheduleRead_(authToken,appointmentId,(slug,serviceId,excludeId)=>Availability.getPublicDaySlots(slug,dateStr,serviceId,excludeId));
  }
  function getByConfirmationToken(token) {
    const code=Validation.requireString(token,'código',6,20).toUpperCase();
    Security.limit('lookup',code,8,60,1500);
    const apt=readByKey_('APPOINTMENTS','confirmation_token',code);
    if(!apt) Utils.throwError('Agendamento não localizado.','NOT_FOUND');
    const pro=Users.findById(apt.user_id);
    return {appointment_date:apt.appointment_date,start_time:apt.start_time,end_time:apt.end_time,status:apt.status,professional:pro?{name:pro.name}:null};
  }

  const isEnded_=(apt,today,now)=>apt.appointment_date<today||(apt.appointment_date===today&&apt.end_time<=now);
  function nextView_(apt,today,now) {
    return {
      appointment_id: apt.appointment_id,
      appointment_date: apt.appointment_date,
      start_time: apt.start_time,
      end_time: apt.end_time,
      status: apt.status,
      customer_name: apt.customer_name,
      service_name: apt.service_name||'',
      // Contracted value as recorded on the appointment; never inferred from today's catalog.
      service_price: apt.service_price===''||apt.service_price==null?null:apt.service_price,
      // Clock only: the status field says nothing about whether the service already started.
      time_elapsed: apt.appointment_date===today&&apt.start_time<=now
    };
  }
  /** Home summary. Every figure is derived from persisted rows: counts by status, real free intervals and receipts by receipt date. */
  function buildDashboardForUser(user) {
    const tz=Utils.getTimezone(), today=Utils.todayStr(tz), now=Utils.nowTimeStr(tz);
    const all=readCols_('APPOINTMENTS',AGENDA_COLUMNS).filter(r=>r.user_id===user.user_id);
    const byTime=(a,b)=>(a.appointment_date+' '+a.start_time).localeCompare(b.appointment_date+' '+b.start_time);
    const todays=all.filter(r=>r.appointment_date===today).sort(byTime);
    const active=todays.filter(r=>isActiveStatus_(r.status));
    const upcoming=all.filter(r=>isActiveStatus_(r.status)&&!isEnded_(r,today,now)).sort(byTime);
    const next=upcoming.find(r=>r.appointment_date===today)||null;
    const later=next?null:upcoming.find(r=>r.appointment_date>today)||null;
    const plan=Availability.professionalDay(user.user_id,today,todays);
    const money=Payments.overview(user.user_id,today,all.filter(r=>r.status==='completed'));
    return {
      date: today,
      nextAppointment: next?nextView_(next,today,now):null,
      nextDayAppointment: later?nextView_(later,today,now):null,
      bookedTodayCount: active.length,
      completedTodayCount: todays.filter(r=>r.status==='completed').length,
      dayState: plan.state,
      dayClosedReason: plan.closedReason,
      freeMinutesRemaining: plan.freeMinutes,
      receivedTodayCents: money.receivedTodayCents,
      receivedTodayCount: money.receivedTodayCount,
      toReviewCount: all.filter(r=>r.status==='expired').length,
      paymentsToRecordCount: money.toRecordCount,
      paymentsPendingExplicitCount: money.pendingExplicitCount
    };
  }

  function buildDayAgendaForUser(user, dateStr) {
    const validDate = Validation.validateDateStr(dateStr, 'Data');
    const rows = readCols_('APPOINTMENTS',AGENDA_COLUMNS).filter(function (r) {
      return r.user_id === user.user_id && r.appointment_date === validDate;
    });

    rows.sort(function (a, b) { return a.start_time < b.start_time ? -1 : 1; });
    const today=Utils.todayStr(),now=Utils.nowTimeStr();
    const items=withPayments_(rows,user.user_id).map(r=>{
      const ended=isEnded_(r,today,now);
      return Object.assign(r,{can_mark_no_show:ended,started:r.appointment_date<today||(r.appointment_date===today&&r.start_time<=now),needs_result:r.status==='expired'||(isActiveStatus_(r.status)&&ended)});
    });
    return { date: validDate, appointments: items, plan: Availability.professionalDay(user.user_id,validDate,rows) };
  }

  function getAdminDayAgenda(authToken, dateStr) {
    const user = Auth.requireProfessional(authToken);
    return buildDayAgendaForUser(user, dateStr);
  }

  function updateStatusAdmin(authToken, appointmentId, newStatus) {
    const user = Auth.requireProfessional(authToken);
    const validStatus = Validation.validateAppointmentStatus(newStatus);
    const cleanId = Validation.requireString(appointmentId, 'ID do agendamento', 3, 60);

    const lock = LockService.getScriptLock();
    if (!lock.tryLock(10000)) Utils.throwError('Sistema ocupado. Tente novamente.', 'BUSY');

    try {
      const apt = readByKey_('APPOINTMENTS', 'appointment_id', cleanId);

      // Unknown and foreign ids are indistinguishable (same code, same message): ids of other accounts cannot be probed.
      if (!apt || apt.user_id !== user.user_id) Utils.throwError('Agendamento não encontrado.', 'NOT_FOUND');
      const transitions={scheduled:['confirmed','completed','cancelled','no_show'],confirmed:['completed','cancelled','no_show'],expired:['completed','no_show'],completed:[],cancelled:[],no_show:[]};
      if(validStatus==='completed' && apt.status!=='completed' && Rules.minutesUntil(apt.appointment_date,apt.start_time)>0) Utils.throwError('Não é possível concluir um atendimento futuro.','INVALID_STATUS');
      if(validStatus==='no_show' && Rules.minutesUntil(apt.appointment_date,apt.end_time)>0) Utils.throwError('Registre a ausência após o horário do atendimento.','INVALID_STATUS');
      if(validStatus==='confirmed'&&Rules.minutesUntil(apt.appointment_date,apt.end_time)<=0) Utils.throwError('Atendimento passado. Registre o resultado.','INVALID_STATUS');
      if(apt.status===validStatus) return professionalView_(apt);
      if(!(transitions[apt.status]||[]).includes(validStatus)) Utils.throwError('Transição de status inválida.','INVALID_STATUS');

      const transitionId = Utils.generateId("admin"), changedAt = Utils.nowIso();
      const patch = {
        status: validStatus,
        completed_at:validStatus==='completed'?changedAt:apt.completed_at||'',
        status_changed_at:changedAt,status_changed_by:user.user_id,status_reason:"professional_review",
        last_request_id: transitionId,
        last_operation: "admin_status",
        updated_at: changedAt
      };
      // Somente transições legítimas e efetivas geram intenção (a repetição do mesmo status retorna antes, sem escrita).
      const notifyKind={confirmed:'confirmed',cancelled:'cancelled',completed:'review'}[validStatus];
      if(notifyKind&&typeof Notifications!=='undefined')Object.assign(patch,Notifications.recordIntent(apt,notifyKind,{revision:transitionId,at:changedAt}));
      if(validStatus==='cancelled'&&typeof Waitlist!=='undefined')Object.assign(patch,Waitlist.recordRelease(apt,'cancelled',{revision:transitionId,at:changedAt}));
      const updated = DB.updateRowByKey('APPOINTMENTS', 'appointment_id', cleanId, patch);

      SpreadsheetApp.flush();
      AppCache.invalidateDaySlots(user.user_id, apt.appointment_date);
      AppCache.bumpPlatformVersion(['campaigns','analytics']);
      Reputation.invalidate(user.user_id);
      Security.audit("appointment_status_changed",apt.appointment_id);
      // Fidelidade: um crédito por atendimento efetivamente concluído (idempotente; falha é curada pela reconciliação e nunca bloqueia a conclusão).
      if(validStatus==='completed'&&typeof Loyalty!=='undefined')Loyalty.onCompleted(updated);
      return professionalView_(updated);
    } finally {
      lock.releaseLock();
    }
  }

  function getExpired(authToken,page) {
    const user=Auth.requireProfessional(authToken), size=20;
    const rows=readCols_('APPOINTMENTS',AGENDA_COLUMNS).filter(r=>r.user_id===user.user_id&&r.status==='expired').sort((a,b)=>(b.appointment_date+' '+b.start_time).localeCompare(a.appointment_date+' '+a.start_time));
    const totalPages=Math.max(1,Math.ceil(rows.length/size)), current=Math.min(totalPages,Math.max(1,parseInt(page,10)||1));
    return {items:withPayments_(rows.slice((current-1)*size,current*size),user.user_id),page:current,totalPages,total:rows.length};
  }

  function pageOf_(rows,page,size) {
    const totalPages=Math.max(1,Math.ceil(rows.length/size)), current=Math.min(totalPages,Math.max(1,parseInt(page,10)||1));
    return {rows:rows.slice((current-1)*size,current*size),page:current,totalPages,total:rows.length};
  }
  const byRecent_=(a,b)=>(b.appointment_date+' '+b.start_time).localeCompare(a.appointment_date+' '+a.start_time);
  /** Past appointments of the caller's own agenda, newest first, 20 per page. filter: all | completed | cancelled | no_show */
  function getHistory(authToken,filter,page) {
    const user=Auth.requireProfessional(authToken), today=Utils.todayStr(), now=Utils.nowTimeStr();
    const kind=['completed','cancelled','no_show'].includes(filter)?filter:'all';
    const rows=readCols_('APPOINTMENTS',AGENDA_COLUMNS).filter(r=>r.user_id===user.user_id&&['completed','cancelled','no_show'].includes(r.status)&&(kind==='all'||r.status===kind)&&(r.status==='cancelled'||isEnded_(r,today,now))).sort(byRecent_);
    const slice=pageOf_(rows,page,20);
    return {items:withPayments_(slice.rows,user.user_id),page:slice.page,totalPages:slice.totalPages,total:slice.total,filter:kind};
  }
  /** Completed appointments still without a confirmed receipt (explicit pending ones plus recent unregistered ones). */
  function getToRecord(authToken,page) {
    const user=Auth.requireProfessional(authToken), today=Utils.todayStr();
    const rows=Payments.unrecordedFilter(user.user_id,today,readCols_('APPOINTMENTS',AGENDA_COLUMNS).filter(r=>r.user_id===user.user_id)).sort(byRecent_);
    const slice=pageOf_(rows,page,20);
    return {items:withPayments_(slice.rows,user.user_id),page:slice.page,totalPages:slice.totalPages,total:slice.total};
  }

  return {
    getHistory: getHistory,
    getToRecord: getToRecord,
    getMyActiveAppointment: getMyActiveAppointment,
    getActiveForUser: getActiveForUser,
    getUpcomingForUser: getUpcomingForUser,
    reschedule: reschedule,
    rescheduleMonth: rescheduleMonth,
    rescheduleDay: rescheduleDay,
    createAppointment: createAppointment,
    cancelMyAppointment: cancelMyAppointment,
    getByConfirmationToken: getByConfirmationToken,
    buildDashboardForUser: buildDashboardForUser,
    buildDayAgendaForUser: buildDayAgendaForUser,
    getAdminDayAgenda: getAdminDayAgenda,
    updateStatusAdmin: updateStatusAdmin,
    getExpired:getExpired
  };
})();
