/**
 * Users.gs — Gestão de contas (clientes e profissionais), upload de foto no Drive e Modo TV.
 */

const Users = (function () {
  function findById(userId, fresh) {
    if (!userId) return null;
    const cached = fresh ? null : AppCache.get(AppCache.keys.userById(userId));
    if (cached) return cached;

    const user=DB.readByKey('USERS','user_id',userId);
    if(user)AppCache.put(AppCache.keys.userById(userId),user,900);
    else if(fresh)AppCache.remove(AppCache.keys.userById(userId));
    return user;
  }

  // Existing public profiles remain public unless explicitly hidden. Membership
  // is independent of visibility: hidden members can still manage their own agenda.
  function isPublicProfessional(user,context) {
    return CommercialPolicy.eligible(user,context);
  }
  function resolvePublicProfessional(slug) {
    const normalized=String(slug||'').trim().toLowerCase();
    const rows=DB.readAll('USERS');
    const context=CommercialPolicy.context(rows);
    return rows.find(u=>isPublicProfessional(u,context)&&(!normalized||String(u.slug).toLowerCase()===normalized))||null;
  }
  // The public directory is independent of internal membership. Read eligibility
  // from the current sheet (request memo is safe for read-only operations).
  function publicProfessionals(originSlug) {
    const origin=String(originSlug||'').trim().toLowerCase();
    if(origin) {
      const anchor=resolvePublicProfessional(origin);
      if(!anchor) Utils.throwError('Link profissional indisponível.','NOT_FOUND');
      return colleagues(anchor);
    }
    const rows=DB.readAll('USERS'),context=CommercialPolicy.context(rows);
    return rows.filter(user=>isPublicProfessional(user,context));
  }
  function colleagues(pro, includePrivate) {
    const rows=DB.readAll('USERS');
    const context=includePrivate?null:CommercialPolicy.context(rows);
    const eligible=u=>includePrivate ? u.role==='professional'&&u.status==='active'&&!!u.slug : isPublicProfessional(u,context);
    const current=rows.find(u=>u.user_id===pro.user_id&&eligible(u));
    if(!current) Utils.throwError('Profissional indisponível.','NOT_FOUND');
    const group=String(current.establishment_id||'').trim();
    return rows.filter(u=>eligible(u)&&(u.user_id===current.user_id||(group&&String(u.establishment_id||'').trim()===group)))
      .sort((a,b)=>a.name.localeCompare(b.name,'pt-BR'));
  }

  function commercialContact(pro,members,ownerRequested) {
    const owner=ownerRequested?members.find(p=>p.establishment_owner==='true'&&(p.user_id===pro.user_id||(pro.establishment_id&&p.establishment_id===pro.establishment_id))):null;
    const target=owner||pro;
    // The phone field is the explicitly public professional profile contact, not a client phone.
    const digits=String(target.phone||'').replace(/\D/g,'');
    if(!/^\d{10,15}$/.test(digits)) return null;
    const whatsapp=/^\d{10,11}$/.test(digits)?'55'+digits:digits;
    return {name:target.name,phone:digits,whatsapp,ownerUnknown:!!ownerRequested&&!owner};
  }

  function findByEmail(email) {
    if (!email) return null;
    const cleanEmail = String(email).trim().toLowerCase();
    if (typeof DB.readColumns === 'function' && typeof DB.readByKey === 'function') {
      const indexRows = DB.readColumns('USERS', ['user_id', 'email']);
      const matched = indexRows.find(function (r) { return String(r.email || '').toLowerCase() === cleanEmail; });
      return matched ? DB.readByKey('USERS', 'user_id', matched.user_id) : null;
    }
    const rows = DB.readAll('USERS');
    for (let i = 0; i < rows.length; i++) {
      if (String(rows[i].email).toLowerCase() === cleanEmail) {
        return rows[i];
      }
    }
    return null;
  }

  function generateUniqueSlug_(baseName, allUsers) {
    const base = Utils.slugify(baseName);
    const existingSlugs = {};
    for (let i = 0; i < allUsers.length; i++) {
      if (allUsers[i].slug) {
        existingSlugs[String(allUsers[i].slug).toLowerCase()] = true;
      }
    }
    if (!existingSlugs[base]) return base;

    let counter = 2;
    while (existingSlugs[base + '-' + counter]) {
      counter++;
    }
    return base + '-' + counter;
  }

  function verifyTvAccess(slug, tvKey) {
    const key=String(tvKey||'');
    if(!/^[a-f0-9]{128}$/.test(key)) Utils.throwError('Chave do Modo TV inválida.','FORBIDDEN');
    const normalized=String(slug||'').trim().toLowerCase();
    const user=DB.readByKey('USERS','slug',normalized);
    if (!user || user.status!=='active') {
      Utils.throwError('Profissional não encontrado.', 'NOT_FOUND');
    }
    if(!user.tv_key_hash || !Utils.constantTimeEquals(Security.digest(key),user.tv_key_hash)) {
      Utils.throwError('Chave do Modo TV inválida.', 'FORBIDDEN');
    }
    return user;
  }
  /**
   * Autorização leve da TV para o laço de sincronização: devolve só { user_id }. O registro (user_id + hash da chave) fica 60 s no cache
   * por slug, então uma consulta normal não lê a planilha. Rotação, revogação e qualquer alteração de perfil/status removem esse registro
   * (AppCache.invalidateUserProfile); uma alteração fora desses caminhos vale em até 60 s. A chave nunca é armazenada, só o hash.
   */
  function tvGrant(slug, tvKey) {
    const key=String(tvKey||'');
    if(!/^[a-f0-9]{128}$/.test(key)) Utils.throwError('Chave do Modo TV inválida.','FORBIDDEN');
    const normalized=String(slug||'').trim().toLowerCase(), cacheKey=AppCache.keys.tvAuth(normalized);
    let grant=AppCache.get(cacheKey);
    // Cache negativo curto (30 s): slug inexistente/inativo não custa uma leitura de planilha por tentativa. Rotação/revogação/qualquer
    // alteração de perfil ou status apaga a entrada (invalidateUserProfile), então o primeiro acesso após gerar a chave nunca fica bloqueado.
    if(grant&&grant.none) Utils.throwError('Profissional não encontrado.','NOT_FOUND');
    if(!grant||!grant.user_id) {
      const user=DB.readByKey('USERS','slug',normalized);
      if(!user||user.status!=='active') { AppCache.put(cacheKey,{none:true},30); Utils.throwError('Profissional não encontrado.','NOT_FOUND'); }
      grant={user_id:user.user_id,hash:String(user.tv_key_hash||'')};
      AppCache.put(cacheKey,grant,60); // inclui "sem chave" (hash vazio): a rotação apaga a entrada
    }
    if(!grant.hash||!Utils.constantTimeEquals(Security.digest(key),grant.hash)) Utils.throwError('Chave do Modo TV inválida.','FORBIDDEN');
    return {user_id:grant.user_id};
  }
  /** Identificador NÃO secreto da chave atual (início do hash): permite ao painel saber se o link guardado neste aparelho ainda é o vigente. */
  function tvKeyId(hash) { return hash ? String(hash).slice(0, 10) : ''; }
  function rotateTvAccess(token, revoke) {
    const initial=Auth.requireProfessional(token);
    Security.limit('tv_rotate',initial.user_id,5,3600,100);
    const lock=LockService.getScriptLock();
    if(!lock.tryLock(10000))Utils.throwError('Sistema ocupado.','BUSY');
    try {
      const user=Auth.requireProfessional(token);
      /* A chave só é mostrada uma vez, dentro do link. Sem endereço público confiável (PWA sem APP_PUBLIC_BASE_URL) não há link: recusa ANTES de trocar a chave, para não perder a atual. */
      if(!revoke&&!Utils.buildTvUrl(user.slug))Utils.throwError('O endereço público do aplicativo ainda não foi configurado. Peça ao administrador para definir APP_PUBLIC_BASE_URL e tente novamente.','PUBLIC_URL_NOT_CONFIGURED');
      const key=revoke?'':Array.from({length:4},()=>Utilities.getUuid().replace(/-/g,'')).join('');
      if(!DB.updateRowByKey('USERS','user_id',user.user_id,{tv_key_hash:key?Security.digest(key):'',tv_key_issued_at:key?Utils.nowIso():''}))
        Utils.throwError('Conta não encontrada.','NOT_FOUND');
      SpreadsheetApp.flush();
      AppCache.invalidateUserProfile(user.user_id,user.slug,user.slug);
      return {revoked:!!revoke,url:key?Utils.buildTvUrl(user.slug)+'#tv='+key:'',key_id:key?tvKeyId(Security.digest(key)):''};
    }finally{lock.releaseLock();}
  }

  function createUser(data) {
    const now = Utils.nowIso();
    if (data.role !== 'client' && data.role !== 'professional') {
      Utils.throwError('Tipo de conta inválido.', 'FORBIDDEN_ROLE');
    }
    const role = data.role;
    const allUsers = role === 'professional'
      ? (typeof DB.readColumns === 'function' ? DB.readColumns('USERS', ['slug']) : DB.readAll('USERS'))
      : [];
    const slug = role === 'professional' ? generateUniqueSlug_(data.name, allUsers) : '';
    const profileVersion = (typeof Utilities !== 'undefined' && typeof Utilities.getUuid === 'function')
      ? Utilities.getUuid()
      : '1';

    const newUser = {
      user_id: Utils.generateId('usr'),
      name: data.name,
      email: data.email,
      phone: data.phone,
      password_hash: data.password_hash,
      photo_url: role === 'professional' ? (data.photo_url || '') : '',
      address: role === 'professional' ? (data.address || '') : '',
      slug: slug,
      status: 'active',
      created_at: now,
      updated_at: now,
      specialty: role === 'professional' ? (data.specialty || '') : '',
      maps_url: role === 'professional' ? (data.maps_url || '') : '',
      role: role,
      booking_visible: role === 'professional' ? 'true' : '',
      city: data.city || '',
      state: data.state || '',
      profile_version: profileVersion,
      platform_role: '',
      approval_status: role === 'professional' ? 'pending' : '',
      commercial_cohort: role === 'professional' ? 'new' : '',
      commercial_hold: 'false',
      birth_date: data.birth_date || '',
      ibge_city_code: data.ibge_city_code || '',
      // '' = account created before verification existed (never blocked); 'pending' until the e-mail code is confirmed.
      email_verified: data.email_verified === 'pending' ? 'pending' : (data.email_verified === 'verified' ? 'verified' : '')
    };

    DB.appendRows('USERS', [newUser]);
    AppCache.put(AppCache.keys.userById(newUser.user_id), newUser, 900);
    return newUser;
  }

  function toCatalogView(user,reputation) {
    return {slug:user.slug,name:user.name,photo_url:user.photo_url||'',specialty:user.specialty||'',profile_version:String(user.profile_version||'0'),
      reputation:reputation||Reputation.summary(user.user_id)};
  }
  function toPublicView(user,reputation) {
    if (!user) return null;
    return {
      name: user.name,
      phone: user.phone || '',
      photo_url: user.photo_url || '',
      address: ProfileService.address(user),
      maps_url: ProfileService.maps(user),
      profile_version:String(user.profile_version||'0'),
      slug: user.slug,
      bio: user.bio || '',
      specialty: user.specialty || '',
      reputation:reputation||Reputation.summary(user.user_id)
    };
  }

  function toClientView(user) {
    if (!user) return null;
    return {
      user_id: user.user_id,
      name: user.name,
      email: user.email,
      phone: user.phone || '',
      birth_date: user.birth_date || '',
      age: typeof Utils.calculateAge === 'function' ? Utils.calculateAge(user.birth_date) : null,
      city: user.city || '',
      state: user.state || '',
      ibge_city_code: user.ibge_city_code || '',
      profile_version: String(user.profile_version || '0'),
      role: 'client'
    };
  }

  function toOwnerView(user) {
    if (!user) return null;
    return Object.assign({
      user_id: user.user_id,
      name: user.name,
      email: user.email,
      phone: user.phone || '',
      photo_url: user.photo_url || '',
      address: user.address || '',
      maps_url: user.maps_url || '',
      slug: user.slug,
      bio: user.bio || '',
      specialty: user.specialty || '',
      role: 'professional',
      public_url: Utils.buildPublicUrl(user.slug),
      tv_enabled: !!user.tv_key_hash,
      tv_key_id: tvKeyId(user.tv_key_hash)
    },ProfileService.ownerFields(user));
  }

  return {
    colleagues: colleagues,
    publicProfessionals: publicProfessionals,
    toCatalogView: toCatalogView,
    isPublicProfessional: isPublicProfessional,
    resolvePublicProfessional: resolvePublicProfessional,
    commercialContact: commercialContact,
    findById: findById,
    findByEmail: findByEmail,
    verifyTvAccess: verifyTvAccess,
    tvGrant: tvGrant,
    rotateTvAccess: rotateTvAccess,
    createUser: createUser,
    toPublicView: toPublicView,
    toClientView: toClientView,
    toOwnerView: toOwnerView
  };
})();
