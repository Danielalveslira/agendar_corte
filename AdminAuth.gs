/** Single-owner administrative binding and time-based second factor. */
const AdminAuth = (() => {
  const ID_KEY='SUPERADMIN_USER_ID', SECRET_KEY='SUPERADMIN_TOTP_SECRET';
  const SESSION_KEY='SUPERADMIN_SESSION', PENDING_KEY='SUPERADMIN_PENDING';
  const ALPHABET='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const IDLE_MS=15*60*1000, ABSOLUTE_MS=4*60*60*1000, STEPUP_MS=5*60*1000;
  const props=()=>PropertiesService.getScriptProperties();
  const fail=(message,code)=>Utils.throwError(message,code||'FORBIDDEN');
  // Throttle that counts FAILURES only (a legitimate login never consumes the budget). Stored as "count:windowStart" and
  // always read/written inside the admin lock. 5 failures in 10 minutes block further attempts until the window ends.
  const FAIL_MAX=5, FAIL_WINDOW_MS=10*60*1000, FAIL_KEYS={otp:'SUPERADMIN_FAILS_OTP',reauth:'SUPERADMIN_FAILS_REAUTH'};
  function failState(kind){
    const parts=String(props().getProperty(FAIL_KEYS[kind])||'0:0').split(':'),count=Number(parts[0])||0,since=Number(parts[1])||0;
    return Date.now()-since>FAIL_WINDOW_MS?{count:0,since:Date.now()}:{count,since};
  }
  function assertNotThrottled(kind){if(failState(kind).count>=FAIL_MAX)Utils.throwError('Muitas tentativas incorretas. Aguarde alguns minutos.','RATE_LIMIT');}
  function noteFailure(kind){const s=failState(kind);props().setProperty(FAIL_KEYS[kind],(s.count+1)+':'+s.since);}
  function clearFailures(kind){props().deleteProperty(FAIL_KEYS[kind]);}

  function base32(bytes) {
    let bits=0,value=0,out='';
    for(const byte of bytes){value=(value<<8)|(byte&255);bits+=8;while(bits>=5){out+=ALPHABET[(value>>>(bits-5))&31];bits-=5;}}
    if(bits)out+=ALPHABET[(value<<(5-bits))&31];
    return out;
  }
  function decode(secret) {
    let bits=0,value=0,out=[];
    for(const char of secret){const n=ALPHABET.indexOf(char);if(n<0)fail('Segundo fator não configurado.');value=(value<<5)|n;bits+=5;if(bits>=8){out.push((value>>>(bits-8))&255);bits-=8;}}
    return out.map(n=>n>127?n-256:n);
  }
  function totp(secret,step) {
    const message=Array(8).fill(0);
    let n=step;
    for(let i=7;i>=0;i--){message[i]=n&255;n=Math.floor(n/256);}
    const hash=Utilities.computeHmacSignature(Utilities.MacAlgorithm.HMAC_SHA_1,message.map(v=>v>127?v-256:v),decode(secret));
    const offset=hash[hash.length-1]&15;
    const number=((hash[offset]&127)<<24)|((hash[offset+1]&255)<<16)|((hash[offset+2]&255)<<8)|(hash[offset+3]&255);
    return String(number%1000000).padStart(6,'0');
  }
  function newSecret() {
    const seed=Utilities.getUuid()+Utilities.getUuid()+Date.now();
    return base32(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256,seed,Utilities.Charset.UTF_8));
  }
  function locked(handler) {
    const lock=LockService.getScriptLock();
    if(!lock.tryLock(10000))fail('Sistema ocupado.','BUSY');
    try{return handler();}finally{lock.releaseLock();}
  }
  function bound(token) {
    const user=Auth.requireAuth(token), id=props().getProperty(ID_KEY);
    if(!id||!props().getProperty(SECRET_KEY))fail('Superadmin ainda não configurado pelo proprietário.','ADMIN_NOT_CONFIGURED');
    if(user.user_id!==id||user.platform_role!=='superadmin')fail('Acesso administrativo negado.','ADMIN_ACCESS_REVOKED');
    return user;
  }
  function recoveryHash(code,secret){return Security.digest('admin-recovery:'+secret+':'+code);}
  function consumeCode(code,properties) {
    const secret=properties.getProperty(SECRET_KEY);
    if(!secret)fail('Segundo fator não configurado.');
    const text=String(code||'').trim().toUpperCase();
    if(/^\d{6}$/.test(text)) {
      const step=Math.floor(Date.now()/30000),last=Number(properties.getProperty('SUPERADMIN_TOTP_LAST_STEP')||-1);
      for(let candidate=step-1;candidate<=step+1;candidate++){
        if(candidate>last&&Utils.constantTimeEquals(text,totp(secret,candidate))){
          properties.setProperty('SUPERADMIN_TOTP_LAST_STEP',String(candidate));return 'totp';
        }
      }
    } else if(/^[A-F0-9]{20}$/.test(text)) {
      const hashes=JSON.parse(properties.getProperty('SUPERADMIN_RECOVERY_HASHES')||'[]');
      const target=recoveryHash(text,secret),index=hashes.findIndex(hash=>Utils.constantTimeEquals(hash,target));
      if(index>=0){hashes.splice(index,1);properties.setProperty('SUPERADMIN_RECOVERY_HASHES',JSON.stringify(hashes));return 'recovery';}
    }
    fail('Código inválido ou já utilizado.','INVALID_SECOND_FACTOR');
  }
  function setup(email,userId) {
    DB.ensureInitialized();
    return locked(()=>{
      const properties=props();
      if(properties.getProperty(ID_KEY))fail('Superadmin já configurado.');
      const normalized=Validation.validateEmail(email),user=Users.findById(userId,true);
      if(!user||user.email!==normalized||user.status!=='active')fail('Conta ou identificador não confere.','INVALID_INPUT');
      if(DB.readAll('USERS').some(row=>row.platform_role==='superadmin'))fail('Já existe uma conta administrativa.');
      const secret=newSecret();
      properties.setProperty(PENDING_KEY,JSON.stringify({id:user.user_id,email:normalized,secret,until:Date.now()+600000,mode:'setup'}));
      return {user_id:user.user_id,email:normalized,secret,issuer:'Agenda de Cortes'};
    });
  }
  function startRecovery(email,userId) {
    DB.ensureInitialized();
    return locked(()=>{
      const properties=props(),user=Users.findById(userId,true),normalized=Validation.validateEmail(email);
      if(!user||user.user_id!==properties.getProperty(ID_KEY)||user.email!==normalized||user.platform_role!=='superadmin')fail('Conta administrativa não confere.');
      const secret=newSecret();
      properties.setProperty(PENDING_KEY,JSON.stringify({id:user.user_id,email:normalized,secret,until:Date.now()+600000,mode:'recovery'}));
      properties.deleteProperty(SESSION_KEY);
      return {user_id:user.user_id,email:normalized,secret,issuer:'Agenda de Cortes'};
    });
  }
  function confirmSetup(code) {
    DB.ensureInitialized();
    return locked(()=>{
      const properties=props(),pending=JSON.parse(properties.getProperty(PENDING_KEY)||'null');
      if(!pending||pending.until<Date.now())fail('Configuração expirada.');
      const step=Math.floor(Date.now()/30000);
      const matchedStep=[step-1,step,step+1].find(n=>Utils.constantTimeEquals(String(code||'').trim(),totp(pending.secret,n)));
      if(matchedStep===undefined)fail('Código inválido.','INVALID_SECOND_FACTOR');
      const user=Users.findById(pending.id,true);
      if(!user||user.email!==pending.email||user.status!=='active')fail('Conta não confere.');
      if(pending.mode==='setup'){
        if(properties.getProperty(ID_KEY))fail('Superadmin já configurado.');
        const updated=DB.updateRowByKey('USERS','user_id',user.user_id,{platform_role:'superadmin',session_version:Utilities.getUuid()});
        if(!updated)fail('Conta não encontrada.');
        SpreadsheetApp.flush();
        properties.setProperty(ID_KEY,user.user_id);
        AppCache.invalidateUserProfile(user.user_id,user.slug,user.slug);
      }else if(properties.getProperty(ID_KEY)!==user.user_id||user.platform_role!=='superadmin')fail('Vínculo administrativo inválido.');
      const codes=Array.from({length:10},()=>Utilities.getUuid().replace(/-/g,'').slice(0,20).toUpperCase());
      properties.setProperty(SECRET_KEY,pending.secret);
      properties.setProperty('SUPERADMIN_RECOVERY_HASHES',JSON.stringify(codes.map(code=>recoveryHash(code,pending.secret))));
      properties.setProperty('SUPERADMIN_TOTP_LAST_STEP',String(matchedStep));
      properties.deleteProperty(SESSION_KEY);properties.deleteProperty(PENDING_KEY);
      properties.deleteProperty('SUPERADMIN_RECOVERY_CODES_ONCE');
      AdminAudit.record('bootstrap_'+pending.mode,user.user_id,user.user_id,'','','', 'success');
      return {user_id:user.user_id,recovery_codes:codes};
    });
  }
  function login(token,code) {
    const user=bound(token);
    Security.limit('admin_otp_flood',user.user_id,60,600,300); // flood guard only; the budget that locks is failure-based
    return locked(()=>{
      const properties=props();
      assertNotThrottled('otp');
      let kind;
      try{kind=consumeCode(code,properties);}
      catch(error){
        if(error&&error.code==='INVALID_SECOND_FACTOR'){noteFailure('otp');audit('admin_login_failed',user,'error');}
        throw error;
      }
      clearFailures('otp');
      audit(kind==='recovery'?'admin_login_recovery':'admin_login',user,'success');
      const raw=Utilities.getUuid().replace(/-/g,'')+Utilities.getUuid().replace(/-/g,'');
      const now=Date.now();
      properties.setProperty(SESSION_KEY,JSON.stringify({hash:Security.digest(raw),token_hash:Security.digest(token),user_id:user.user_id,issued:now,last:now,stepup_until:0}));
      return {admin_token:raw,idle_minutes:15,absolute_hours:4};
    });
  }
  /** Sliding-session refresh. Re-reads the session under the lock so a parallel read can never overwrite a fresher step-up/logout with a stale copy. Best effort: skipped if the lock is busy. */
  function touch(hash,now) {
    const lock=LockService.getScriptLock();
    if(!lock.tryLock(2000))return;
    try{
      const current=JSON.parse(props().getProperty(SESSION_KEY)||'null');
      if(current&&current.hash===hash){current.last=now;props().setProperty(SESSION_KEY,JSON.stringify(current));}
    }finally{lock.releaseLock();}
  }
  function audit(action,user,result){AdminAudit.record(action,user.user_id,user.user_id,'','','',result);}
  function requireAdmin(token,adminToken,sensitive) {
    const user=bound(token),properties=props(),session=JSON.parse(properties.getProperty(SESSION_KEY)||'null');
    const now=Date.now();
    if(!session||session.user_id!==user.user_id||!Utils.constantTimeEquals(session.hash,Security.digest(String(adminToken||'')))||
      !Utils.constantTimeEquals(session.token_hash,Security.digest(token))||now-session.last>IDLE_MS||now-session.issued>ABSOLUTE_MS){
      fail('Sessão administrativa expirada. Entre novamente.','ADMIN_SESSION_EXPIRED');
    }
    if(sensitive&&now>session.stepup_until)fail('Confirme sua senha para continuar.','ADMIN_REAUTH_REQUIRED');
    if(now-session.last>30000)touch(session.hash,now);
    return user;
  }
  function reauth(token,adminToken,password) {
    const user=requireAdmin(token,adminToken,false);
    Security.limit('admin_reauth_flood',user.user_id,60,600,300);
    return locked(()=>{
      assertNotThrottled('reauth');
      if(!Auth.verifyPassword(String(password||''),user.password_hash)){noteFailure('reauth');audit('admin_reauth_failed',user,'error');fail('Senha incorreta.','INVALID_CREDENTIALS');}
      clearFailures('reauth');
      const properties=props(),session=JSON.parse(properties.getProperty(SESSION_KEY)||'null');
      if(!session||!Utils.constantTimeEquals(session.hash,Security.digest(String(adminToken||'')))||session.user_id!==user.user_id)fail('Sessão administrativa expirada.','ADMIN_SESSION_EXPIRED');
      session.stepup_until=Date.now()+STEPUP_MS;session.last=Date.now();
      properties.setProperty(SESSION_KEY,JSON.stringify(session));
      audit('admin_reauth',user,'success');
      return {valid_minutes:5};
    });
  }
  function logout(adminToken) {
    return locked(()=>{
      const properties=props(),session=JSON.parse(properties.getProperty(SESSION_KEY)||'null');
      if(session&&Utils.constantTimeEquals(session.hash,Security.digest(String(adminToken||'')))){properties.deleteProperty(SESSION_KEY);AdminAudit.record('admin_logout',session.user_id,session.user_id,'','','','success');}
      return {logged_out:true};
    });
  }
  /** Há segundo fator (TOTP) configurado e vinculado a ESTA conta? Só o estado: o segredo nunca sai daqui. */
  function twoFactorEnabled(userId){return !!props().getProperty(SECRET_KEY)&&props().getProperty(ID_KEY)===userId;}
  return {setup,startRecovery,confirmSetup,login,requireAdmin,reauth,logout,totp,twoFactorEnabled};
})();
