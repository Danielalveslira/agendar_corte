/**
 * Editor-installed daily maintenance. Nothing here is a correctness dependency: publication, campaign state and contract
 * state are computed from official dates at read time; this routine only reconciles, flushes buffers, consolidates and notifies.
 * The same work can be run on demand from Diagnostics (runAdminMaintenanceConsolidation_).
 */
const NOTICE_MAIL_RESERVE = 30; // MailApp quota kept free for account mails (recovery, verification)
const NOTICE_BATCH_LIMIT = 40;

/** Expiry e-mails: one per contract and event, persisted in ADMIN_AUDIT so it survives property purges and cache loss. */
function sendCommercialNotices_(settings){
  const today=Utils.todayStr(Utils.getTimezone()),properties=PropertiesService.getScriptProperties();
  const users=DB.readColumns('USERS',['user_id','name','email','role','status']).filter(user=>user.role==='professional'&&user.status==='active'&&user.email);
  const contracts=DB.readColumns('PLATFORM_CONTRACTS',['id','user_id','status','start_date','end_date']);
  const byUser=new Map();for(const row of contracts){const list=byUser.get(row.user_id)||[];list.push(row);byUser.set(row.user_id,list);}
  const alreadySent=new Set(DB.readColumns('ADMIN_AUDIT',['operation_id','action','result']).filter(row=>row.action==='commercial_notice'&&row.result==='sent').map(row=>row.operation_id));
  const ctx={today,grace:Number(settings.grace_days)||0};
  const report={sent:0,deduplicated:0,failed:0,stopped:''};
  for(const user of users){
    if(report.sent>=NOTICE_BATCH_LIMIT){report.stopped='batch_limit';break;}
    const exp=CommercialPolicy.expiry(byUser.get(user.user_id)||[],ctx);
    if(!exp.current||exp.renewed)continue;
    const end=exp.end,expired=exp.expired;
    if(!expired&&end>Utils.addDays(today,settings.warning_days))continue;
    const kind=expired?'expired':'expiring',eventId='notice_'+exp.current.id+'_'+kind;
    if(alreadySent.has(eventId)||properties.getProperty('commercial_notice_'+user.user_id+'_'+end+'_'+kind)){report.deduplicated++;continue;}
    if(typeof MailApp.getRemainingDailyQuota==='function'&&MailApp.getRemainingDailyQuota()<=NOTICE_MAIL_RESERVE){report.stopped='mail_quota';break;}
    let delivered=false;
    try{
      let message;
      try{
        const rendered=EmailTemplates.render(expired?'contract_expired':'contract_expiring',{first_name:user.name,end_date:end,rules:settings.renewal_rules,instructions:settings.instructions,
          cta_url:typeof Notifications!=='undefined'?Notifications.baseUrl():''});
        message={to:user.email,subject:rendered.subject,body:rendered.text,htmlBody:rendered.html};
      }catch(_){
        message={to:user.email,subject:expired?'Contratação vencida — Agenda de Cortes':'Contratação próxima do vencimento — Agenda de Cortes',
          body:'Olá, '+user.name+'.\n\nSua contratação '+(expired?'venceu em ':'vence em ')+end+'.\n\n'+settings.renewal_rules+'\n'+settings.instructions};
      }
      delivered=EmailService.sendAccount(message);
    }catch(_){delivered=false;}
    if(!delivered){report.failed++;console.warn(JSON.stringify({event:'commercial_notice_failed'}));continue;}
    report.sent++;alreadySent.add(eventId);
    try{properties.setProperty('commercial_notice_'+user.user_id+'_'+end+'_'+kind,String(Date.now()));}catch(_){}
    try{AdminAudit.record('commercial_notice','system',user.user_id,{},{contract_id:exp.current.id,kind,end_date:end},'Aviso de vencimento enviado','sent',eventId);}
    catch(_){console.warn(JSON.stringify({event:'commercial_notice_audit_failed'}));}
  }
  return report;
}

function consolidateAdEvents_(){
  try{return typeof AdEvents.consolidate_==='function'?AdEvents.consolidate_():{sealed_days:0};}
  catch(err){console.warn(JSON.stringify({event:'ad_events_consolidation_failed',code:err&&err.code||'ERROR'}));return {sealed_days:0,failed:true};}
}

