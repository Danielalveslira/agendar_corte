/** Single confirmed receipt per completed appointment. No automatic assumption of payment. */
const Payments = (() => {
  const rowsFor_=userId=>DB.readAll('PAYMENTS').filter(r=>r.user_id===userId);
  function forAppointments(userId) {
    return new Map(rowsFor_(userId).map(r=>[r.appointment_id,r]));
  }
  /** What the client may see of a receipt: never the raw row (owner id, recorder, internal timestamps). */
  const receiptView_=p=>({id:p.id,appointment_id:p.appointment_id,amount:p.amount,method:p.method,date:p.date});
  function record(token,payload) {
    if(!payload||typeof payload!=='object')Utils.throwError('Pagamento inválido.','INVALID_INPUT');
    const pending=payload.state==='pending';
    const amount=pending?'':Validation.validateServicePrice(payload.amount);
    if(!pending&&(!amount||!['pix','cash','card','other'].includes(payload.method)))Utils.throwError('Informe valor positivo e forma de pagamento.','INVALID_INPUT');
    const receivedDate=pending?'':payload.date?Validation.validateDateStr(payload.date,'Data de recebimento'):Utils.todayStr();
    if(!pending&&receivedDate>Utils.todayStr())Utils.throwError('O recebimento não pode estar no futuro.','INVALID_DATE');
    const id=Validation.requireString(payload.appointment_id,'agendamento',3,80);
    const lock=LockService.getScriptLock();if(!lock.tryLock(10000))Utils.throwError('Sistema ocupado.','BUSY');
    try {
      const user=Auth.requireProfessional(token);
      const found=typeof DB.readByKey==='function'?DB.readByKey('APPOINTMENTS','appointment_id',id):DB.readAll('APPOINTMENTS').find(r=>r.appointment_id===id);
      const apt=found&&found.user_id===user.user_id?found:null;
      if(!apt)Utils.throwError('Agendamento não encontrado.','NOT_FOUND');
      const old=forAppointments(user.user_id).get(id);
      // A replay (lost response) may omit the date: then it defaults to "today", which is not a different receipt.
      if(old){if(!pending&&old.amount===amount&&old.method===payload.method&&(old.date===receivedDate||!payload.date))return receiptView_(old);Utils.throwError('Recebimento já registrado. Não é permitido sobrescrevê-lo.','PAYMENT_EXISTS');}
      if(apt.status!=='completed')Utils.throwError('Conclua o atendimento antes de registrar o recebimento.','INVALID_STATUS');
      // Benefício de fidelidade já aplicado a este atendimento: o valor recebido é o valor final registrado no resgate (o preço contratado não é alterado).
      // Valor zero só é aceito para o benefício de fidelidade de 100% (valor final registrado no resgate = 0); em qualquer outro caso o recebimento é positivo.
      if(!pending&&Number(amount)<=0){const zero=typeof Loyalty!=='undefined'?Loyalty.benefitFor(id):null;if(!zero||zero.final_cents!==0||Number(amount)!==0)Utils.throwError('Informe valor positivo e forma de pagamento.','INVALID_INPUT');}
      if(!pending&&typeof Loyalty!=='undefined'){const benefit=Loyalty.benefitFor(id);if(benefit&&Math.round(Number(amount)*100)!==benefit.final_cents)Utils.throwError('Com o benefício de fidelidade aplicado, o valor a receber é R$ '+(benefit.final_cents/100).toFixed(2).replace('.',',')+'.','BENEFIT_AMOUNT_MISMATCH');}
      if(pending){DB.updateRowByKey('APPOINTMENTS','appointment_id',id,{payment_state:'pending',updated_at:Utils.nowIso()});SpreadsheetApp.flush();AppCache.bumpAnalyticsVersion(user.user_id);Security.audit('payment_pending',id);return {state:'pending'};}
      if(apt.created_at&&/^\d{4}-\d{2}-\d{2}/.test(apt.created_at)&&receivedDate<apt.created_at.slice(0,10))Utils.throwError('Recebimento anterior ao cadastro do agendamento.','INVALID_DATE');
      const row={id:Utils.generateId('pay'),user_id:user.user_id,appointment_id:id,amount,method:payload.method,date:receivedDate,created_at:Utils.nowIso(),recorded_by:user.user_id};
      DB.appendRows('PAYMENTS',[row]);SpreadsheetApp.flush();AppCache.bumpAnalyticsVersion(user.user_id);Security.audit('payment_recorded',row.id);return receiptView_(row);
    } finally {lock.releaseLock();}
  }
  function attach(rows,userId){const payments=forAppointments(userId);return rows.map(r=>Object.assign({},r,{payment:payments.get(r.appointment_id)||null}));}
  // Same predicate as Analytics: a confirmed receipt has a well-formed amount and belongs to one of the owner's completed appointments.
  const cents_=amount=>/^\d+(\.\d{1,2})?$/.test(String(amount))?Math.round(Number(amount)*100):null;
  /** Confirmed receipts dated today (by receipt date, whichever day the service happened) plus what is still unrecorded. */
  function overview(userId,today,completed) {
    const rows=rowsFor_(userId),payments=new Map(rows.map(r=>[r.appointment_id,r])),completedIds=new Set(completed.map(a=>a.appointment_id));
    let receivedTodayCents=0,receivedTodayCount=0;
    rows.forEach(p=>{const c=cents_(p.amount);if(p.date===today&&c!==null&&completedIds.has(p.appointment_id)){receivedTodayCents+=c;receivedTodayCount++;}});
    const recentFrom=Utils.addDays(today,-UNRECORDED_WINDOW_DAYS);
    const toRecord=completed.filter(a=>!payments.has(a.appointment_id)&&(a.payment_state==='pending'||a.appointment_date>=recentFrom));
    return {receivedTodayCents,receivedTodayCount,toRecordCount:toRecord.length,pendingExplicitCount:toRecord.filter(a=>a.payment_state==='pending').length};
  }
  /** Completed appointments without a confirmed receipt: explicit "pending" ones and recent ones nobody registered. */
  const UNRECORDED_WINDOW_DAYS=60;
  function unrecordedFilter_(userId,today,rows) {
    const payments=forAppointments(userId),recentFrom=Utils.addDays(today,-UNRECORDED_WINDOW_DAYS);
    return rows.filter(a=>a.status==='completed'&&!payments.has(a.appointment_id)&&(a.payment_state==='pending'||a.appointment_date>=recentFrom));
  }
  return {record,attach,overview,unrecordedFilter:unrecordedFilter_};
})();
