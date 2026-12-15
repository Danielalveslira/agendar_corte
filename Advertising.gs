/** Advertising is a separate commercial product. No campaign runs before activation. */
const Advertising = (()=>{
  const active=()=>PropertiesService.getScriptProperties().getProperty('ADS_ACTIVE')==='true';
  const salesEnabled=()=>active()&&CommercialPolicy.active()&&PlatformCommerce.settings().ad_sales_enabled;
  const servingEnabled=()=>active()&&CommercialPolicy.active()&&PlatformCommerce.settings().ad_serving_enabled;
  const today=()=>Utils.todayStr(Utils.getTimezone());
  function flag(value){
    if(value===true||value===false)return value;
    if(typeof value==='string'){
      const normalized=value.trim().toLowerCase();
      if(normalized==='true')return true;
      if(normalized==='false')return false;
    }
    return null;
  }
  function validDate(value){
    if(!/^\d{4}-\d{2}-\d{2}$/.test(String(value||'')))return false;
    const parsed=new Date(value+'T00:00:00Z');
    return !Number.isNaN(parsed.getTime())&&parsed.toISOString().slice(0,10)===value;
  }
  function validVigency(row){return validDate(row.start_date)&&validDate(row.end_date)&&row.end_date>row.start_date;}
  function planView(plan){return {id:plan.id,name:plan.name,duration_days:Number(plan.duration_days),price_cents:Number(plan.price_cents),
    enabled:flag(plan.enabled)===true,configuration_error:flag(plan.enabled)===null,
    max_active:Number(plan.max_active||0),spaces:plan.spaces||'assistant',rules:plan.rules||''};}
  function validPlan(row){return flag(row.enabled)!==null&&Number.isSafeInteger(Number(row.price_cents))&&Number(row.price_cents)>0&&
    Number.isInteger(Number(row.duration_days))&&Number(row.duration_days)>1&&
    Number.isInteger(Number(row.max_active||0))&&Number(row.max_active||0)>=0&&
    ['assistant','catalog','assistant,catalog'].includes(row.spaces||'assistant');}
  function plans(){return DB.readAll('AD_PLANS').filter(row=>flag(row.enabled)===true&&validPlan(row)).map(planView);}
  function defaultPlanSeeds_(){
    const now=Utils.nowIso();
    return [
      {id:'adplan_7d',name:'Impulso 7 dias',duration_days:'7',price_cents:'1999',enabled:'true',max_active:'1',spaces:'assistant,catalog',rules:'Destaque patrocinado por 7 dias no catálogo e nas recomendações.',created_at:now,updated_at:now},
      {id:'adplan_15d',name:'Impulso 15 dias',duration_days:'15',price_cents:'2999',enabled:'true',max_active:'1',spaces:'assistant,catalog',rules:'Destaque patrocinado por 15 dias no catálogo e nas recomendações.',created_at:now,updated_at:now},
      {id:'adplan_30d',name:'Impulso 30 dias',duration_days:'30',price_cents:'3999',enabled:'true',max_active:'1',spaces:'assistant,catalog',rules:'Destaque patrocinado por 30 dias no catálogo e nas recomendações.',created_at:now,updated_at:now}
    ];
  }
  function ensureDefaultPlansLocked_(){
    const existing=DB.readAll('AD_PLANS');
    if(existing.length)return existing;
    const seeds=defaultPlanSeeds_();
    DB.appendRows('AD_PLANS',seeds);
    return seeds;
  }
  function savePlan(token,adminToken,operationId,input){
    if(typeof operationId!=='string'||!/^[A-Za-z0-9_-]{16,80}$/.test(operationId))
      Utils.throwError('Identificador de operação inválido.','INVALID_INPUT');
    const data=input&&typeof input==='object'&&!Array.isArray(input)?input:{};
    const id=data.id?Validation.requireString(data.id,'modalidade',3,80):'adplan_'+operationId;
    return PlatformCommerce.run(token,adminToken,operationId,'save_ad_plan',id,
      {...data,id,creating:!data.id||data.id==='adplan_'+operationId});
  }
  // Called only while PlatformCommerce owns the script lock and journal.
  function writePlanLocked_(data){
    const before=DB.readByKey('AD_PLANS','id',data.id);
    const row={id:data.id,name:data.name,duration_days:String(data.duration_days),price_cents:String(data.price_cents),
      enabled:String(data.enabled),max_active:String(data.max_active),spaces:data.spaces,rules:data.rules,
      updated_at:before?.updated_at&&before.name===data.name&&before.duration_days===String(data.duration_days)&&
        before.price_cents===String(data.price_cents)&&before.enabled===String(data.enabled)&&
        before.max_active===String(data.max_active)&&before.spaces===data.spaces&&before.rules===data.rules
        ?before.updated_at:Utils.nowIso()};
    if(before)DB.updateRowByKey('AD_PLANS','id',data.id,row);
    else DB.appendRows('AD_PLANS',[{...row,created_at:Utils.nowIso()}]);
    return planView(row);
  }
  /** Commercial WhatsApp of the platform only; never falls back to a professional's phone. */
  function whatsappInfo_(platformPhone,professionalName,message){
    const raw=String(platformPhone||'').trim();
    if(!raw)return {status:'missing',url:''};
    let digits=raw.replace(/\D/g,'');
    if(digits.length===10||digits.length===11)digits='55'+digits;
    if(!/^55(?:1[1-9]|2[12478]|3[1-578]|4[1-9]|5[1345]|6[1-9]|7[134579]|8[1-9]|9[1-9])(?:[2-5]\d{7}|9\d{8})$/.test(digits))return {status:'invalid',url:''};
    const safeName=String(professionalName||'').replace(/[\u0000-\u001F<>]/g,' ').replace(/\s+/g,' ').trim().slice(0,60);
    const text=message?String(message):safeName
      ?'Olá! Sou '+safeName+', profissional da plataforma Agenda de Cortes, e gostaria de impulsionar meu perfil. Poderia me informar as opções disponíveis?'
      :'Olá! Sou profissional da plataforma Agenda de Cortes e gostaria de impulsionar meu perfil. Poderia me informar as opções disponíveis?';
    return {status:'valid',url:'https://wa.me/'+digits+'?text='+encodeURIComponent(text)};
  }
  /**
   * Single source of truth for a campaign's state. Vigency (dates) is not eligibility:
   * states are scheduled | active | unavailable (vigent but not served) | suspended | inactive.
   */
  function evaluate(row,user,context,canServe){
    const eff=effectiveStatus(row);
    if(eff==='suspended')return {state:'suspended',reason:'suspended'};
    if(eff!=='scheduled'&&eff!=='active')return {state:'inactive',reason:eff};
    if(row.payment_status!=='confirmed')return {state:'inactive',reason:'payment_not_confirmed'};
    if(row.approval_status!=='approved')return {state:'inactive',reason:'not_approved'};
    if(eff==='scheduled')return {state:'scheduled',reason:''};
    if(!(canServe===undefined?servingEnabled():canServe))return {state:'unavailable',reason:'serving_disabled'};
    if(!user||!CommercialPolicy.eligible(user,context))return {state:'unavailable',reason:'profile_ineligible'};
    return {state:'active',reason:''};
  }
  const REASON_LABELS={serving_disabled:'Divulgação suspensa globalmente',profile_ineligible:'Perfil não publicado ou comercialmente inelegível',
    suspended:'Campanha suspensa',payment_not_confirmed:'Pagamento não confirmado',not_approved:'Campanha não aprovada',
    invalid_dates:'Vigência inválida',ended:'Vigência encerrada',cancelled:'Campanha cancelada',rejected:'Campanha rejeitada',
    payment_pending:'Pagamento pendente',approval_pending:'Aprovação pendente'};
  function diagnosis(verdict){
    const label=verdict.state==='active'?'Em divulgação':verdict.state==='scheduled'?'Programada':REASON_LABELS[verdict.reason]||'Fora de divulgação';
    return {state:verdict.state,reason:verdict.reason,label};
  }
  function campaignView(row,user,context,canServe){const verdict=evaluate(row,user,context,canServe),diag=diagnosis(verdict);
    return {id:row.id,plan_id:row.plan_id,plan_name:row.plan_name,duration_days:Number(row.duration_days),
    price_cents:Number(row.price_cents),spaces:row.spaces||'assistant',status:effectiveStatus(row),payment_status:row.payment_status,
    approval_status:row.approval_status,start_date:row.start_date,end_date:row.end_date,created_at:row.created_at,
    vigency_valid:validVigency(row),serving:verdict.state==='active',diagnosis:diag,
    interruption_reason:['unavailable','suspended'].includes(verdict.state)?diag.label:''};}
  function effectiveStatus(row){
    if(['scheduled','active'].includes(row.status)&&!validVigency(row))return 'invalid_dates';
    if(row.end_date&&row.end_date<today()&&!['cancelled','rejected'].includes(row.status))return 'ended';
    if(row.status==='active'||row.status==='scheduled'){
      if(row.start_date&&row.start_date>today())return 'scheduled';
      return 'active';
    }
    return row.status;
  }
  const PROFESSIONAL_PRIORITY=['active','unavailable','suspended','scheduled'];
  /** Support channel = the platform WhatsApp the superadmin configured; absent (empty url) when none is valid. */
  function supportInfo(user){
    const wa=whatsappInfo_(PlatformCommerce.settings().platform_whatsapp,user&&user.name,'Olá! Sou profissional da plataforma Agenda de Cortes e preciso de ajuda com o meu painel.');
    return {whatsapp_url:wa.url};
  }
  function professionalSummary(user){
    const wa=whatsappInfo_(PlatformCommerce.settings().platform_whatsapp,user?.name);
    const curToday=today();
    const cols=['id','user_id','plan_name','duration_days','status','payment_status','approval_status','start_date','end_date','created_at'];
    const raw=typeof DB.readColumns==='function'?DB.readColumns('AD_CAMPAIGNS',cols):DB.readAll('AD_CAMPAIGNS');
    const context=CommercialPolicy.context([user],true),canServe=servingEnabled();
    const current=raw.filter(row=>row.user_id===user.user_id)
      .map(row=>({row,verdict:evaluate(row,user,context,canServe)}))
      .filter(item=>PROFESSIONAL_PRIORITY.includes(item.verdict.state))
      .sort((a,b)=>PROFESSIONAL_PRIORITY.indexOf(a.verdict.state)-PROFESSIONAL_PRIORITY.indexOf(b.verdict.state)||
        String(b.row.end_date||'').localeCompare(String(a.row.end_date||'')))[0]||null;
    if(!current)return {state:'none',campaign:null,active_campaign:null,can_contract:wa.status==='valid',
      whatsapp_status:wa.status,whatsapp_configured:wa.status==='valid',whatsapp_url:wa.url};
    const {row,verdict}=current;
    const refStart=verdict.state==='scheduled'&&row.start_date>curToday?row.start_date:curToday;
    const daysRemaining=Math.max(1,Math.round((Date.parse(row.end_date+'T00:00:00Z')-Date.parse(refStart+'T00:00:00Z'))/86400000)+1);
    const campaign={id:row.id,plan_name:row.plan_name||'Impulsionamento',status:verdict.state,start_date:row.start_date,end_date:row.end_date,days_remaining:daysRemaining};
    // Internal reasons stay in the Superadmin diagnosis; the professional only sees the state.
    return {state:verdict.state,campaign,active_campaign:['active','scheduled'].includes(verdict.state)?campaign:null,can_contract:false,
      whatsapp_status:wa.status,whatsapp_configured:false,whatsapp_url:''};
  }
  function mine(token){
    return professionalSummary(Auth.requireProfessional(token));
  }
  function adminList(filters){
    const f=filters||{},scope=['summary','plans','campaigns'].includes(f.subtab)?f.subtab:'summary';
    const page=Math.max(1,Math.min(10000,Math.floor(Number(f.page)||1))),size=20;
    const base={plans:DB.readAll('AD_PLANS').map(row=>({...planView(row),configuration_error:!validPlan(row)})),
      enabled:salesEnabled(),serving_enabled:servingEnabled(),master_enabled:active(),whatsapp_status:whatsappInfo_(PlatformCommerce.settings().platform_whatsapp,'').status,
      commercial_active:CommercialPolicy.active()};
    if(scope==='plans')return {...base,items:[],page:1,pages:1,total:0};
    const people=DB.readAll('USERS'),users=new Map(people.map(user=>[user.user_id,user])),context=CommercialPolicy.context(people);
    const professionals=people.filter(u=>u.role==='professional'&&u.status==='active')
      .map(u=>({user_id:u.user_id,name:u.name||'Profissional',email:u.email||'',published:CommercialPolicy.eligible(u,context)}))
      .sort((a,b)=>Number(b.published)-Number(a.published)||a.name.localeCompare(b.name,'pt-BR'));
    const canServe=base.serving_enabled;
    const all=DB.readAll('AD_CAMPAIGNS');
    if(scope==='campaigns'){
      const query=String(f.query||'').trim().toLowerCase().slice(0,100);
      const rows=all.filter(c=>!f.status||effectiveStatus(c)===f.status)
        .filter(c=>!query||[users.get(c.user_id)?.name,users.get(c.user_id)?.email]
          .some(value=>String(value||'').toLowerCase().includes(query)))
        .sort((a,b)=>b.created_at.localeCompare(a.created_at));
      return {...base,professionals,items:rows.slice((page-1)*size,page*size).map(c=>({...campaignView(c,users.get(c.user_id),context,canServe),
        user_id:c.user_id,professional_name:users.get(c.user_id)?.name||'Conta removida',payment_id:c.payment_id})),
        page,pages:Math.max(1,Math.ceil(rows.length/size)),total:rows.length};
    }
    const campaignIds=new Set(all.map(c=>c.id));
    const payments=DB.readColumns('PLATFORM_PAYMENTS',['product_type','product_id','kind','amount_cents'])
      .filter(row=>row.product_type==='advertising'&&campaignIds.has(row.product_id));
    const impressionStats=typeof AdEvents.impressionSummary==='function'?AdEvents.impressionSummary(campaignIds)
      :(rows=>({impressions:rows.length,last_impression_at:rows.reduce((max,row)=>String(row.occurred_at||'')>max?String(row.occurred_at):max,'')||null}))(
        DB.readColumns('AD_EVENTS',['campaign_id','type','occurred_at']).filter(row=>campaignIds.has(row.campaign_id)&&row.type==='impression'));
    const summary={received_cents:payments.filter(row=>row.kind==='receipt').reduce((n,row)=>n+Number(row.amount_cents||0),0),
      net_cents:payments.reduce((n,row)=>n+(row.kind==='reversal'?-1:1)*Number(row.amount_cents||0),0),
      active:all.filter(c=>eligible(c,users.get(c.user_id),context,canServe)).length,
      pending:all.filter(c=>['payment_pending','approval_pending'].includes(c.status)).length,
      ended:all.filter(c=>effectiveStatus(c)==='ended').length,
      invalid:all.filter(c=>effectiveStatus(c)==='invalid_dates').length,
      advertisers:new Set(all.map(c=>c.user_id)).size,
      impressions:impressionStats.impressions,last_impression_at:impressionStats.last_impression_at,
      attributed_bookings:DB.readColumns('APPOINTMENTS',['ad_campaign_id']).filter(row=>campaignIds.has(row.ad_campaign_id)).length};
    return {...base,professionals,items:[],page:1,pages:1,total:0,summary};
  }
  function eligible(row,user,context,canServe){return evaluate(row,user,context,canServe).state==='active';}
  function activeCampaigns(candidates){
    if(!servingEnabled())return [];
    const byId=new Map(candidates.map(user=>[user.user_id,user]));
    const context=CommercialPolicy.context(candidates);
    return DB.readAll('AD_CAMPAIGNS').filter(row=>byId.has(row.user_id)&&eligible(row,byId.get(row.user_id),context,true));
  }
  function pick(candidates,conversationId,shown,user,placement,visitorKey){
    // Advertising never turns an incompatible professional into a candidate: unconfirmed audience is not sponsorable.
    candidates=(candidates||[]).filter(c=>c.audience_confirmed!==false);
    if(!servingEnabled()||!candidates.length)return null;
    const space=placement||'assistant';
    const candidateIds=new Set(candidates.map(c=>c.user_id));
    const userCols=['user_id','name','slug','phone','city','state','role','status','commercial_hold','booking_visible','commercial_cohort','approval_status'];
    const rawUsers=typeof DB.readColumns==='function'?DB.readColumns('USERS',userCols):DB.readAll('USERS');
    const users=new Map(rawUsers.filter(row=>candidateIds.has(row.user_id)).map(row=>[row.user_id,row]));
    const seen=new Set(shown||[]),counts=AdEvents.counts(),clientCounts=AdEvents.recentForClient(user&&user.user_id,visitorKey);
    const max=PlatformCommerce.settings().ad_frequency_per_day;
    const campaigns=activeCampaigns([...users.values()]).filter(c=>(c.spaces||'assistant').split(',').includes(space)&&
      candidateIds.has(c.user_id)&&
      !seen.has(c.id)&&(clientCounts[c.id]||0)<max);
    if(!campaigns.length)return null;
    const elapsed=c=>Math.max(1,Math.floor((Date.parse(today()+'T00:00:00Z')-Date.parse(c.start_date+'T00:00:00Z'))/86400000)+1);
    const tie=c=>Security.digest(today()+'|'+String(conversationId||'')+'|'+c.id);
    campaigns.sort((a,b)=>(counts[a.id]||0)/elapsed(a)-(counts[b.id]||0)/elapsed(b)||tie(a).localeCompare(tie(b)));
    const campaign=campaigns[0],candidate=candidates.find(c=>c.user_id===campaign.user_id);
    return {campaign_id:campaign.id,name:candidate.name,slug:candidate.slug,rating:candidate.rating,
      review_count:candidate.review_count,service:candidate.services[0]?.name||'',available:candidate.available,
      date:candidate.date,placement:space,token:AdEvents.issue(campaign,user,conversationId,space,visitorKey)};
  }
  function decorateCatalog(members,reputations,viewer,visitorKey){
    const views=members.map(member=>Users.toCatalogView(member,reputations[member.user_id]));
    const hasIdentity=!!(viewer&&viewer.user_id)||(typeof visitorKey==='string'&&/^[a-zA-Z0-9_-]{16,64}$/.test(visitorKey));
    if(!servingEnabled()||!hasIdentity)return views;
    const candidates=members.map(member=>({user_id:member.user_id,slug:member.slug,name:member.name,
      rating:reputations[member.user_id]?.average??null,review_count:reputations[member.user_id]?.count||0,services:[],available:null,date:null}));
    const sponsored=pick(candidates,visitorKey||Utilities.getUuid(),[],viewer||null,'catalog',visitorKey);
    if(sponsored){const target=views.find(view=>view.slug===sponsored.slug);if(target)target.sponsored=sponsored;}
    return views;
  }
  function activateLocked_(adminId){
    const lock=LockService.getScriptLock();
    if(!lock.tryLock(10000))Utils.throwError('Sistema ocupado.','BUSY');
    try{
      const properties=PropertiesService.getScriptProperties();
      const user=adminId&&Users.findById(adminId,true);
      if(!user||user.user_id!==properties.getProperty('SUPERADMIN_USER_ID')||user.platform_role!=='superadmin'||user.status!=='active'||!properties.getProperty('SUPERADMIN_TOTP_SECRET'))
        Utils.throwError('Superadmin não configurado.','INVALID_STATE');
      if(active())return {active:true};
      if(!CommercialPolicy.active())Utils.throwError('Ative a política comercial antes de liberar a publicidade.','INVALID_STATE');
      if(!DB.readAll('ADMIN_OPERATIONS').every(op=>op.status==='committed'))Utils.throwError('Operações comerciais pendentes.','INVALID_STATE');
      ensureDefaultPlansLocked_();
      if(!plans().length)Utils.throwError('Cadastre pelo menos uma modalidade disponível.','INVALID_STATE');
      AdminAudit.record('ads_activation',adminId,'',{active:false},{active:true},'','success');
      SpreadsheetApp.flush();
      properties.setProperty('ADS_ACTIVE','true');
      AppCache.bumpPlatformVersion(['commerce','ad_plans','campaigns','catalog']);
      return {active:true};
    }finally{lock.releaseLock();}
  }
  function activate(token,adminToken){
    const actor=AdminAuth.requireAdmin(token,adminToken,true);
    return activateLocked_(actor.user_id);
  }
  function activate_(){
    DB.ensureInitialized();
    return activateLocked_(PropertiesService.getScriptProperties().getProperty('SUPERADMIN_USER_ID'));
  }
  return {active,salesEnabled,servingEnabled,plans,flag,validPlan,validVigency,effectiveStatus,evaluate,savePlan,writePlanLocked_,ensureDefaultPlansLocked_,professionalSummary,supportInfo,mine,adminList,eligible,activeCampaigns,pick,decorateCatalog,campaignView,activate,activate_};
})();