function platformDailyMaintenance_(){
  DB.ensureInitialized();
  const reconciled=PlatformCommerce.reconcilePending_();
  const reviews=Reviews.reconcilePending_();
  const adEvents=AdEvents.flush_();
  const adRollup=consolidateAdEvents_();
  const aiUsage=AiOperations.flush_();
  const propertiesCleaned=Security.cleanupExpiredProperties();
  PlatformAnalytics.captureDaily_();
  // Reconciliação e retenção da fila de e-mails; o processamento frequente continua sendo do gatilho dedicado.
  const notifications=typeof Notifications!=='undefined'?Notifications.dailyMaintenance():{reconciled:0,purged:0};
  if(!CommercialPolicy.active()){
    PropertiesService.getScriptProperties().setProperty('LAST_PLATFORM_MAINTENANCE_AT',Utils.nowIso());
    return {reconciled,reviews,adEvents,adRollup,aiUsage,propertiesCleaned,notifications};
  }
  const notices=sendCommercialNotices_(PlatformCommerce.settings());
  PropertiesService.getScriptProperties().setProperty('LAST_PLATFORM_MAINTENANCE_AT',Utils.nowIso());
  return {reconciled,reviews,adEvents,adRollup,aiUsage,propertiesCleaned,sent:notices.sent,notices,notifications};
}

function runAdminMaintenanceConsolidation_(token,adminToken){
  const actor=AdminAuth.requireAdmin(token,adminToken,true);
  Security.limit('admin_maintenance',actor.user_id,6,300,200);
  const reconciled=PlatformCommerce.reconcilePending_();
  const reviews=Reviews.reconcilePending_();
  const adEvents=AdEvents.flush_();
  const adRollup=consolidateAdEvents_();
  const aiUsage=AiOperations.flush_();
  const propertiesCleaned=Security.cleanupExpiredProperties();
  PlatformAnalytics.captureDaily_();
  const now=Utils.nowIso();
  PropertiesService.getScriptProperties().setProperty('LAST_PLATFORM_MAINTENANCE_AT',now);
  AdminAudit.record('manual_maintenance',actor.user_id,'',{},
    {reconciled:reconciled.reconciled,failed:reconciled.failed||0,held_for_review:reconciled.held_for_review||0,ai_flushed:aiUsage.flushed,ad_flushed:adEvents.flushed||0,ad_days_sealed:adRollup.sealed_days||0,cleaned:propertiesCleaned.removed||0},
    'Consolidação manual executada pelo Diagnóstico','success','');
  const result=PlatformDiagnostics.inspect();
  result.maintenance_report={reconciled:reconciled.reconciled,failed:reconciled.failed||0,held_for_review:reconciled.held_for_review||0,
    details:(reconciled.details||[]).slice(0,10)};
  return result;
}

function instalarGatilhoComercial_(){
  if(!CommercialPolicy.active())Utils.throwError('Ative a política comercial antes do gatilho.','INVALID_STATE');
  const name='platformDailyMaintenance_';
  const lock=LockService.getScriptLock();
  if(!lock.tryLock(10000))Utils.throwError('Sistema ocupado.','BUSY');
  try{
    if(ScriptApp.getProjectTriggers().some(trigger=>trigger.getHandlerFunction()===name))return {installed:false};
    ScriptApp.newTrigger(name).timeBased().everyDays(1).atHour(8).inTimezone(Utils.getTimezone()).create();
    return {installed:true};
  }finally{lock.releaseLock();}
}

/**
 * Read-only inventory of maintenance triggers (run from the editor). It never installs anything.
 * Every duty listed as "critical:false" also runs on demand from Diagnostics and none gates a business rule.
 */
function auditarGatilhos_(){
  const expected=[
    {handler:'platformDailyMaintenance_',installer:'instalarGatilhoComercial_',purpose:'Reconciliação, buffers, consolidação de eventos, avisos de vencimento',critical:false,
      fallback:'Diagnóstico > Executar consolidação manual'},
    {handler:'encerrarAgendamentosPassados_',installer:'instalarRotinaAgendamentos_',purpose:'Marca atendimentos passados sem desfecho como expirados',critical:false,
      fallback:'Estado exibido pela data oficial; consolidação ocorre no próximo ciclo'},
    {handler:'processarNotificacoesEmail_',installer:'instalarGatilhoNotificacoesEmail_',purpose:'Processa a fila de e-mails transacionais (um único gatilho temporal)',critical:false,
      fallback:'Os eventos ficam registrados no atendimento e na fila; com o gatilho ausente nenhum e-mail é enviado, mas nada é perdido'},
    {handler:'manutencaoMetricasIa_',installer:'instalarGatilhoMetricasIa_',purpose:'Consolidação das métricas de IA (opcional quando o diário já roda)',critical:false,
      fallback:'AiOperations.flush_ também é chamado por platformDailyMaintenance_'}
  ];
  let installed=null;
  try{installed=ScriptApp.getProjectTriggers().map(trigger=>trigger.getHandlerFunction());}catch(_){}
  return expected.map(item=>Object.assign({},item,{installed:installed===null?null:installed.includes(item.handler)}));
}
