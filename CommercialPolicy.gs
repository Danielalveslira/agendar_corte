/** One publication rule for directory, calendar, assistant and booking. */
const CommercialPolicy = (()=>{
  const active=()=>PropertiesService.getScriptProperties().getProperty('COMMERCIAL_POLICY_ACTIVE')==='true';
  const today=()=>Utils.todayStr(Utils.getTimezone());
  const readCols=(sheet,cols)=>typeof DB.readColumns==='function'?DB.readColumns(sheet,cols):DB.readAll(sheet);
  function context(users,force) {
    const enabled=active();
    const list=Array.isArray(users)?users:[];
    const relevant=!!force||list.some(user=>user&&user.role==='professional'&&(enabled||user.commercial_cohort==='new'));
    if(!relevant)return {enabled,today:today(),contracts:new Map(),services:new Set(),hours:new Set(),grace:0};
    const contracts=new Map();
    readCols('PLATFORM_CONTRACTS',['id','user_id','kind','status','plan','start_date','end_date','amount_cents','payment_id']).forEach(row=>{
      const items=contracts.get(row.user_id)||[];items.push(row);contracts.set(row.user_id,items);
    });
    const services=new Set(readCols('SERVICES',['user_id','enabled','archived']).filter(row=>row.enabled==='true'&&row.archived!=='true').map(row=>row.user_id));
    const hours=new Set(readCols('BUSINESS_HOURS',['user_id','enabled']).filter(row=>row.enabled==='true').map(row=>row.user_id));
    let settings={};try{settings=JSON.parse(DB.getSettings().commercial_settings_v1||'{}');}catch(_){}
    const grace=Number(settings.grace_days||0);
    return {enabled,today:today(),contracts,services,hours,grace:Number.isInteger(grace)&&grace>=0&&grace<=90?grace:0};
  }
  function activeContracts_(rows,ctx){
    return rows.filter(row=>['confirmed','exempt','trial'].includes(row.status)&&
      (!row.start_date||row.start_date<=ctx.today)&&
      (!row.end_date||ctx.today<=Utils.addDays(row.end_date,row.status==='trial'?0:ctx.grace)));
  }
  /**
   * Expiry picture of a professional, from official dates only (configured timezone, ctx.today).
   * current: the contract in force (latest end); renewed: a later contract starts without a gap, so no expiry notice is due.
   */
  function expiry(rows,ctx){
    const today=ctx.today,live=(rows||[]).filter(row=>['confirmed','exempt','trial'].includes(row.status));
    const started=live.filter(row=>row.end_date&&(!row.start_date||row.start_date<=today)).sort((a,b)=>String(a.end_date).localeCompare(String(b.end_date)));
    const current=started[started.length-1]||null;
    if(!current)return {current:null,end:'',renewed:false,expired:false};
    const next=Utils.addDays(current.end_date,1);
    const renewed=live.some(row=>row.id!==current.id&&row.start_date&&row.start_date>today&&row.start_date<=Utils.addDays(next,Math.max(0,ctx.grace||0)));
    return {current,end:current.end_date,renewed,expired:current.end_date<today};
  }
  function financial(user,ctx) {
    const c=ctx||context([user],true);
    const rows=(c.contracts&&typeof c.contracts.get==='function'?c.contracts.get(user.user_id):null)||[];
    const valid=activeContracts_(rows,c);
    if(valid.length)return valid.some(row=>row.status==='confirmed')?'confirmed':
      valid.some(row=>row.status==='trial')?'trial':'exempt';
    if(rows.some(row=>row.status==='suspended'))return 'suspended';
    // A contract that has not started yet is "scheduled" (programada), never "expired"; it does not publish by itself.
    if(rows.some(row=>['confirmed','exempt','trial'].includes(row.status)&&row.start_date&&row.start_date>c.today))return 'scheduled';
    if(rows.some(row=>['confirmed','exempt','trial','ended'].includes(row.status)))return 'expired';
    if(rows.some(row=>row.status==='reversed'))return 'reversed';
    return 'pending';
  }
  function paymentState(user,ctx) {
    const c=ctx||context([user],true);
    const rows=(c.contracts&&typeof c.contracts.get==='function'?c.contracts.get(user.user_id):null)||[];
    const valid=activeContracts_(rows,c);
    if(valid.some(row=>row.status==='confirmed'))return 'confirmed';
    if(valid.some(row=>row.status==='trial'||row.status==='exempt'))return 'not_required';
    const paidRows=rows.filter(row=>row.kind==='paid');
    if(paidRows.length&&paidRows.every(row=>row.status==='reversed'))return 'reversed';
    if(paidRows.some(row=>['confirmed','ended','suspended'].includes(row.status)))return 'confirmed';
    return 'pending';
  }
  function missingProfileItems(user,ctx) {
    const c=ctx||context([user],true);
    const missing=[];
    if(!user||!user.name)missing.push('nome profissional');
    if(!user||!user.phone)missing.push('telefone comercial');
    if(!user||!user.city||!user.state)missing.push('cidade e UF');
    if(!user||!user.slug)missing.push('identificador público');
    if(!c.services||!c.services.has(user.user_id))missing.push('ao menos um serviço ativo');
    if(!c.hours||!c.hours.has(user.user_id))missing.push('horário de funcionamento ativo');
    return missing;
  }
  function profileReady(user,ctx) {
    const c=ctx||context([user],true);
    return !!(user.name&&user.slug&&user.phone&&user.city&&user.state&&
      c.services&&c.services.has(user.user_id)&&c.hours&&c.hours.has(user.user_id));
  }
  function status(user,ctx) {
    if(!user||user.role!=='professional'){
      return {published:false,reason:'not_professional',financial:'pending',
        account_state:user?.status||'inactive',registration_state:'',payment_state:'not_applicable',
        contract_state:'not_applicable',profile_ready:false};
    }
    const c=ctx||context([user],true);
    const legacyMode=!c.enabled&&user.commercial_cohort!=='new';
    const contractState=legacyMode?'unknown':financial(user,c);
    const payState=legacyMode?'unknown':paymentState(user,c);
    const regState=user.approval_status||'pending';
    const acctState=user.status||'active';
    const isReady=profileReady(user,c);

    let published=false,reason='published';
    if(acctState!=='active')reason='account_'+acctState;
    else if(user.commercial_hold==='true')reason='operation_pending';
    else if(!user.slug||String(user.booking_visible||'').toLowerCase()==='false')reason='visibility_off';
    else if(legacyMode){published=true;reason='legacy_policy';}
    else if(regState!=='approved')reason='approval_'+regState;
    else if(!['confirmed','exempt','trial'].includes(contractState))reason='payment_'+contractState;
    else if(!isReady)reason='profile_incomplete';
    else{published=true;reason='published';}

    return {
      published,
      reason,
      financial:contractState,
      account_state:acctState,
      registration_state:regState,
      payment_state:payState,
      contract_state:contractState,
      profile_ready:isReady
    };
  }
  function eligible(user,ctx){return status(user,ctx||context([user],true)).published;}
  function requireEligible(user){if(!eligible(user))Utils.throwError('Profissional indisponível.','NOT_FOUND');return user;}
  return {active,context,status,eligible,requireEligible,financial,paymentState,profileReady,missingProfileItems,expiry};
})();
