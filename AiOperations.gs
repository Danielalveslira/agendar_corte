/** Provider health and durable, aggregated usage. No conversation content is stored. */
const AiOperations = (()=>{
  const props=()=>PropertiesService.getScriptProperties();
  const BREAKER='AI_BREAKER_V2_', CONFIG='AI_OPERATIONS_CONFIG_V1', PREFIX='AI_USAGE_';
  const defaults={failure_threshold:3,cooldown_seconds:60,permanent_seconds:900,prices:{}};
  function config(){let saved={};try{saved=JSON.parse(props().getProperty(CONFIG)||'{}');}catch(_){}
    return {...defaults,...saved,prices:saved.prices&&typeof saved.prices==='object'?saved.prices:{}};}
  function withLock(handler,operation){const lock=LockService.getScriptLock(),started=Date.now();
    if(!lock.tryLock(10000)){
      console.warn(JSON.stringify({event:'lock_contention',operation:operation||'ai',wait_ms:Date.now()-started,code:'BUSY'}));
      Utils.throwError('Sistema ocupado.','BUSY');
    }
    const waitMs=Date.now()-started,criticalStarted=Date.now();
    try{return handler();}finally{lock.releaseLock();
      console.info(JSON.stringify({event:'lock_duration',operation:operation||'ai',wait_ms:waitMs,critical_ms:Date.now()-criticalStarted}));}}
  function currentScope(){const p=props(),field=p.getProperty('PROXY_IA_TOKEN_LIMIT_FIELD');
    return [p.getProperty('PROXY_IA_URL')||'',p.getProperty('PROXY_IA_MODEL')||'',
      p.getProperty('PROXY_IA_KEY')||'',field==='max_completion_tokens'?field:'max_tokens'].join('|');}
  function breakerKey(scope){return BREAKER+Security.digest(scope||currentScope()).slice(0,24);}
  function readBreaker(scope){try{return JSON.parse(props().getProperty(breakerKey(scope))||'{}');}catch(_){return {};}}
  function configFingerprint(){return Security.digest(currentScope()+'|'+(props().getProperty('PROXY_IA_ALLOWED_HOSTS')||'')).slice(0,24);}
  function noteConfigurationError(){const fingerprint=configFingerprint(),key='ai_config_error_recent_'+fingerprint;
    if(AppCache.get(key))return;
    props().setProperties({AI_CONFIG_ERROR_AT:Utils.nowIso(),AI_CONFIG_ERROR_SCOPE:fingerprint});AppCache.put(key,true,300);}
  function health(){const state=readBreaker();return {state:state.state||'closed',reason:state.reason||'',
    until:state.until||null,configuration_error_at:props().getProperty('AI_CONFIG_ERROR_SCOPE')===configFingerprint()?
      props().getProperty('AI_CONFIG_ERROR_AT')||null:null};}
  function classify(code){
    if(['AI_HTTP_400','AI_HTTP_404','AI_HTTP_422','AI_RESPONSE_INVALID','AI_TOOL_ARGUMENTS_INVALID'].includes(code))return 'request';
    if(['AI_CONFIG','AI_HTTP_401','AI_HTTP_403'].includes(code))return 'configuration';
    if(code==='AI_HTTP_402')return 'billing';
    if(code==='AI_HTTP_429')return 'rate_limit';
    if(code==='AI_NETWORK'||/^AI_HTTP_5\d\d$/.test(code))return 'temporary';
    return 'request';
  }
  function before(scope){
    const nowPre=Date.now(),statePre=readBreaker(scope);
    if(!statePre.state||statePre.state==='closed')return '';
    if(statePre.state==='open'&&statePre.until>nowPre)Utils.throwError('IA temporariamente indisponível.','AI_CIRCUIT_OPEN');
    if(statePre.state==='half_open'&&statePre.probe_until>nowPre)Utils.throwError('IA temporariamente indisponível.','AI_CIRCUIT_OPEN');
    return withLock(()=>{const now=Date.now(),state=readBreaker(scope),key=breakerKey(scope);
      if(state.state==='open'&&state.until>now)Utils.throwError('IA temporariamente indisponível.','AI_CIRCUIT_OPEN');
      if(state.state==='half_open'&&state.probe_until>now)Utils.throwError('IA temporariamente indisponível.','AI_CIRCUIT_OPEN');
      if(state.state==='open'||state.state==='half_open'){
        const id=Utilities.getUuid();props().setProperty(key,JSON.stringify({state:'half_open',probe_id:id,probe_until:now+45000,
          failures:state.failures||0,reason:state.reason||''}));return id;
      }
      return '';
    },'ai_breaker_before');
  }
  function after(probe,code,retrySeconds,scope){
    if(!code){
      try{
        const fp=configFingerprint();
        if(props().getProperty('AI_CONFIG_ERROR_SCOPE')===fp){
          props().deleteProperty('AI_CONFIG_ERROR_AT');
          props().deleteProperty('AI_CONFIG_ERROR_SCOPE');
        }
      }catch(_){}
    }
    if(!code&&!probe){
      const cur=readBreaker(scope);
      if((!cur.state||cur.state==='closed')&&!cur.failures)return;
    }
    return withLock(()=>{const state=readBreaker(scope),key=breakerKey(scope),now=Date.now(),cfg=config();
      if(probe&&state.probe_id!==probe)return;
      if(!code){props().setProperty(key,JSON.stringify({state:'closed',failures:0,reason:'',until:0}));return;}
      const category=classify(code);
      if(category==='request'){if(probe)props().setProperty(key,JSON.stringify({state:'closed',failures:0,reason:''}));return;}
      const failures=(state.failures||0)+1,permanent=['configuration','billing'].includes(category);
      const open=permanent||!!probe||failures>=cfg.failure_threshold;
      const wait=Math.max(permanent?cfg.permanent_seconds:cfg.cooldown_seconds,Math.min(3600,Number(retrySeconds)||0));
      props().setProperty(key,JSON.stringify(open?{state:'open',failures,reason:category,until:now+wait*1000}:
        {state:'closed',failures,reason:category,until:0}));
    },'ai_breaker_after');
  }
  // ---- Telemetry: one small daily aggregate (no messages, no PII) --------------------------------------------
  const TELEM='AI_TELEM_V1_',BUCKETS=[250,500,1000,1500,2000,3000,5000,8000,12000,20000],TELEM_RETENTION_DAYS=45,MAX_REASONS=12;
  const emptyTelemetry=day=>({day,calls:0,failures:0,lat:Array(BUCKETS.length+1).fill(0),lat_sum:0,reasons:{},
    calls_measured:0,tok_in:0,tok_out:0,tok_cached:0,calls_estimated:0,est_in:0,est_out:0,
    cost_measured:0,cost_estimated:0,cost_unavailable:0,
    ai_turns:0,fallbacks:0,fallback_reasons:{},deterministic:0,substituted:0,json_mode:0,json_repair:0,tools:0,tool_names:{}});
  function readTelemetry(raw,day){let row=null;try{row=JSON.parse(raw||'null');}catch(_){}
    return row&&typeof row==='object'?Object.assign(emptyTelemetry(day),row):emptyTelemetry(day);}
  function bump(map,key,by){const k=String(key||'OTHER').replace(/[^A-Za-z0-9_.:-]/g,'').slice(0,40)||'OTHER';
    const target=Object.prototype.hasOwnProperty.call(map,k)||Object.keys(map).length<MAX_REASONS?k:'OTHER';map[target]=(map[target]||0)+(by||1);}
  function bucketOf(ms){const i=BUCKETS.findIndex(limit=>ms<=limit);return i<0?BUCKETS.length:i;}
  function percentile(hist,q){const total=hist.reduce((a,b)=>a+b,0);if(!total)return null;
    const target=Math.max(1,Math.ceil(q*total));let seen=0;
    for(let i=0;i<hist.length;i++){if(seen+hist[i]>=target){const lo=i?BUCKETS[i-1]:0,hi=i<BUCKETS.length?BUCKETS[i]:BUCKETS[BUCKETS.length-1];
      return Math.round(lo+(hi-lo)*((target-seen)/hist[i]));}seen+=hist[i];}
    return BUCKETS[BUCKETS.length-1];}
  // Events raised while answering a chat turn are accumulated in memory and written once by commitNotes().
  let notes=null;
  function freshNotes(){return {ai_turns:0,fallbacks:0,fallback_reasons:{},deterministic:0,substituted:0,json_mode:0,json_repair:0,tools:0,tool_names:{}};}
  function note(event,detail){notes=notes||freshNotes();
    if(event==='ai_turn')notes.ai_turns++;
    else if(event==='fallback'){notes.fallbacks++;bump(notes.fallback_reasons,detail);}
    else if(event==='deterministic')notes.deterministic++;
    else if(event==='substituted')notes.substituted++;
    else if(event==='json_mode')notes.json_mode++;
    else if(event==='json_repair')notes.json_repair++;
    else if(event==='tool_call'){notes.tools++;bump(notes.tool_names,detail);}}
  function commitNotes(){
    if(!notes)return false;const pending=notes;notes=null;
    const lock=LockService.getScriptLock();
    // Telemetry never blocks or fails a customer-facing turn.
    try{if(!lock.tryLock(1500))return false;}catch(_){return false;}
    try{const day=Utils.todayStr(Utils.getTimezone()),key=TELEM+day,row=readTelemetry(props().getProperty(key),day);
      ['ai_turns','fallbacks','deterministic','substituted','json_mode','json_repair','tools'].forEach(field=>{row[field]+=pending[field];});
      Object.keys(pending.fallback_reasons).forEach(k=>bump(row.fallback_reasons,k,pending.fallback_reasons[k]));
      Object.keys(pending.tool_names).forEach(k=>bump(row.tool_names,k,pending.tool_names[k]));
      props().setProperty(key,JSON.stringify(row));return true;
    }catch(_){return false;}finally{lock.releaseLock();}}
  function quality(start,end){
    const total=emptyTelemetry('');let found=0;
    Object.entries(props().getProperties()).forEach(([key,value])=>{
      if(!key.startsWith(TELEM))return;const day=key.slice(TELEM.length);if(day<start||day>end)return;
      const row=readTelemetry(value,day);found++;
      ['calls','failures','lat_sum','calls_measured','tok_in','tok_out','tok_cached','calls_estimated','est_in','est_out','cost_measured','cost_estimated',
        'cost_unavailable','ai_turns','fallbacks','deterministic','substituted','json_mode','json_repair','tools'].forEach(f=>{total[f]+=Number(row[f])||0;});
      row.lat.forEach((n,i)=>{total.lat[i]+=Number(n)||0;});
      ['reasons','fallback_reasons','tool_names'].forEach(map=>Object.keys(row[map]||{}).forEach(k=>bump(total[map],k,Number(row[map][k])||0)));});
    const rate=(a,b)=>b>0?Math.round(a/b*1000)/10:null;
    return {days_with_data:found,calls:total.calls,failures:total.failures,failure_rate_percent:rate(total.failures,total.calls),
      latency:{samples:total.lat.reduce((a,b)=>a+b,0),avg_ms:total.calls?Math.round(total.lat_sum/total.calls):null,
        median_ms:percentile(total.lat,0.5),p95_ms:percentile(total.lat,0.95)},
      chat:{ai_turns:total.ai_turns,fallbacks:total.fallbacks,fallback_rate_percent:rate(total.fallbacks,total.ai_turns),
        deterministic_answers:total.deterministic,substituted_answers:total.substituted,json_mode_entries:total.json_mode,json_repairs:total.json_repair,
        fallback_reasons:total.fallback_reasons},
      tools:{calls:total.tools,by_name:total.tool_names},
      tokens:{measured:{calls:total.calls_measured,input:total.tok_in,output:total.tok_out,cached:total.tok_cached},
        estimated:{calls:total.calls_estimated,input:total.est_in,output:total.est_out}},
      cost_microcents:{measured:total.cost_measured,estimated:total.cost_estimated,unavailable_calls:total.cost_unavailable},
      failure_reasons:total.reasons};
  }
  function record(meta,model,elapsed,status,usage,error,sizes){
    const operation=String(meta?.operation||'attendance').slice(0,30),professional=String(meta?.professional_id||'').slice(0,80);
    const day=Utils.todayStr(Utils.getTimezone()),key=PREFIX+Security.digest([day,professional,model,operation].join('|')).slice(0,32);
    const input=Number(usage?.prompt_tokens),output=Number(usage?.completion_tokens);
    const cached=Number(usage?.prompt_tokens_details?.cached_tokens||0),known=usage&&Number.isSafeInteger(input)&&input>=0&&
      Number.isSafeInteger(output)&&output>=0&&Number.isSafeInteger(cached)&&cached>=0&&cached<=input;
    const price=config().prices[model]||{},priced=known&&[price.input_cents_per_million,price.output_cents_per_million].every(Number.isSafeInteger)&&
      (cached===0||Number.isSafeInteger(price.cached_cents_per_million));
    const cost=priced?(input-cached)*price.input_cents_per_million+cached*(price.cached_cents_per_million||0)+
      output*price.output_cents_per_million:0;
    withLock(()=>{let row;try{row=JSON.parse(props().getProperty(key)||'null');}catch(_){}
      if(!row&&typeof Security!=='undefined'&&typeof Security.ensurePropertyCapacity==='function'){
        const cap=Security.ensurePropertyCapacity(5);
        if(!cap.allowed)return;
      }
      if(!row)row={id:Utilities.getUuid(),day,professional_id:professional,model,operation,calls:0,interactions:0,
        failures:0,input_tokens:0,output_tokens:0,cached_tokens:0,unknown_usage:0,unknown_cost:0,cost_microcents:0,elapsed_ms:0};
      row.calls++;if(meta?.first)row.interactions++;if(error||status<200||status>=300)row.failures++;
      row.elapsed_ms+=Math.max(0,Number(elapsed)||0);
      if(known){row.input_tokens+=input;row.output_tokens+=output;row.cached_tokens+=cached;}
      else row.unknown_usage++;
      if(priced)row.cost_microcents+=cost;else row.unknown_cost++;
      const failed=!!error||status<200||status>=300,tkey=TELEM+day,telemetry=readTelemetry(props().getProperty(tkey),day),ms=Math.max(0,Number(elapsed)||0);
      telemetry.calls++;telemetry.lat[bucketOf(ms)]++;telemetry.lat_sum+=ms;
      if(failed){telemetry.failures++;bump(telemetry.reasons,error||'AI_HTTP_'+status);}
      else if(known){telemetry.calls_measured++;telemetry.tok_in+=input;telemetry.tok_out+=output;telemetry.tok_cached+=cached;
        if(priced)telemetry.cost_measured+=cost;else telemetry.cost_unavailable++;}
      else{telemetry.calls_estimated++;const estIn=Math.ceil((Number(sizes?.in_chars)||0)/4),estOut=Math.ceil((Number(sizes?.out_chars)||0)/4);
        telemetry.est_in+=estIn;telemetry.est_out+=estOut;
        if([price.input_cents_per_million,price.output_cents_per_million].every(Number.isSafeInteger))
          telemetry.cost_estimated+=estIn*price.input_cents_per_million+estOut*price.output_cents_per_million;
        else telemetry.cost_unavailable++;}
      props().setProperties({[key]:JSON.stringify(row),[tkey]:JSON.stringify(telemetry)});
    },'ai_usage_record');
  }
  function flush_(){return withLock(()=>{const all=props().getProperties(),allKeys=Object.keys(all).filter(key=>key.startsWith(PREFIX));
    const cutoff=new Date(Date.now()-TELEM_RETENTION_DAYS*86400000).toISOString().slice(0,10);
    Object.keys(all).filter(key=>key.startsWith(TELEM)&&key.slice(TELEM.length)<cutoff).forEach(key=>props().deleteProperty(key));
    if(!allKeys.length){props().setProperty('LAST_AI_USAGE_FLUSH_AT',Utils.nowIso());return {flushed:0,remaining:0};}
    const batchKeys=allKeys.slice(0,100),rows=batchKeys.map(key=>({key,row:JSON.parse(all[key])}));
    const existing=new Set(DB.readColumns('AI_USAGE_BATCHES',['id']).map(row=>row.id));
    const fresh=rows.filter(item=>!existing.has(item.row.id));
    if(fresh.length){DB.appendRows('AI_USAGE_BATCHES',fresh.map(item=>item.row));SpreadsheetApp.flush();}
    rows.forEach(item=>props().deleteProperty(item.key));
    if(allKeys.length===batchKeys.length)props().setProperty('LAST_AI_USAGE_FLUSH_AT',Utils.nowIso());
    return {flushed:fresh.length,remaining:allKeys.length-batchKeys.length};
  },'ai_usage_flush');}
  function summary(start,end){
    const stored=DB.readAll('AI_USAGE_BATCHES'),pending=Object.entries(props().getProperties()).filter(([key])=>key.startsWith(PREFIX))
      .map(([,value])=>JSON.parse(value));
    const unique=new Map();stored.concat(pending).forEach(row=>unique.set(row.id,row));
    const rows=[...unique.values()].filter(row=>row.day>=start&&row.day<=end),totals={calls:0,interactions:0,failures:0,
      input_tokens:0,output_tokens:0,cached_tokens:0,unknown_usage:0,unknown_cost:0,cost_microcents:0,elapsed_ms:0};
    const daily=Object.create(null),monthly=Object.create(null),models=Object.create(null),professionals=Object.create(null),operations=Object.create(null);
    for(const row of rows){const month=row.day.slice(0,7),groups=[totals,daily[row.day]||(daily[row.day]={...totals}),
      monthly[month]||(monthly[month]={...totals}),
      models[row.model]||(models[row.model]={...totals}),professionals[row.professional_id||'unassigned']||(professionals[row.professional_id||'unassigned']={...totals}),
      operations[row.operation]||(operations[row.operation]={...totals})];
      for(const group of groups)Object.keys(totals).forEach(field=>group[field]+=Number(row[field]||0));}
    return {period:{start,end},totals,daily,monthly,models,professionals,operations,breaker:health(),prices:config().prices,quality:quality(start,end)};
  }
  function saveConfig(token,adminToken,input){const actor=AdminAuth.requireAdmin(token,adminToken,true),data=input||{};
    const threshold=Number(data.failure_threshold),cooldown=Number(data.cooldown_seconds),permanent=Number(data.permanent_seconds);
    if(!Number.isInteger(threshold)||threshold<2||threshold>10||!Number.isInteger(cooldown)||cooldown<15||cooldown>3600||
      !Number.isInteger(permanent)||permanent<60||permanent>86400)Utils.throwError('Configuração inválida.','INVALID_INPUT');
    const prices={};for(const [model,value] of Object.entries(data.prices||{})){
      if(!/^[a-zA-Z0-9._-]{1,80}$/.test(model))Utils.throwError('Modelo inválido.','INVALID_INPUT');
      const inputPrice=Number(value.input_cents_per_million),outputPrice=Number(value.output_cents_per_million),
        cachedPrice=value.cached_cents_per_million===''||value.cached_cents_per_million==null?null:Number(value.cached_cents_per_million);
      if(!Number.isSafeInteger(inputPrice)||inputPrice<0||!Number.isSafeInteger(outputPrice)||outputPrice<0||
        cachedPrice!==null&&(!Number.isSafeInteger(cachedPrice)||cachedPrice<0))
        Utils.throwError('Preço inválido.','INVALID_INPUT');
      prices[model]={input_cents_per_million:inputPrice,output_cents_per_million:outputPrice,
        ...(cachedPrice===null?{}:{cached_cents_per_million:cachedPrice})};
    }
    const next={failure_threshold:threshold,cooldown_seconds:cooldown,permanent_seconds:permanent,prices};
    withLock(()=>{props().setProperty(CONFIG,JSON.stringify(next));AppCache.bumpPlatformVersion(['ai']);
      AdminAudit.record('ai_operations_config',actor.user_id,'',{},
      {failure_threshold:threshold,cooldown_seconds:cooldown,permanent_seconds:permanent,models:Object.keys(prices)},'','success');});
    return next;
  }
  return {before,after,record,summary,saveConfig,config,flush_,classify,health,noteConfigurationError,note,commitNotes};
})();

/** Install from the Apps Script editor after deployment. */
function instalarGatilhoMetricasIa_(){
  const name='manutencaoMetricasIa_';
  const lock=LockService.getScriptLock();
  if(!lock.tryLock(10000))Utils.throwError('Sistema ocupado.','BUSY');
  try{
    if(ScriptApp.getProjectTriggers().some(trigger=>[name,'platformDailyMaintenance_'].includes(trigger.getHandlerFunction())))return {installed:false};
    ScriptApp.newTrigger(name).timeBased().everyDays(1).atHour(7).inTimezone(Utils.getTimezone()).create();return {installed:true};
  }finally{lock.releaseLock();}
}
function manutencaoMetricasIa_(){DB.ensureInitialized();return AiOperations.flush_();}
