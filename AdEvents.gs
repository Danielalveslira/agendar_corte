/** Durable, bounded event buffer. A browser confirms an actually rendered placement. */
const AdEvents = (()=>{
  const BUFFER='AD_EVENT_BUFFER_V1', TTL=10*60*1000, MAX_BUFFER=20, FLUSH_BATCH=20, MAX_PROPERTY_CHARS=8500; // one Script Property holds at most ~9 KB; a serialized event is ~400 bytes
  const ROLLUP_TYPE='rollup', ROLLUP_SEAL_MARGIN_DAYS=2, ROLLUP_BATCH=500, PURGE_MIN_KEEP_DAYS=90, PURGE_BATCH=300;
  const DEDUPE_TAIL=FLUSH_BATCH*4+ROLLUP_BATCH; // flush only appends, so a crash-duplicate sits among the newest rows (rollup batches may follow it)
  const props=()=>PropertiesService.getScriptProperties();
  const hash=value=>Security.digest(String(value||''));
  const tz=()=>Utils.getTimezone();
  const localDay=iso=>Utilities.formatDate(new Date(iso),tz(),'yyyy-MM-dd');
  function sign(data){const key=props().getProperty('AD_EVENT_SECRET');if(!key)throw new Error('AD_SECRET_MISSING');
    return Utils.bytesToHex(Utilities.computeHmacSignature(Utilities.MacAlgorithm.HMAC_SHA_256,data,key));}
  function clientHash(user,visitorKey){
    if(user&&user.user_id)return {hash:hash(user.user_id),kind:'user'};
    const key=typeof visitorKey==='string'&&/^[a-zA-Z0-9_-]{16,64}$/.test(visitorKey)?visitorKey:'';
    return key?{hash:hash('anon:'+key),kind:'anon'}:{hash:'',kind:''};
  }
  function issue(campaign,user,conversationId,placement,visitorKey){
    const ch=clientHash(user,visitorKey);
    const data={id:Utilities.getUuid().replace(/-/g,''),campaign_id:campaign.id,user_id:campaign.user_id,
      client_hash:ch.hash,client_kind:ch.kind,conversation_hash:hash(conversationId),placement:placement||'assistant',at:Date.now()};
    const encoded=Utilities.base64EncodeWebSafe(JSON.stringify(data));return encoded+'.'+sign(encoded);
  }
  function verify(token){
    const serialized=String(token||'');
    if(serialized.length>1200)Utils.throwError('Exposição inválida.','INVALID_INPUT');
    const parts=serialized.split('.');if(parts.length!==2||parts[0].length>1000||!/^[a-f0-9]{64}$/.test(parts[1])||!Utils.constantTimeEquals(parts[1],sign(parts[0])))
      Utils.throwError('Exposição inválida.','INVALID_INPUT');
    let data;try{data=JSON.parse(Utilities.newBlob(Utilities.base64DecodeWebSafe(parts[0])).getDataAsString());}catch(_){Utils.throwError('Exposição inválida.','INVALID_INPUT');}
    if(!/^[a-f0-9]{32}$/.test(data.id)||!Number.isFinite(data.at)||data.at>Date.now()+30000)Utils.throwError('Exposição inválida.','INVALID_INPUT');
    return data;
  }
  function buffer(){try{return JSON.parse(props().getProperty(BUFFER)||'[]');}catch(_){throw new Error('AD_BUFFER_CORRUPT');}}
  // Ids already persisted. Appending is the only write, so only the newest rows can hold a duplicate left by an interrupted flush.
  function recentStoredIds_(){
    if(typeof DB.readTailPage==='function')return new Set(DB.readTailPage('AD_EVENTS',1,DEDUPE_TAIL).items.map(row=>row.id));
    return new Set(DB.readColumns('AD_EVENTS',['id']).map(row=>row.id));
  }
  function flushLocked(){
    const rows=buffer();if(!rows.length)return 0;
    const batch=rows.slice(0,FLUSH_BATCH), flushedIds=new Set(batch.map(r=>r.id));
    const existing=recentStoredIds_();
    const fresh=batch.filter(row=>!existing.has(row.id));
    if(fresh.length){DB.appendRows('AD_EVENTS',fresh);SpreadsheetApp.flush();}
    const remaining=buffer().filter(row=>!flushedIds.has(row.id));
    if(remaining.length)props().setProperty(BUFFER,JSON.stringify(remaining));
    else props().deleteProperty(BUFFER);
    if(typeof Utils!=='undefined'&&typeof Utils.nowIso==='function')props().setProperty('LAST_AD_EVENT_FLUSH_AT',Utils.nowIso());
    AppCache.remove('ad_exposure_counts');return fresh.length;
  }
  function frequencyLimit_(){
    try{const value=Number(PlatformCommerce.settings().ad_frequency_per_day);return Number.isInteger(value)&&value>=1&&value<=10?value:2;}catch(_){return 2;}
  }
  function seenCleanup_(){
    const now=Date.now(),before=Math.floor(now/60000)-15;
    Object.keys(props().getProperties()).filter(key=>key.startsWith('AD_SEEN_')&&Number(key.slice(8).split('_')[0])<before)
      .forEach(key=>props().deleteProperty(key));props().setProperty('AD_SEEN_CLEANUP_AT',String(now));
  }
  // Cheap, cached verdict; the full inventory scan (all Script Properties) never runs per event.
  function capacityAllowed_(){
    if(typeof Security==='undefined'||typeof Security.ensurePropertyCapacity!=='function')return true;
    if(AppCache.get('ad_capacity_ok'))return true;
    const allowed=Security.ensurePropertyCapacity(6).allowed;
    if(allowed)AppCache.put('ad_capacity_ok',1,60);
    return allowed;
  }
  function commerceStamp_(){
    if(typeof AppCache.domainVersions!=='function')return '';
    const versions=AppCache.domainVersions();return String(versions.commerce)+'|'+String(versions.accounts);
  }
  function eligibleNow_(data){
    const campaign=DB.readByKey('AD_CAMPAIGNS','id',data.campaign_id),user=campaign&&Users.findById(campaign.user_id,true);
    return !!(campaign&&user&&campaign.user_id===data.user_id&&Advertising.eligible(campaign,user)&&
      (campaign.spaces||'assistant').split(',').includes(data.placement||'assistant'));
  }
  /**
   * Confirms that an exposure token was rendered. Integrity rules, in order:
   * signature + age window; token bound to the signed-in viewer (or to an anonymous visitor); per-token and per-client rate;
   * campaign eligibility at confirmation time; per-client/campaign daily ceiling (the same one pick() applies when issuing);
   * single use (seen window + buffer). Everything that reads sheets runs before the ScriptLock; the lock only guards the
   * read-modify-write of the shared buffer and the dedupe window.
   */
  function confirm(token,type,authToken){
    const eventType=type||'impression';if(!['impression','profile_view'].includes(eventType))Utils.throwError('Evento inválido.','INVALID_INPUT');
    const data=verify(token),age=Date.now()-data.at;
    if(age>TTL)Utils.throwError('Exposição expirada.','EXPIRED');
    if(eventType==='impression'&&age<700)Utils.throwError('Exposição ainda não confirmável.','INVALID_STATE');
    if(data.client_hash&&data.client_kind!=='anon'){
      const viewer=Auth.tryGetAuthUser(authToken);
      if(!viewer||!Utils.constantTimeEquals(hash(viewer.user_id),data.client_hash))Utils.throwError('Exposição inválida.','FORBIDDEN');
    }
    Security.limit('ad_event',data.id,5,600,10000);
    if(data.client_hash)Security.limit('ad_event_client',data.client_hash.slice(0,32),40,600);
    const stamp=commerceStamp_();
    if(!eligibleNow_(data))Utils.throwError('Campanha indisponível.','NOT_FOUND');
    const ceilingPerDay=frequencyLimit_();
    if(eventType==='impression'&&data.client_hash&&(clientCountsByHash_(data.client_hash)[data.campaign_id]||0)>=ceilingPerDay){
      console.warn(JSON.stringify({event:'ad_event_client_capped',campaign_id:data.campaign_id,ceiling:ceilingPerDay}));
      return {recorded:false,duplicate:false,capped:true};
    }
    const capacityOk=capacityAllowed_();
    const configured=Number(props().getProperty('AD_MAX_EVENTS_PER_CAMPAIGN_MINUTE')||120);
    const ceiling=Number.isInteger(configured)&&configured>=20&&configured<=200?configured:120; // ids are ~33 bytes each and share one 9 KB property
    const lock=LockService.getScriptLock(),lockStarted=Date.now();
    if(!lock.tryLock(10000)){console.warn(JSON.stringify({event:'lock_contention',operation:'ad_event_confirm',wait_ms:Date.now()-lockStarted,code:'BUSY'}));Utils.throwError('Sistema ocupado.','BUSY');}
    const waitMs=Date.now()-lockStarted,criticalStarted=Date.now();
    let recorded=null;
    try{
      // A commercial operation holds the same lock while it changes eligibility; if one finished while we waited, revalidate.
      if(!stamp||commerceStamp_()!==stamp){
        if(!eligibleNow_(data))Utils.throwError('Campanha indisponível.','NOT_FOUND');
      }
      const seenKey='AD_SEEN_'+Math.floor(data.at/60000)+'_'+hash(data.campaign_id).slice(0,8),seen=JSON.parse(props().getProperty(seenKey)||'[]');
      let pending=buffer();const id=eventType==='profile_view'?data.id+'_view':data.id;
      if(eventType==='profile_view'&&!pending.some(row=>row.id===data.id)&&!DB.readByKey('AD_EVENTS','id',data.id))
        Utils.throwError('Impressão não confirmada.','INVALID_STATE');
      if(seen.includes(id)||pending.some(row=>row.id===id))return {recorded:true,duplicate:true};
      if(eventType==='impression'&&data.client_hash&&(clientCountsByHash_(data.client_hash)[data.campaign_id]||0)>=ceilingPerDay)
        return {recorded:false,duplicate:false,capped:true};
      if(seen.length>=ceiling){console.warn(JSON.stringify({event:'ad_event_anomaly',campaign_id:data.campaign_id,minute:Math.floor(data.at/60000),count:seen.length}));
        Utils.throwError('Limite temporário de exposição.','RATE_LIMIT');}
      const row={id,campaign_id:data.campaign_id,user_id:data.user_id,client_hash:data.client_hash,
        conversation_hash:data.conversation_hash,type:eventType,occurred_at:new Date().toISOString(),appointment_id:'',placement:data.placement||'assistant'};
      if(pending.length>=MAX_BUFFER-2){try{flushLocked();pending=buffer();}catch(flushErr){if(pending.length>=MAX_BUFFER)Utils.throwError('Armazenamento temporário ocupado.','RATE_LIMIT');}}
      if(!capacityOk){
        try{flushLocked();pending=buffer();}catch(_){}
        if(!Security.ensurePropertyCapacity(6).allowed)Utils.throwError('Limite temporário de eventos atingido.','RATE_LIMIT');
      }
      if(pending.length>=MAX_BUFFER)Utils.throwError('Limite temporário de eventos atingido.','RATE_LIMIT');
      const serializedNext=JSON.stringify(pending.concat([row]));
      if(serializedNext.length>MAX_PROPERTY_CHARS)Utils.throwError('Limite temporário de eventos atingido.','RATE_LIMIT');
      props().setProperty(BUFFER,serializedNext);
      seen.push(id);props().setProperty(seenKey,JSON.stringify(seen));
      if(eventType==='impression'&&data.client_hash)bumpClientCount_(data.client_hash,data.campaign_id);
      recorded=row;
    }finally{lock.releaseLock();console.info(JSON.stringify({event:'lock_duration',operation:'ad_event_confirm',wait_ms:waitMs,critical_ms:Date.now()-criticalStarted}));}
    // Post-lock: cache invalidation and housekeeping never extend the critical section.
    AppCache.remove('ad_exposure_counts');
    AppCache.bumpPlatformVersion(['campaigns','analytics']);
    if(Date.now()-Number(props().getProperty('AD_SEEN_CLEANUP_AT')||0)>900000){try{seenCleanup_();}catch(_){}}
    return {recorded:true,duplicate:false};
  }
  function flush_(){const lock=LockService.getScriptLock();if(!lock.tryLock(10000))return {flushed:0,remaining:buffer().length};
    try{const count=flushLocked(),all=props().getProperties(),before=Math.floor(Date.now()/60000)-15;
      Object.keys(all).filter(key=>key.startsWith('AD_SEEN_')&&Number(key.slice(8).split('_')[0])<before).forEach(key=>props().deleteProperty(key));
      const rem=buffer().length;
      if(!rem&&typeof Utils!=='undefined'&&typeof Utils.nowIso==='function')props().setProperty('LAST_AD_EVENT_FLUSH_AT',Utils.nowIso());
      return {flushed:count,remaining:rem};}finally{lock.releaseLock();}}
  // ---- reads: raw events + buffer, plus the per-day totals of days whose raw rows were purged on purpose ----
  const isRollup=row=>row.type===ROLLUP_TYPE;
  function parseRollup_(row){const m=/^i:(\d+)\|v:(\d+)\|p:([01])$/.exec(String(row.conversation_hash||''));
    return m?{impressions:Number(m[1]),views:Number(m[2]),purged:m[3]==='1'}:{impressions:0,views:0,purged:false};}
  const rollupText_=(i,v,p)=>'i:'+i+'|v:'+v+'|p:'+(p?1:0);
  const rollupDay_=row=>String(row.occurred_at||'').slice(0,10);
  function counts(){const cached=AppCache.get('ad_exposure_counts');if(cached)return cached;
    const result={},stored=DB.readColumns('AD_EVENTS',['id','campaign_id','type','conversation_hash','occurred_at']);
    [...new Map(stored.concat(buffer()).map(row=>[row.id,row])).values()].forEach(row=>{
      if(row.type==='impression')result[row.campaign_id]=(result[row.campaign_id]||0)+1;
      else if(isRollup(row)){const r=parseRollup_(row);if(r.purged)result[row.campaign_id]=(result[row.campaign_id]||0)+r.impressions;}});
    AppCache.put('ad_exposure_counts',result,30);return result;}
  function clientCountsByHash_(target){
    if(!target)return {};
    const day=Utils.todayStr(tz()),key='ad_client_daily_'+target.slice(0,24)+'_'+day;
    const cached=AppCache.get(key);if(cached)return cached;
    const counts={};
    [...new Map(DB.readColumns('AD_EVENTS',['id','campaign_id','type','client_hash','occurred_at']).concat(buffer()).map(row=>[row.id,row])).values()]
      .filter(row=>row.type==='impression'&&row.client_hash===target&&localDay(row.occurred_at)===day)
      .forEach(row=>counts[row.campaign_id]=(counts[row.campaign_id]||0)+1);
    AppCache.put(key,counts,30);return counts;
  }
  function bumpClientCount_(target,campaignId){
    const key='ad_client_daily_'+target.slice(0,24)+'_'+Utils.todayStr(tz()),cached=AppCache.get(key);
    if(cached){cached[campaignId]=(cached[campaignId]||0)+1;AppCache.put(key,cached,30);}
  }
  function recentForClient(clientId,visitorKey){
    const target=clientId?hash(clientId):(typeof visitorKey==='string'&&/^[a-zA-Z0-9_-]{16,64}$/.test(visitorKey)?hash('anon:'+visitorKey):'');
    return clientCountsByHash_(target);
  }
  function periodCounts(start,end){
    const result={};
    [...new Map(DB.readColumns('AD_EVENTS',['id','campaign_id','type','occurred_at','conversation_hash']).concat(buffer()).map(row=>[row.id,row])).values()]
      .forEach(row=>{
        if(row.type==='impression'){const day=localDay(row.occurred_at);if(day>=start&&day<=end)result[row.campaign_id]=(result[row.campaign_id]||0)+1;}
        else if(isRollup(row)){const r=parseRollup_(row),day=rollupDay_(row);if(r.purged&&day>=start&&day<=end)result[row.campaign_id]=(result[row.campaign_id]||0)+r.impressions;}
      });
    return result;
  }
  /** Lifetime impressions and last impression for the given campaigns (Superadmin advertising summary). */
  function impressionSummary(campaignIds){
    let impressions=0,last='';
    const ids=campaignIds instanceof Set?campaignIds:new Set(campaignIds||[]);
    for(const row of DB.readColumns('AD_EVENTS',['campaign_id','type','occurred_at','conversation_hash']).filter(r=>ids.has(r.campaign_id))){
      if(row.type==='impression'){impressions++;if(String(row.occurred_at||'')>last)last=String(row.occurred_at);}
      else if(isRollup(row)){const r=parseRollup_(row);if(r.purged)impressions+=r.impressions;}
    }
    return {impressions,last_impression_at:last||null};
  }
  function attribute(token,professionalId,clientId){
    if(!token)return '';
    const data=verify(token),settings=PlatformCommerce.settings();
    let days=Number(settings.ad_attribution_days||7);if(!Number.isInteger(days)||days<1||days>30)days=7;
    if(Date.now()-data.at>days*86400000||data.user_id!==professionalId||data.client_hash!==hash(clientId))return '';
    const impressions=DB.readColumns('AD_EVENTS',['id','user_id','type','client_hash','occurred_at']).concat(buffer()).filter(row=>row.type==='impression'&&row.user_id===professionalId&&
      row.client_hash===data.client_hash&&Date.now()-Date.parse(row.occurred_at)<=days*86400000);
    const latest=impressions.sort((a,b)=>b.occurred_at.localeCompare(a.occurred_at))[0];
    return latest&&latest.id===data.id?data.campaign_id:'';
  }
  // ---- retention: consolidate (non-destructive, idempotent); purge only by an explicit, gated, manual call ----
  function rollupId_(day,campaignId,placement){return 'rollup_'+day+'_'+campaignId+'_'+placement;}
  /**
   * Seals one totals row per (local day, campaign, placement) for days older than the safety margin. Existing rollups are
   * never rewritten, so totals cannot shrink even if raw rows are later removed. Safe to re-run after any interruption.
   * Totals are kept in AD_EVENTS itself (type 'rollup', counts in conversation_hash) to avoid a new sheet.
   */
  function consolidate_(){
    const today=Utils.todayStr(tz()),cutoff=Utils.addDays(today,-ROLLUP_SEAL_MARGIN_DAYS);
    const utcLimit=Utils.addDays(cutoff,1); // local day <= cutoff implies UTC date <= cutoff+1 (UTC-3)
    const stored=DB.readColumns('AD_EVENTS',['id','campaign_id','user_id','type','occurred_at','placement']);
    const existing=new Set(stored.filter(isRollup).map(row=>row.id)),groups=new Map();
    for(const row of stored){
      if(row.type!=='impression'&&row.type!=='profile_view')continue;
      if(String(row.occurred_at||'').slice(0,10)>utcLimit)continue;
      const day=localDay(row.occurred_at);if(day>cutoff)continue;
      const placement=row.placement||'assistant',id=rollupId_(day,row.campaign_id,placement);
      if(existing.has(id))continue;
      const group=groups.get(id)||{id,day,campaign_id:row.campaign_id,user_id:row.user_id,placement,i:0,v:0};
      if(row.type==='impression')group.i++;else group.v++;
      groups.set(id,group);
    }
    const fresh=[...groups.values()].sort((a,b)=>a.day.localeCompare(b.day)||a.id.localeCompare(b.id)).slice(0,ROLLUP_BATCH);
    if(fresh.length)DB.appendRows('AD_EVENTS',fresh.map(g=>({id:g.id,campaign_id:g.campaign_id,user_id:g.user_id,client_hash:'',conversation_hash:rollupText_(g.i,g.v,false),
      type:ROLLUP_TYPE,occurred_at:g.day+'T00:00:00',appointment_id:'',placement:g.placement})));
    return {sealed_days:new Set(fresh.map(g=>g.day)).size,sealed_rows:fresh.length,already_sealed:existing.size,pending_groups:groups.size-fresh.length};
  }
  /**
   * Manual, editor-only and OFF by default. Requires Script Property AD_EVENTS_PURGE_ENABLED=true and the confirmation text.
   * Only raw rows of sealed days older than max(keep_days, 90) whose totals match the rollup are removed; after a group is
   * fully removed its rollup is flagged purged so every report keeps counting it. Never touches the buffer or recent days.
   */
  function purgeConsolidated_(options){
    const opts=options&&typeof options==='object'?options:{};
    if(props().getProperty('AD_EVENTS_PURGE_ENABLED')!=='true')Utils.throwError('Exclusão de eventos desabilitada.','FORBIDDEN');
    if(opts.confirm!=='EXCLUIR_EVENTOS_CONSOLIDADOS')Utils.throwError('Confirmação ausente.','FORBIDDEN');
    const keep=Math.max(PURGE_MIN_KEEP_DAYS,Math.floor(Number(opts.keep_days)||180)),cutoff=Utils.addDays(Utils.todayStr(tz()),-keep);
    const lock=LockService.getScriptLock();if(!lock.tryLock(10000))Utils.throwError('Sistema ocupado.','BUSY');
    try{
      const stored=DB.readColumns('AD_EVENTS',['id','campaign_id','type','occurred_at','placement','conversation_hash']);
      const rollups=new Map(stored.filter(isRollup).map(row=>[row.id,row]));
      const groups=new Map();
      for(const row of stored){
        if(row.type!=='impression'&&row.type!=='profile_view')continue;
        const day=localDay(row.occurred_at);if(day>cutoff)continue;
        const id=rollupId_(day,row.campaign_id,row.placement||'assistant'),group=groups.get(id)||{id,ids:[],i:0,v:0};
        group.ids.push(row.id);if(row.type==='impression')group.i++;else group.v++;groups.set(id,group);
      }
      const report={deleted:0,groups_completed:0,skipped_mismatch:0,skipped_unsealed:0};
      let budget=Math.min(PURGE_BATCH,Math.max(1,Math.floor(Number(opts.limit)||PURGE_BATCH)));
      for(const group of groups.values()){
        const rollup=rollups.get(group.id);
        if(!rollup){report.skipped_unsealed++;continue;}
        const sealed=parseRollup_(rollup);
        if(group.i>sealed.impressions||group.v>sealed.views){report.skipped_mismatch++;continue;} // late events: keep raw rows for review
        if(group.ids.length>budget)break;
        for(const eventId of group.ids){DB.deleteRowByKey('AD_EVENTS','id',eventId);report.deleted++;budget--;}
        DB.updateRowByKey('AD_EVENTS','id',group.id,{conversation_hash:rollupText_(sealed.impressions,sealed.views,true)});
        report.groups_completed++;
      }
      AppCache.remove('ad_exposure_counts');
      return report;
    }finally{lock.releaseLock();}
  }
  return {issue,confirm,flush_,counts,periodCounts,recentForClient,attribute,impressionSummary,consolidate_,purgeConsolidated_};
})();

/** Editor-only. Does nothing unless AD_EVENTS_PURGE_ENABLED=true and the confirmation text is passed. */
function purgarEventosPublicitariosConsolidados_(options){DB.ensureInitialized();return AdEvents.purgeConsolidated_(options);}
