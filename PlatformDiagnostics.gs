/** Read-only deployment identity and problem-oriented administrative health checks. */
// Set this to the actual release identifier before creating an Apps Script version.
// A code constant is pinned to that version; Script Properties are shared across versions.
const APPLICATION_RELEASE_ID = 'agendar-corte-2026.12.11-r3';
const PlatformDiagnostics = (()=>{
  const STATUS_LABELS={
    ok:'Normal',
    warn:'Atenção necessária',
    fail:'Falha identificada',
    unverified:'Não verificado'
  };

  function identity(deploymentUrl){
    const props=PropertiesService.getScriptProperties();
    const rawEnv=String(props.getProperty('APP_ENVIRONMENT')||'').trim();
    const validEnv=/^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/.test(rawEnv)?rawEnv:null;
    let deployment=deploymentUrl||'';
    if(!deployment)try{deployment=ScriptApp.getService().getUrl()||'';}catch(_){}
    return {
      release_id:/^[A-Za-z0-9][A-Za-z0-9._-]{7,79}$/.test(APPLICATION_RELEASE_ID)?APPLICATION_RELEASE_ID:null,
      schema_version:AppCache.keys.dbInit(),
      environment:validEnv,
      environment_label:validEnv||'Produção (padrão)',
      deployment_ref:deployment?Security.digest(deployment).slice(0,12):null
    };
  }

  function buildHealthAreas_(data){
    const areas=[];
    const propPressure=data.properties_inventory&&data.properties_inventory.pressure||'ok';
    // 1. Banco de dados
    const dbStatus=data.storage_status!=='available'||data.schema_headers_valid===false
      ?'fail'
      :(propPressure==='alert'||propPressure==='critical'?'warn':'ok');
    const dbDetail=data.storage_status!=='available'
      ?'Planilha principal indisponível.'
      :data.schema_headers_valid===false
        ?data.schema_header_issues+' divergência(s) encontrada(s) nos cabeçalhos da planilha.'
        :propPressure!=='ok'
          ?'Armazenamento interno (Script Properties) em '+Math.round(data.properties_inventory.utilization_pct||0)+'% de ocupação.'
          :'Planilha acessível e estrutura de abas validada.';
    areas.push({key:'database',title:'Banco de dados',status:dbStatus,status_label:STATUS_LABELS[dbStatus],summary:dbDetail});

    // 2. Segurança e integridade
    const reconCount=Number(data.reconciliation_candidates&&data.reconciliation_candidates.count||0);
    const secStatus=data.invalid_account_roles>0
      ?'fail'
      :(reconCount>0||data.legacy_unreviewed>0||data.commercial_policy!=='enabled'?'warn':'ok');
    const secDetail=data.invalid_account_roles>0
      ?data.invalid_account_roles+' conta(s) com papel cadastral inválido.'
      :reconCount>0
        ?reconCount+' registro(s) com divergência financeira para reconciliação.'
        :data.legacy_unreviewed>0
          ?data.legacy_unreviewed+' conta(s) legada(s) aguardando revisão cadastral.'
          :data.commercial_policy!=='enabled'
            ?'Política comercial ainda não ativada neste ambiente.'
            :'Autenticação, papéis cadastrais e política comercial íntegros.';
    areas.push({key:'security',title:'Segurança e integridade',status:secStatus,status_label:STATUS_LABELS[secStatus],summary:secDetail});

    // 3. Inteligência artificial
    const breaker=data.ai_breaker||{state:'closed'};
    const aiStatus=data.ai_configuration!=='configured'
      ?'unverified'
      :breaker.state==='open'
        ?'fail'
        :(breaker.state==='half_open'||breaker.configuration_error_at?'warn':'ok');
    const aiDetail=data.ai_configuration!=='configured'
      ?'Credenciais da IA não configuradas nas propriedades do projeto.'
      :breaker.state==='open'
        ?'Proteção automática acionada por falhas recentes no provedor.'
        :breaker.configuration_error_at
          ?'Configurada, com registro anterior de falha de conexão. Realize um teste ou consolidação.'
          :'Serviço configurado e operando normalmente.';
    areas.push({key:'ai',title:'Inteligência artificial',status:aiStatus,status_label:STATUS_LABELS[aiStatus],summary:aiDetail});

    // 4. Publicidade
    const adInconsistent=(data.inconsistent_plans||0)+(data.inconsistent_campaigns||0);
    const adStatus=adInconsistent>0
      ?'fail'
      :data.advertising!=='enabled'
        ?'unverified'
        :(data.sponsored_serving!=='enabled'||data.enabled_plans===0?'warn':'ok');
    const adDetail=adInconsistent>0
      ?adInconsistent+' modalidade(s) ou campanha(s) com configuração inconsistente.'
      :data.advertising!=='enabled'
        ?'Módulo publicitário desativado no momento.'
        :data.sponsored_serving!=='enabled'
          ?'Módulo ativo, porém a veiculação patrocinada está pausada.'
          :data.enabled_plans===0
            ?'Módulo ativo, mas nenhuma modalidade está habilitada.'
            :data.eligible_campaigns+' campanha(s) em veiculação · '+data.enabled_plans+' modalidade(s) ativa(s).';
    areas.push({key:'advertising',title:'Publicidade',status:adStatus,status_label:STATUS_LABELS[adStatus],summary:adDetail});

    // 5. Manutenção
    const adBufferPending=Number(data.properties_inventory&&data.properties_inventory.ad_buffer_events||0);
    const pendingBatches=(data.pending_ai_batches||0)+(adBufferPending>0?1:0);
    const hasAnyMaintenanceRun=!!(data.last_maintenance_at||data.last_ai_usage_flush_at||data.last_appointment_maintenance_at);
    // Both stamps come from Utils.nowIso() (project timezone) and are parsed the same way, so the age never depends on the runtime clock or zone.
    // The daily routine is never a correctness dependency, but a silent trigger leaves buffers and notices unprocessed.
    const lastRun=Date.parse(data.last_maintenance_at||''),stale=data.commercial_policy==='enabled'&&Number.isFinite(lastRun)&&Date.parse(Utils.nowIso())-lastRun>36*3600000;
    const maintStatus=pendingBatches>0||stale
      ?'warn'
      :(!hasAnyMaintenanceRun?'unverified':'ok');
    const maintDetail=stale&&pendingBatches===0
      ?'A manutenção diária não é executada há mais de 36 horas. Use "Consolidar pendências" e confira o gatilho no editor.'
      :pendingBatches>0
      ?(data.pending_ai_batches||0)+' lote(s) de métricas de IA'+(adBufferPending?' e '+adBufferPending+' evento(s) de anúncio':'')+' aguardando consolidação.'
      :!hasAnyMaintenanceRun
        ?'Nenhuma execução registrada ainda. Instale os gatilhos no editor ou consolide manualmente.'
        :'Rotinas e buffers operacionais consolidados.';
    areas.push({key:'maintenance',title:'Manutenção',status:maintStatus,status_label:STATUS_LABELS[maintStatus],summary:maintDetail});

    // 6. Operações pendentes
    const opStatus=data.pending_operations>0?'warn':'ok';
    const opDetail=data.pending_operations>0
      ?data.pending_operations+' operação(ões) administrativa(s) aguardando reconciliação.'
      :'Nenhuma operação administrativa pendente.';
    areas.push({key:'operations',title:'Operações pendentes',status:opStatus,status_label:STATUS_LABELS[opStatus],summary:opDetail});

    // 7. E-mails automáticos (somente quando o módulo existe neste projeto). Desativado por padrão = normal, não "não verificado".
    const mail=data.notifications;
    if(mail){
      const alerts=mail.alerts||[];
      const hard=alerts.some(code=>['WORKER_ERROR','ENVIRONMENT_BLOCKED'].includes(code));
      const mailStatus=!mail.enabled?'warn':(hard?'fail':(alerts.length?'warn':'ok'));
      const labels={TRIGGER_MISSING:'gatilho do processador ausente',TRIGGER_DUPLICATED:'gatilho duplicado',WORKER_SILENT:'processador sem execução recente',WORKER_ERROR:'última execução com erro',
        ENVIRONMENT_BLOCKED:'ambiente bloqueado por segurança',BACKLOG_DELAYED:'fila com atraso',LINK_BASE_MISSING:'URL pública de implantação não configurada',UNCERTAIN_PRESENT:'envio(s) incerto(s) aguardando decisão',DRY_RUN_ENVIRONMENT:'ambiente fora de produção (e-mails só vão para a lista de teste)',MODULE_DISABLED:'módulo desativado',LINK_BASE_MISMATCH:'a URL dos links difere da implantação atual'};
      const mailDetail=!mail.enabled?'Módulo DESATIVADO: nenhum e-mail de agendamento (confirmação, remarcação, cancelamento, avaliação) é gerado nem enviado. Ative em Configurações › Notificações por e-mail.'
        :alerts.length?alerts.map(code=>labels[code]||code).join('; ')+'.'
        :'Processador ativo'+(mail.minutes_since_last_run!==null?' · última execução há '+mail.minutes_since_last_run+' min':'')+'.';
      areas.push({key:'notifications',title:'E-mails automáticos',status:mailStatus,status_label:STATUS_LABELS[mailStatus],summary:mailDetail});
    }

    return areas;
  }

  function inspect(){
    const props=PropertiesService.getScriptProperties();
    const sheet=DB.getSpreadsheet();
    const all=DB.readAll('AD_CAMPAIGNS');
    const people=DB.readAll('USERS');
    const byId=new Map(people.map(user=>[user.user_id,user]));
    const context=CommercialPolicy.context(people,true);
    const canServe=Advertising.servingEnabled();
    const plans=DB.readAll('AD_PLANS');
    const enabledPlans=plans.filter(row=>Advertising.flag(row.enabled)===true&&Advertising.validPlan(row));
    const pendingRows=DB.readColumns('ADMIN_OPERATIONS',['id','action','target_id','status','stage','created_at','result_json'])
      .filter(row=>row.status==='pending');
    const pending=pendingRows.length;
    const schemaCheck=typeof DB.verifySchemaIntegrity==='function'?DB.verifySchemaIntegrity():null;
    const integrity=typeof OperationalIntegrity!=='undefined'&&typeof OperationalIntegrity.inspect==='function'
      ?OperationalIntegrity.inspect():null;
    const aiConfigured=!!(props.getProperty('PROXY_IA_URL')&&props.getProperty('PROXY_IA_KEY')&&props.getProperty('PROXY_IA_MODEL'));
    let triggers=null;
    try{triggers=ScriptApp.getProjectTriggers().map(trigger=>trigger.getHandlerFunction())
      .filter(name=>['encerrarAgendamentosPassados_','manutencaoMetricasIa_','platformDailyMaintenance_'].includes(name));}catch(_){}
    const triggerStatus=triggers===null?'unverifiable_webapp':(triggers.length>0?'installed':'none_installed');

    const result={...identity(),schema_version:AppCache.keys.dbInit(),
      storage_ref:Security.digest(sheet.getId()).slice(0,12),
      storage_status:'available',
      commercial_policy:CommercialPolicy.active()?'enabled':'disabled',
      legacy_professionals:people.filter(user=>user.role==='professional'&&user.commercial_cohort!=='new').length,
      legacy_unreviewed:people.filter(user=>user.role==='professional'&&
        user.commercial_cohort!=='new'&&user.commercial_cohort!=='reviewed').length,
      advertising:Advertising.active()?'enabled':'disabled',
      new_contracts:Advertising.salesEnabled()?'enabled':'disabled',
      sponsored_serving:Advertising.servingEnabled()?'enabled':'disabled',
      available_plans:Advertising.salesEnabled()?enabledPlans.length:0,
      enabled_plans:enabledPlans.length,total_plans:plans.length,
      inconsistent_plans:plans.filter(row=>!Advertising.validPlan(row)).length,
      eligible_campaigns:all.filter(row=>Advertising.eligible(row,byId.get(row.user_id),context,canServe)).length,
      inconsistent_campaigns:all.filter(row=>['active','scheduled'].includes(row.status)&&!Advertising.validVigency(row)).length,
      ai_configuration:aiConfigured?'configured':'unavailable',
      ai_breaker:AiOperations.health(),
      pending_ai_batches:Object.keys(props.getProperties()).filter(key=>key.startsWith('AI_USAGE_')).length,
      invalid_account_roles:people.filter(user=>!['client','professional'].includes(user.role)).length,
      cep_provider_status:'not_checked',
      last_maintenance_at:props.getProperty('LAST_PLATFORM_MAINTENANCE_AT')||null,
      last_appointment_maintenance_at:props.getProperty('LAST_APPOINTMENT_MAINTENANCE_AT')||null,
      last_ai_usage_flush_at:props.getProperty('LAST_AI_USAGE_FLUSH_AT')||null,
      last_ad_event_flush_at:props.getProperty('LAST_AD_EVENT_FLUSH_AT')||null,
      visible_maintenance_triggers:triggers,
      trigger_inspection_status:triggerStatus,
      pending_operations:pending,
      pending_operations_items:pendingRows.slice(0,15).map(r=>({id:r.id,action:r.action,target_id:r.target_id,stage:r.stage,created_at:r.created_at,last_error:PlatformCommerce.lastError_(r)})),
      schema_headers_valid:schemaCheck?schemaCheck.valid:null,
      schema_header_issues:schemaCheck?schemaCheck.issues.length:null,
      reconciliation_candidates:integrity?integrity.reconciliation_candidates:null,
      properties_inventory:typeof Security.propertiesInventory==='function'?Security.propertiesInventory():null,
      legacy_password_hashes:typeof Auth!=='undefined'&&typeof Auth.legacyHashStatus==='function'?Auth.legacyHashStatus():null,
      lock_telemetry:typeof Security.lockTelemetry==='function'?Security.lockTelemetry():null,
      cache_stats:typeof AppCache.stats==='function'?AppCache.stats():null,
      notifications:typeof Notifications!=='undefined'?Notifications.diagnostics():null};

    result.health_areas=buildHealthAreas_(result);
    const priorities=['fail','warn','unverified','ok'];
    result.overall_status=priorities.find(st=>result.health_areas.some(a=>a.status===st))||'ok';
    result.overall_label=STATUS_LABELS[result.overall_status];
    return result;
  }
  return {identity,inspect};
})();
