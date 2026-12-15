/** Persistent global ceilings and per-key best-effort throttling. */
const Security = (function () {
  function digest(text) {
    return Utils.bytesToHex(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256,String(text),Utilities.Charset.UTF_8));
  }
  const QUOTA_BYTES = 512000;
  function recordLockMetric_(operation, waitMs, criticalMs, busy) {
    try {
      if (typeof AppCache === 'undefined' || typeof AppCache.get !== 'function') return;
      const cur = AppCache.get('lock_telemetry_v1') || { acquisitions: 0, busy_count: 0, total_wait_ms: 0, max_wait_ms: 0, max_critical_ms: 0, by_op: {} };
      if (busy) cur.busy_count = (cur.busy_count || 0) + 1;
      else cur.acquisitions = (cur.acquisitions || 0) + 1;
      cur.total_wait_ms = (cur.total_wait_ms || 0) + Math.max(0, waitMs || 0);
      if (waitMs > (cur.max_wait_ms || 0)) cur.max_wait_ms = waitMs;
      if (criticalMs > (cur.max_critical_ms || 0)) cur.max_critical_ms = criticalMs;
      const op = String(operation || 'unspecified').slice(0, 40);
      const entry = cur.by_op[op] || { ok: 0, busy: 0, max_wait_ms: 0 };
      if (busy) entry.busy++; else entry.ok++;
      if (waitMs > entry.max_wait_ms) entry.max_wait_ms = waitMs;
      cur.by_op[op] = entry;
      AppCache.put('lock_telemetry_v1', cur, 3600);
    } catch (_) {}
  }
  function lockTelemetry() {
    try {
      const cur = (typeof AppCache !== 'undefined' && AppCache.get('lock_telemetry_v1')) || null;
      if (!cur) return { status: 'no_recent_samples', acquisitions: 0, busy_count: 0, avg_wait_ms: 0, max_wait_ms: 0, max_critical_ms: 0 };
      const avg = cur.acquisitions ? Math.round(cur.total_wait_ms / cur.acquisitions) : 0;
      return { status: 'measured_ephemeral', acquisitions: cur.acquisitions, busy_count: cur.busy_count, avg_wait_ms: avg, max_wait_ms: cur.max_wait_ms, max_critical_ms: cur.max_critical_ms, by_op: cur.by_op };
    } catch (_) {
      return { status: 'unavailable', acquisitions: 0, busy_count: 0, avg_wait_ms: 0, max_wait_ms: 0, max_critical_ms: 0 };
    }
  }
  // Scopes that must survive cache loss (authentication and account recovery). They use Script Properties under ScriptLock.
  const PERSISTENT_SCOPES = ['login','login_identity','login_device','register','register_notice','recovery','reset','verify','verify_resend','admin_otp','admin_reauth'];
  // Scopes that spend money or provider quota. Their global ceiling is persistent so that clearing the cache does not reopen it.
  const COST_SCOPES = ['ai','chat','analytics_ai','platform_ai','profile_bio_ai'];
  const HOUR_MS = 3600000;
  /**
   * limit(scope, key, count, seconds, globalDaily)
   *  - count/seconds: ceiling for ONE identity (user id, visitor/conversation id, e-mail digest) in a short window.
   *  - globalDaily: complementary platform ceiling for the scope. It is enforced per hour (daily/8, never below count)
   *    so an abusive burst blocks the scope for at most the current hour instead of the whole day, and each scope has its
   *    own pool: exhausting 'chat' or 'ai' can never consume the 'login', 'register', 'verify' or booking capacity.
   *  - Only persistent and cost scopes take ScriptLock; the remaining scopes are cache-only and lock-free (best effort).
   */
  function globalHourlyCeiling_(count, daily) { return Math.max(Number(count) || 1, Math.ceil(Number(daily) / 8)); }
  function limit(scope, key, count, seconds, daily) {
    const persistent = PERSISTENT_SCOPES.includes(scope);
    const costly = COST_SCOPES.includes(scope);
    const keyDigest = digest(key).slice(0, 32);
    const nowPre = Date.now(), winPre = Math.floor(nowPre / (seconds * 1000));
    const cacheKeyPre = 'rate_' + scope + '_' + keyDigest + '_' + winPre;
    const hour = Math.floor(nowPre / HOUR_MS);
    const ceiling = daily ? globalHourlyCeiling_(count, daily) : 0;
    if (!persistent && !costly) {
      const used = Number(AppCache.get(cacheKeyPre) || 0);
      if (used >= count) Utils.throwError('Muitas solicitações. Tente mais tarde.', 'RATE_LIMIT');
      if (ceiling) {
        const gKey = 'rateg_' + scope + '_' + hour;
        const g = Number(AppCache.get(gKey) || 0);
        if (g >= ceiling) Utils.throwError('Limite temporário atingido. Tente mais tarde.', 'RATE_LIMIT');
        AppCache.put(gKey, g + 1, 3700);
      }
      AppCache.put(cacheKeyPre, used + 1, seconds);
      return;
    }
    if (costly && Number(AppCache.get(cacheKeyPre) || 0) >= count) {
      Utils.throwError('Muitas solicitações. Tente mais tarde.', 'RATE_LIMIT');
    }
    const lock=LockService.getScriptLock();
    const lockStarted=Date.now();
    if(!lock.tryLock(3000)) {
      recordLockMetric_('rate_' + scope, Date.now() - lockStarted, 0, true);
      Utils.throwError('Sistema ocupado. Tente novamente.','BUSY');
    }
    const waitMs=Date.now()-lockStarted,criticalStarted=Date.now();
    try {
      const now=Date.now(), props=PropertiesService.getScriptProperties();
      const gProp='rateh_'+scope+'_'+Math.floor(now/HOUR_MS);
      const gTotal=ceiling?Number(props.getProperty(gProp)||0):0;
      if(ceiling&&gTotal>=ceiling) Utils.throwError('Limite temporário atingido. Tente mais tarde.','RATE_LIMIT');
      const window=Math.floor(now/(seconds*1000));
      const cacheKey='rate_'+scope+'_'+keyDigest+'_'+window;
      const propertyKey='rw_'+scope+'_'+keyDigest+'_'+window;
      if(persistent && Number(props.getProperty('rw_cleanup')||0)<now-900000) {
        const all=props.getProperties();
        Object.keys(all).filter(k=>k.startsWith('rw_')&&k!=='rw_cleanup'&&Number(String(all[k]).split(':')[1])<=now).forEach(k=>props.deleteProperty(k));
        props.setProperty('rw_cleanup',String(now));
      }
      const n=persistent?Number(String(props.getProperty(propertyKey)||'0:0').split(':')[0]):Number(AppCache.get(cacheKey)||0);
      if(n>=count) Utils.throwError('Muitas solicitações. Tente mais tarde.','RATE_LIMIT');
      if(ceiling){props.setProperty(gProp,String(gTotal+1));props.deleteProperty('rateh_'+scope+'_'+(Math.floor(now/HOUR_MS)-2));}
      if(persistent) props.setProperty(propertyKey,(n+1)+':'+((window+1)*seconds*1000));
      else AppCache.put(cacheKey,n+1,seconds);
    } finally {
      const criticalMs=Date.now()-criticalStarted;
      lock.releaseLock();
      recordLockMetric_('rate_' + scope, waitMs, criticalMs, false);
      console.info(JSON.stringify({event:'rate_limit_lock',scope,wait_ms:waitMs,critical_ms:criticalMs}));
    }
  }
  function loginFlooded(){return Number(PropertiesService.getScriptProperties().getProperty('login_flood_until')||0)>Date.now();}
  /**
   * Progressive per-identity throttle. It never locks an account out permanently and is bypassed by a server-signed
   * trusted-device token (the account owner's own browser), so a third party who only knows the e-mail cannot keep the owner out.
   * Delay after the Nth failure inside a 10-minute window: 0 for N<5, then 15s, 30s, 60s ... capped at 15 min.
   */
  const IDENTITY_FREE_FAILURES = 5;
  function identityDelayMs_(failures) {
    return failures < IDENTITY_FREE_FAILURES ? 0 : Math.min(900000, 15000 * Math.pow(2, failures - IDENTITY_FREE_FAILURES));
  }
  function identityKey_(email) { return 'rw_login_identity_' + digest(email).slice(0, 32) + '_' + Math.floor(Date.now() / 600000); }
  function loginIdentityBlocked(email, trustedDevice) {
    if (trustedDevice === true) return false;
    const parts = String(PropertiesService.getScriptProperties().getProperty(identityKey_(email)) || '0:0:0').split(':');
    const failures = Number(parts[0]) || 0, last = Number(parts[2]) || 0;
    return failures >= IDENTITY_FREE_FAILURES && Date.now() < last + identityDelayMs_(failures);
  }
  function noteLoginFailure(email){
    const lock=LockService.getScriptLock();if(!lock.tryLock(3000))return;
    try{
      const props=PropertiesService.getScriptProperties(),now=Date.now(),window=Math.floor(now/300000),key='login_fail_'+window;
      const count=Number(props.getProperty(key)||0)+1;
      props.setProperty(key,String(count));props.deleteProperty('login_fail_'+(window-2));
      if(count>=180)props.setProperty('login_flood_until',String((window+1)*300000));
      if(email){
        const ik=identityKey_(email),parts=String(props.getProperty(ik)||'0:0:0').split(':');
        props.setProperty(ik,((Number(parts[0])||0)+1)+':'+((Math.floor(now/600000)+1)*600000)+':'+now);
      }
    }finally{lock.releaseLock();}
  }
  // The caller holds ScriptLock while acquiring. Unlike CacheService, this lease
  // cannot disappear prematurely. Expiry exceeds the Apps Script execution limit.
  function acquireConversationLease(id, requestId) {
    const props=PropertiesService.getScriptProperties(), now=Date.now();
    const key='chat_lease_'+id;
    const old=String(props.getProperty(key)||'').split(':');
    if(Number(old[1])>now) Utils.throwError('Aguarde a mensagem anterior.','BUSY');
    if(Number(props.getProperty('chat_lease_cleanup')||0)<now-900000) {
      const all=props.getProperties();
      Object.keys(all).filter(k=>k.startsWith('chat_lease_')&&k!=='chat_lease_cleanup'&&Number(String(all[k]).split(':')[1])<=now).forEach(k=>props.deleteProperty(k));
      props.setProperty('chat_lease_cleanup',String(now));
    }
    props.setProperty(key,requestId+':'+(now+420000));
  }
  function releaseConversationLease(id,requestId) {
    const lock=LockService.getScriptLock();
    if(!lock.tryLock(3000)) return; // expires automatically if cleanup cannot run
    try {
      const props=PropertiesService.getScriptProperties(),key='chat_lease_'+id;
      if(String(props.getProperty(key)||'').split(':')[0]===requestId) props.deleteProperty(key);
    } finally {lock.releaseLock();}
  }
  function thresholds_(props) {
    const num = (k, def, min, max) => { const v = Number(props.getProperty(k)); return Number.isFinite(v) && v >= min && v <= max ? v : def; };
    const attention = num('PROP_ATTENTION_PCT', 60, 40, 80);
    const alert = num('PROP_ALERT_PCT', 75, attention + 5, 90);
    const critical = num('PROP_CRITICAL_PCT', 90, alert + 5, 97);
    return { attention, alert, critical };
  }
  function isTemporaryKey_(k) {
    return k.startsWith('rev_') || k.startsWith('rw_') || k.startsWith('rate_') || k.startsWith('rateh_') || k.startsWith('login_fail_') ||
      k === 'login_flood_until' || k.startsWith('chat_lease_') || k.startsWith('chat_v4_checkpoint_') ||
      k.startsWith('AI_USAGE_') || k.startsWith('AI_BREAKER_') || k.startsWith('AD_SEEN_') ||
      k === 'AD_EVENT_BUFFER_V1' || k.startsWith('commercial_notice_');
  }
  function propertiesInventory() {
    const props=PropertiesService.getScriptProperties();
    const all=props.getProperties();
    const limits=thresholds_(props);
    const domains={auth:0,security:0,conversation:0,ai:0,advertising:0,platform:0,other:0};
    const bytes={auth:0,security:0,conversation:0,ai:0,advertising:0,platform:0,other:0};
    const largest={auth:0,security:0,conversation:0,ai:0,advertising:0,platform:0,other:0};
    let totalBytes=0, largestBytes=0, totalKeys=0, temporaryKeys=0, persistentKeys=0, adBufferEvents=0;
    for (const [k,v] of Object.entries(all)) {
      const size=String(k).length+String(v||'').length;
      totalKeys++; totalBytes+=size; if(size>largestBytes) largestBytes=size;
      if(isTemporaryKey_(k)) temporaryKeys++; else persistentKeys++;
      if(k==='AD_EVENT_BUFFER_V1'){try{adBufferEvents=JSON.parse(v||'[]').length;}catch(_){adBufferEvents=-1;}}
      let domain='other';
      if(k.startsWith('rev_')||k==='AUTH_HMAC_SECRET'||k.startsWith('SUPERADMIN_')) domain='auth';
      else if(k.startsWith('rw_')||k.startsWith('rate_')||k.startsWith('rateh_')||k.startsWith('login_fail_')||k==='login_flood_until'||k.startsWith('chat_lease_')) domain='security';
      else if(k.startsWith('chat_v4_checkpoint_')) domain='conversation';
      else if(k.startsWith('AI_')||k.startsWith('PROXY_IA_')) domain='ai';
      else if(k.startsWith('AD_')||k==='ADS_ACTIVE') domain='advertising';
      else if(k.startsWith('COMMERCIAL_')||k.startsWith('LAST_')||k.startsWith('commercial_notice_')||k==='DB_SCHEMA_VERIFIED'||k==='APP_ENVIRONMENT'||k==='SPREADSHEET_ID'||k.startsWith('PROP_')||k.startsWith('NOTIF')) domain='platform';
      domains[domain]++; bytes[domain]+=size;
      if(size>largest[domain]) largest[domain]=size;
    }
    const pct=Math.round((totalBytes/QUOTA_BYTES)*1000)/10;
    const pressure=pct>=limits.critical?'critical':pct>=limits.alert?'alert':pct>=limits.attention?'attention':'ok';
    return {total_keys:totalKeys, temporary_keys:temporaryKeys, persistent_keys:persistentKeys,
      approx_bytes:totalBytes, largest_key_bytes:largestBytes, quota_bytes:QUOTA_BYTES,
      utilization_pct:pct, thresholds_pct:limits, pressure, ad_buffer_events:adBufferEvents,
      domains, domain_bytes:bytes, domain_largest_bytes:largest};
  }
  function cleanupExpiredProperties(emergencyShed) {
    const props=PropertiesService.getScriptProperties();
    const all=props.getProperties(), now=Date.now();
    const minuteCutoff=Math.floor(now/60000)-15;
    const dayCutoff=Math.floor(now/86400000)-1;
    const failCutoff=Math.floor(now/300000)-1;
    const hourCutoff=Math.floor(now/3600000)-1;
    const noticeCutoffMs=now-120*86400000;
    let removed=0;
    for (const [k,v] of Object.entries(all)) {
      let expire=false;
      if(k.startsWith('rev_')) { const exp=Number(v); expire=Number.isFinite(exp)&&exp<=now; }
      else if(k.startsWith('rw_')&&k!=='rw_cleanup') { const exp=Number(String(v).split(':')[1]); expire=Number.isFinite(exp)&&exp<=now; }
      else if(k.startsWith('chat_lease_')&&k!=='chat_lease_cleanup') { const exp=Number(String(v).split(':')[1]); expire=Number.isFinite(exp)&&exp<=now; }
      else if(k.startsWith('chat_v4_checkpoint_')) { try{const rec=JSON.parse(v); expire=!rec||!Number.isFinite(rec.until)||rec.until<=now;}catch(_){expire=true;} }
      else if(k.startsWith('AD_SEEN_')) { const m=Number(k.slice(8).split('_')[0]); expire=emergencyShed===true||(Number.isFinite(m)&&m<minuteCutoff); }
      else if(k.startsWith('rateh_')) { const h=Number(k.slice(k.lastIndexOf('_')+1)); expire=Number.isFinite(h)&&h<hourCutoff; }
      else if(k.startsWith('rate_')) { const d=Number(k.slice(k.lastIndexOf('_')+1)); expire=Number.isFinite(d)&&d<dayCutoff; }
      else if(k.startsWith('login_fail_')) { const w=Number(k.slice(11)); expire=Number.isFinite(w)&&w<failCutoff; }
      else if(k==='login_flood_until') { const exp=Number(v); expire=Number.isFinite(exp)&&exp<=now; }
      else if(k.startsWith('commercial_notice_')) { const ts=Number(v); expire=Number.isFinite(ts)&&ts>0&&ts<noticeCutoffMs; }
      if(expire) { props.deleteProperty(k); removed++; }
    }
    return {removed};
  }
  /**
   * Priority hierarchy:
   * 1=Security/Auth, 2=Financial, 3=Appointments, 4=Commercial, 5=Analytics(AI), 6=Temporary/Ads
   */
  function ensurePropertyCapacity(priority) {
    const inv = propertiesInventory();
    if (inv.pressure === 'ok' || inv.pressure === 'attention') return { allowed: true, inventory: inv };
    cleanupExpiredProperties(false);
    const afterClean = propertiesInventory();
    if (afterClean.pressure !== 'critical') return { allowed: true, inventory: afterClean };
    // Under critical pressure (>= critical%), shed non-essential writes (priorities 5 & 6) to protect 1..4.
    if (priority >= 5) {
      console.warn(JSON.stringify({ event: 'properties_pressure_shed', priority, utilization_pct: afterClean.utilization_pct }));
      return { allowed: false, inventory: afterClean };
    }
    // For high-priority operations (1..4), if emergency (>95%), evict ephemeral AD_SEEN_* windows.
    if (afterClean.utilization_pct >= 95) {
      cleanupExpiredProperties(true);
    }
    return { allowed: true, inventory: propertiesInventory() };
  }
  function audit(event, target) {
    console.info(JSON.stringify({event, target: String(target||'').slice(0,80), at: new Date().toISOString()}));
  }
  return {digest,lockTelemetry,limit,loginFlooded,loginIdentityBlocked,noteLoginFailure,audit,acquireConversationLease,releaseConversationLease,propertiesInventory,cleanupExpiredProperties,ensurePropertyCapacity};
})();
