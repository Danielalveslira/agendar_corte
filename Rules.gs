/** Professional-specific configuration. Existing schedules retain their duration by default. */
const Rules = (function () {
  function config(userId, fresh) {
    const key='rules_'+userId;
    const cached=!fresh && AppCache.get(key);
    if(cached) return cached;
    const row=(typeof DB.readByKey==='function'?DB.readByKey('PROFESSIONAL_SETTINGS','user_id',userId):DB.readAll('PROFESSIONAL_SETTINGS').find(r=>r.user_id===userId))||{};
    const global=Number(DB.getSettings().max_advance_days)||45;
    const number=(v,def,min,max)=>v!=='' && v!=null && Number.isInteger(Number(v)) && Number(v)>=min && Number(v)<=max ? Number(v):def;
    const result={min_advance_minutes:number(row.min_advance_minutes,0,0,10080),max_advance_days:number(row.max_advance_days,Math.max(1,Math.min(180,global)),1,180),cancel_min_minutes:number(row.cancel_min_minutes,0,0,10080),reschedule_min_minutes:number(row.reschedule_min_minutes,0,0,10080)};
    AppCache.put(key,result,120);return result;
  }
  function catalog(userId) {
    const rows=DB.readAll('SERVICES').filter(r=>r.user_id===userId);
    const categories=new Map(DB.readAll('SERVICE_CATEGORIES').filter(r=>r.user_id===userId).map(r=>[r.id,r.name]));
    const items=rows.filter(r=>r.archived!=='true').map((r,i)=>({id:r.id,updated_at:r.updated_at||'',name:r.name,category_id:r.category_id||'',category_name:categories.get(r.category_id)||'',audience:ServiceAudience.normalize(r.audience)||'',audience_suggested:ServiceAudience.normalize(r.audience)?'':ServiceAudience.infer(r.name,categories.get(r.category_id)),duration:Number(r.duration),price:r.price===''||r.price==null||!Number.isFinite(Number(r.price))||Number(r.price)<0?null:Number(r.price),enabled:r.enabled==='true',sort_order:r.sort_order===''||r.sort_order==null?i:Number(r.sort_order)}));
    return {configured:rows.length>0,items:items.sort((a,b)=>a.sort_order-b.sort_order)};
  }
  function adminServices(userId) {return catalog(userId).items;}
  function services(userId,fresh) {
    const key='services_v8_'+userId, cached=!fresh&&AppCache.get(key);
    if(cached)return cached;
    const data=catalog(userId);
    const result=data.configured?data.items.filter(r=>r.enabled):[{id:'default',name:'Corte de cabelo',duration:null,price:null}];
    AppCache.put(key,result,120);return result;
  }
  function service(userId,id,fresh) {
    const list=services(userId,fresh);
    const selected=list.find(s=>s.id===(id||'default')) || (!id && list.length ? list[0]:null);
    if(!selected || (selected.duration!==null && (!Number.isInteger(selected.duration)||selected.duration<10||selected.duration>240))) Utils.throwError('Escolha um serviço disponível.','INVALID_SERVICE');
    return selected;
  }
  function minutesUntil(date,time) {
    const tz=Utils.getTimezone(), today=Utils.todayStr(tz);
    const days=(Date.parse(date+'T00:00:00Z')-Date.parse(today+'T00:00:00Z'))/86400000;
    return days*1440+Utils.timeToMinutes(time)-Utils.nowMinutes(tz);
  }
  function checkChange(appointment,kind) {
    const cfg=config(appointment.user_id,true);
    if(minutesUntil(appointment.appointment_date,appointment.start_time)<=(kind==='cancel'?cfg.cancel_min_minutes:cfg.reschedule_min_minutes)) Utils.throwError('Prazo para esta alteração encerrado. Fale com o profissional.','DEADLINE');
  }
  function save(token,payload) {
    const user=Auth.requireProfessional(token);
    const fields=['min_advance_minutes','max_advance_days','cancel_min_minutes','reschedule_min_minutes'];
    const row={user_id:user.user_id};
    fields.forEach(k=>{
      const n=Number(payload && payload[k]);
      if(!Number.isInteger(n)||n<(k==='max_advance_days'?1:0)||n>(k==='max_advance_days'?180:10080)) Utils.throwError('Regra inválida.','INVALID_INPUT');
      row[k]=String(n);
    });
    const lock=LockService.getScriptLock();if(!lock.tryLock(10000)) Utils.throwError('Sistema ocupado.','BUSY');
    try {
      if(!DB.updateRowByKey('PROFESSIONAL_SETTINGS','user_id',user.user_id,row)) DB.appendRows('PROFESSIONAL_SETTINGS',[row]);
      SpreadsheetApp.flush();AppCache.remove('rules_'+user.user_id);AppCache.invalidateUserSchedule(user.user_id);
      return row;
    } finally {lock.releaseLock();}
  }
  function saveServices(token,list) {
    if(!Array.isArray(list)||list.length>20) Utils.throwError('Informe até 20 serviços.','INVALID_INPUT');
    const lock=LockService.getScriptLock();if(!lock.tryLock(10000)) Utils.throwError('Sistema ocupado.','BUSY');
    try {
      const user=Auth.requireProfessional(token), now=Utils.nowIso();
      const previous=DB.readAll('SERVICES').filter(r=>r.user_id===user.user_id);
      const names=new Set(), ids=new Set();
      const categories=DB.readAll('SERVICE_CATEGORIES').filter(r=>r.user_id===user.user_id), newCategories=[];
      const rows=list.map((s,index)=>{
        if(!s||typeof s!=='object') Utils.throwError('Serviço inválido.','INVALID_INPUT');
        const name=Validation.requireString(s.name,'nome do serviço',2,60), duration=Number(s.duration);
        const normalized=name.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
        if(names.has(normalized)||!Number.isInteger(duration)||duration<10||duration>240||typeof s.enabled!=='boolean') Utils.throwError('Serviço inválido ou duplicado.','INVALID_INPUT');
        names.add(normalized);
        const old=s.id?previous.find(r=>r.id===s.id&&r.archived!=='true'):null;
        if(s.id&&(!old||ids.has(s.id))) Utils.throwError('Serviço inválido ou desatualizado. Atualize a página.','INVALID_SERVICE');
        const id=old?old.id:Utils.generateId('svc');ids.add(id);
        const price=Validation.validateServicePrice(s.price);
        // Omitted audience keeps what was registered; it is never inferred and persisted behind the professional's back.
        const audience=s.audience===undefined?(ServiceAudience.normalize(old&&old.audience)||''):ServiceAudience.normalize(s.audience);
        if(audience===null) Utils.throwError('Público atendido inválido.','INVALID_INPUT');
        const categoryName=Validation.sanitizeText(s.category_name===undefined?(categories.find(c=>old&&c.id===old.category_id)||{}).name:s.category_name,60);
        let category=categoryName&&categories.find(c=>c.name.toLowerCase()===categoryName.toLowerCase());
        if(categoryName&&!category){category={id:Utils.generateId('cat'),user_id:user.user_id,name:categoryName,created_at:now};categories.push(category);newCategories.push(category);}
        return {id,user_id:user.user_id,name,category_id:category?category.id:'',duration:String(duration),enabled:String(s.enabled),price,sort_order:String(index),updated_at:now,archived:'false',audience};
      });
      // Never erase IDs referenced by existing appointments. Removed items are archived.
      previous.filter(r=>!ids.has(r.id)).forEach(r=>rows.push(Object.assign({},r,{enabled:'false',archived:'true',updated_at:r.archived==='true'?r.updated_at:now})));
      if(!rows.length) return [];
      if(newCategories.length) DB.appendRows('SERVICE_CATEGORIES',newCategories);
      DB.replaceUserRows('SERVICES',user.user_id,rows);SpreadsheetApp.flush();
      AppCache.remove('services_v8_'+user.user_id);AppCache.invalidateUserSchedule(user.user_id);
      return adminServices(user.user_id);
    } finally {lock.releaseLock();}
  }
  /* ---- Individual catalog mutations (by id). They touch only the targeted row, inside the lock and against the
   *      freshly read sheet, so a stale screen can never archive or overwrite the other services. ---- */
  const MAX_ACTIVE_SERVICES=20;
  const fold_=text=>text.normalize('NFD').replace(/[̀-ͯ]/g,'').toLowerCase();
  function withServiceLock_(token,work) {
    const lock=LockService.getScriptLock();if(!lock.tryLock(10000)) Utils.throwError('Sistema ocupado.','BUSY');
    try {
      const user=Auth.requireProfessional(token), rows=DB.readAll('SERVICES').filter(r=>r.user_id===user.user_id);
      const result=work(user,rows);
      SpreadsheetApp.flush();AppCache.remove('services_v8_'+user.user_id);AppCache.invalidateUserSchedule(user.user_id);
      return result;
    } finally {lock.releaseLock();}
  }
  function liveRow_(rows,id) {
    const row=typeof id==='string'&&id?rows.find(r=>r.id===id&&r.archived!=='true'):null;
    if(!row) Utils.throwError('Serviço não encontrado ou já removido. Atualize a página.','INVALID_SERVICE');
    return row;
  }
  /** Revision stamp for a mutated row: second-resolution timestamps can repeat, so a repeat gets a counter and never equals the previous revision. */
  function nextRevision_(old) {
    const now=Utils.nowIso(), prev=String(old&&old.updated_at||'');
    if(prev.split('~')[0]!==now) return now;
    return now+'~'+((Number(prev.split('~')[1])||0)+1);
  }
  /** Editing or archiving an existing service REQUIRES the revision the screen was built from: omitting it must never bypass the check. */
  const isStale_=(row,expected)=>expected===undefined||expected===null||String(row.updated_at||'')!==String(expected);
  function checkRevision_(row,expected) {
    if(isStale_(row,expected)) Utils.throwError('Este serviço foi alterado em outra sessão. Atualize a página e tente novamente.','STALE_ACTION');
  }
  /** Creates (no id) or edits (id) ONE service. `expected_updated_at` is the revision the screen was built from. */
  function saveService(token,input) {
    if(!input||typeof input!=='object') Utils.throwError('Serviço inválido.','INVALID_INPUT');
    const name=Validation.requireString(input.name,'nome do serviço',2,60), duration=Number(input.duration);
    if(!Number.isInteger(duration)||duration<10||duration>240||typeof input.enabled!=='boolean') Utils.throwError('Serviço inválido.','INVALID_INPUT');
    const price=Validation.validateServicePrice(input.price);
    return withServiceLock_(token,(user,rows)=>{
      const live=rows.filter(r=>r.archived!=='true'), old=input.id?liveRow_(rows,input.id):null, now=Utils.nowIso();
      const categories=DB.readAll('SERVICE_CATEGORIES').filter(r=>r.user_id===user.user_id);
      const audience=input.audience===undefined?(ServiceAudience.normalize(old&&old.audience)||''):ServiceAudience.normalize(input.audience);
      if(old&&isStale_(old,input.expected_updated_at)) {
        // Replay of a change that already landed (lost response): the stored service already has exactly this content, so nothing is written.
        const currentCategory=(categories.find(c=>c.id===old.category_id)||{}).name||'';
        const wantedCategory=Validation.sanitizeText(input.category_name===undefined?currentCategory:input.category_name,60);
        const same=input.expected_updated_at!=null&&audience!==null&&old.name===name&&String(old.duration)===String(duration)&&String(old.price)===price&&
          old.enabled===String(input.enabled)&&(ServiceAudience.normalize(old.audience)||'')===audience&&String(wantedCategory||'').toLowerCase()===currentCategory.toLowerCase();
        if(same) return adminServices(user.user_id);
        checkRevision_(old,input.expected_updated_at);
      }
      const revision=nextRevision_(old);
      if(live.some(r=>r!==old&&fold_(String(r.name))===fold_(name))) Utils.throwError('Já existe um serviço com este nome.','INVALID_INPUT');
      if(!old&&live.length>=MAX_ACTIVE_SERVICES) Utils.throwError('Limite de '+MAX_ACTIVE_SERVICES+' serviços.','INVALID_INPUT');
      if(audience===null) Utils.throwError('Público atendido inválido.','INVALID_INPUT');
      const categoryName=Validation.sanitizeText(input.category_name===undefined?(categories.find(c=>old&&c.id===old.category_id)||{}).name:input.category_name,60);
      let category=categoryName&&categories.find(c=>c.name.toLowerCase()===categoryName.toLowerCase());
      if(categoryName&&!category){category={id:Utils.generateId('cat'),user_id:user.user_id,name:categoryName,created_at:now};DB.appendRows('SERVICE_CATEGORIES',[category]);}
      const fields={name,category_id:category?category.id:'',duration:String(duration),enabled:String(input.enabled),price,updated_at:revision,archived:'false',audience};
      if(old) DB.updateRowByKey('SERVICES','id',old.id,fields);
      else {
        const next=live.reduce((max,r)=>Math.max(max,Number(r.sort_order)||0),-1)+1;
        DB.appendRows('SERVICES',[Object.assign({id:Utils.generateId('svc'),user_id:user.user_id,sort_order:String(next)},fields)]);
      }
      return adminServices(user.user_id);
    });
  }
  /** Archives (never deletes) ONE service so appointments, receipts and reports that reference it keep their history. */
  function archiveService(token,id,expectedUpdatedAt) {
    return withServiceLock_(token,(user,rows)=>{
      const gone=typeof id==='string'&&id?rows.find(r=>r.id===id&&r.archived==='true'):null;
      if(gone) return adminServices(user.user_id); // already archived (replay or another session): the requested end state holds
      const old=liveRow_(rows,id);checkRevision_(old,expectedUpdatedAt);
      DB.updateRowByKey('SERVICES','id',old.id,{enabled:'false',archived:'true',updated_at:nextRevision_(old)});
      return adminServices(user.user_id);
    });
  }
  /** Swaps the position of ONE service with its neighbour. */
  function moveService(token,id,direction) {
    if(!['up','down'].includes(direction)) Utils.throwError('Movimento inválido.','INVALID_INPUT');
    return withServiceLock_(token,(user,rows)=>{
      liveRow_(rows,id);
      const ordered=rows.filter(r=>r.archived!=='true').map((r,i)=>({r,order:r.sort_order===''||r.sort_order==null?i:Number(r.sort_order)})).sort((a,b)=>a.order-b.order);
      const at=ordered.findIndex(x=>x.r.id===id), to=at+(direction==='up'?-1:1);
      if(to<0||to>=ordered.length) return adminServices(user.user_id);
      ordered.splice(to,0,ordered.splice(at,1)[0]);
      // Order only: the revision (updated_at) of a service is the content revision and is never touched by a move.
      ordered.forEach((x,i)=>{if(Number(x.r.sort_order)!==i||x.r.sort_order==='')DB.updateRowByKey('SERVICES','id',x.r.id,{sort_order:String(i)});});
      return adminServices(user.user_id);
    });
  }
  return {config,services,adminServices,service,minutesUntil,checkChange,save,saveServices,saveService,archiveService,moveService};
})();
