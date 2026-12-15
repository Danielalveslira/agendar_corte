/** Vínculo explícito entre contas profissionais. Convites de uso único, dirigidos a um e-mail. */
const Establishments = (function () {
  function locked(fn) {
    const lock=LockService.getScriptLock();if(!lock.tryLock(5000)) Utils.throwError('Sistema ocupado.','BUSY');
    try {const result=DB.withReadMemo(fn);SpreadsheetApp.flush();return result;} finally {lock.releaseLock();}
  }
  function view(user) {
    const members=Users.colleagues(user,true);
    const ctx=CommercialPolicy.context([user,...members]);
    const owner=members.find(p=>p.establishment_owner==='true');
    return {visible:Users.isPublicProfessional(user,ctx),group:!!user.establishment_id,canInvite:!user.establishment_id||!!owner&&owner.user_id===user.user_id,canJoin:!user.establishment_id,members:members.map(p=>({name:p.name,slug:p.slug,owner:p.establishment_owner==='true',photo_url:p.photo_url||'',visible:Users.isPublicProfessional(p,ctx)})),legacyGroup:!!user.establishment_id&&!owner};
  }
  function get(token) {return DB.withReadMemo(()=>view(Auth.requireProfessional(token)));}
  function invite(token,email) {
    email=Validation.validateEmail(email);const initial=Auth.requireProfessional(token);
    Security.limit('invite',initial.user_id,8,3600,500);
    return locked(()=>{
      const user=Auth.requireProfessional(token);
      const rows=typeof DB.readColumns==='function'?DB.readColumns('USERS',['user_id','email','status','role','establishment_id']):DB.readAll('USERS');
      const target=rows.find(p=>p.role==='professional'&&p.status==='active'&&String(p.email).toLowerCase()===email);
      if(!target||target.user_id===user.user_id||target.establishment_id) Utils.throwError('Use o e-mail de um profissional cadastrado e ainda sem vínculo.','INVALID_INPUT');
      if(user.establishment_id&&user.establishment_owner!=='true') Utils.throwError('Somente o proprietário pode convidar.','FORBIDDEN');
      const group=user.establishment_id||Utils.generateId('est');
      const code=Utilities.getUuid().replace(/-/g,'')+Utilities.getUuid().replace(/-/g,'');
      const patch={establishment_id:group,establishment_owner:'true',invite_hash:Security.digest(code),invite_target:target.user_id,invite_expires:String(Date.now()+86400000)};
      DB.updateRowByKey('USERS','user_id',user.user_id,patch);AppCache.invalidateUserProfile(user.user_id,user.slug,user.slug);
      return {code,expiresHours:24};
    });
  }
  function join(token,code) {
    const initial=Auth.requireProfessional(token);
    Security.limit('join',initial.user_id,8,3600,500);
    if(typeof code!=='string'||!/^[a-f0-9]{64}$/i.test(code.trim())) Utils.throwError('Convite inválido ou expirado.','INVALID_INVITE');
    const hash=Security.digest(code.trim());
    return locked(()=>{
      const user=Auth.requireProfessional(token);
      if(user.establishment_id) Utils.throwError('Sua conta já possui vínculo.','FORBIDDEN');
      const inviter=DB.readAll('USERS').find(p=>p.role==='professional'&&p.status==='active'&&p.establishment_owner==='true'&&p.establishment_id&&p.invite_target===user.user_id&&Number(p.invite_expires)>Date.now()&&Utils.constantTimeEquals(p.invite_hash,hash));
      if(!inviter) Utils.throwError('Convite inválido ou expirado.','INVALID_INVITE');
      const updated=DB.updateRowByKey('USERS','user_id',user.user_id,{establishment_id:inviter.establishment_id,establishment_owner:'false'});
      DB.updateRowByKey('USERS','user_id',inviter.user_id,{invite_hash:'',invite_target:'',invite_expires:''});
      AppCache.invalidateUserProfile(user.user_id,user.slug,user.slug);AppCache.invalidateUserProfile(inviter.user_id,inviter.slug,inviter.slug);
      return view(updated);
    });
  }
  function setVisibility(token, visible) {
    if(typeof visible!=='boolean') Utils.throwError('Visibilidade inválida.','INVALID_INPUT');
    return locked(()=>{
      const user=Auth.requireProfessional(token);
      const updated=DB.updateRowByKey('USERS','user_id',user.user_id,{booking_visible:String(visible)});
      if(!updated) Utils.throwError('Conta não encontrada.','NOT_FOUND');
      AppCache.invalidateUserProfile(user.user_id,user.slug,user.slug);
      AppCache.invalidateUserSchedule(user.user_id);
      return view(updated);
    });
  }
  return {get,invite,join,setVisibility};
})();
