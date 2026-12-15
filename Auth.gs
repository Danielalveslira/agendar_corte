/**
 * Auth.gs — PBKDF2, migração de hashes legados, sessões HMAC revogáveis e autorização.
 */

const Auth = (function () {
  const TOKEN_TTL_MS = 14 * 24 * 60 * 60 * 1000; // 14 dias
  const HASH_ITERATIONS = 1500;
  // Legacy SHA-256 hashes are accepted only until this date (override: script property LEGACY_HASH_CUTOFF, ISO date).
  // After it, such accounts must use "Esqueci minha senha"; recovery always writes PBKDF2 (600k rounds).
  const LEGACY_HASH_CUTOFF_DEFAULT = '2027-03-31';
  const CODE_WINDOW_MS = 5 * 60 * 1000, CODE_WINDOWS = 3; // codes live 10–15 minutes
  const DEVICE_TTL_MS = 180 * 24 * 60 * 60 * 1000;
  function legacyCutoffMs_() {
    let raw = LEGACY_HASH_CUTOFF_DEFAULT;
    try { raw = PropertiesService.getScriptProperties().getProperty('LEGACY_HASH_CUTOFF') || raw; } catch (_) {}
    const ms = Date.parse(String(raw) + 'T23:59:59-03:00');
    return Number.isFinite(ms) ? ms : Date.parse(LEGACY_HASH_CUTOFF_DEFAULT + 'T23:59:59-03:00');
  }
  function isPbkdf2_(hash) { return String(hash || '').indexOf('pbkdf2-sha256$') === 0; }
  function legacyHashStatus() {
    const users = DB.readColumns('USERS', ['user_id', 'password_hash']);
    const remaining = users.filter(u => u.password_hash && !isPbkdf2_(u.password_hash)).length;
    const cutoff = legacyCutoffMs_();
    return { cutoff_at: new Date(cutoff).toISOString(), accepted_now: Date.now() <= cutoff, remaining_legacy_hashes: remaining, total_accounts: users.length };
  }

  function getAuthSecret_() {
    const props = PropertiesService.getScriptProperties();
    const secret = props.getProperty('AUTH_HMAC_SECRET');
    if (!secret) throw new Error('AUTH_NOT_INITIALIZED');
    return secret;
  }

  function legacyHash_(password, providedSalt) {
    const salt = providedSalt || Utilities.getUuid().replace(/-/g, '').slice(0, 16);
    let digest = Utilities.computeDigest(
      Utilities.DigestAlgorithm.SHA_256,
      salt + ':' + password,
      Utilities.Charset.UTF_8
    );
    for (let i = 0; i < HASH_ITERATIONS; i++) {
      const hexPrev = Utils.bytesToHex(digest);
      digest = Utilities.computeDigest(
        Utilities.DigestAlgorithm.SHA_256,
        hexPrev + ':' + salt,
        Utilities.Charset.UTF_8
      );
    }
    return salt + '$' + Utils.bytesToHex(digest);
  }

  // Well-formed but unmatched hash used only to equalize timing for unknown accounts.
  const UNKNOWN_ACCOUNT_HASH = 'pbkdf2-sha256$600000$00000000000000000000000000000000$' + '0'.repeat(64);
  function verifyPassword(password, storedHash) {
    if (!storedHash || storedHash.indexOf('$') === -1) return false;
    if (isPbkdf2_(storedHash)) return Password.verify(password, storedHash);
    if (Date.now() > legacyCutoffMs_()) return false; // legacy algorithm retired: forced recovery
    const parts = storedHash.split('$');
    const salt = parts[0];
    const computed = legacyHash_(password, salt);
    return Utils.constantTimeEquals(computed, storedHash);
  }

  function base64UrlEncode_(str) {
    return Utilities.base64EncodeWebSafe(str, Utilities.Charset.UTF_8).replace(/=+$/, '');
  }

  function base64UrlDecode_(b64) {
    let padded = String(b64 || '');
    while (padded.length % 4 !== 0) padded += '=';
    const bytes = Utilities.base64DecodeWebSafe(padded);
    return Utilities.newBlob(bytes).getDataAsString('UTF-8');
  }

  function signPayload_(payloadB64) {
    const sigBytes = Utilities.computeHmacSha256Signature(
      payloadB64,
      getAuthSecret_(),
      Utilities.Charset.UTF_8
    );
    return Utilities.base64EncodeWebSafe(sigBytes).replace(/=+$/, '');
  }

  function issueToken_(userId, version) {
    const payload = {
      sub: userId,
      version: String(version || "0"),
      jti: Utils.generateId('tok'),
      exp: Date.now() + TOKEN_TTL_MS
    };
    const payloadB64 = base64UrlEncode_(JSON.stringify(payload));
    const sigB64 = signPayload_(payloadB64);
    return payloadB64 + '.' + sigB64;
  }

  function verifyToken_(token) {
    if (!token || typeof token !== 'string' || token.length > 1024 || token.indexOf('.') === -1) {
      Utils.throwError('Sessão inválida. Faça login novamente.', 'UNAUTHORIZED');
    }
    const parts = token.split('.');
    if (parts.length !== 2) {
      Utils.throwError('Sessão inválida. Faça login novamente.', 'UNAUTHORIZED');
    }

    const expectedSig = signPayload_(parts[0]);
    if (!Utils.constantTimeEquals(parts[1], expectedSig)) {
      Utils.throwError('Sessão expirada ou inválida.', 'UNAUTHORIZED');
    }

    let payload = null;
    try {
      payload = JSON.parse(base64UrlDecode_(parts[0]));
    } catch (_) {
      Utils.throwError('Sessão corrompida. Faça login novamente.', 'UNAUTHORIZED');
    }

    if (!payload || !payload.sub || !payload.exp || Date.now() > payload.exp) {
      Utils.throwError('Sua sessão expirou. Entre novamente.', 'UNAUTHORIZED');
    }

    if (!payload.jti || payload.version === undefined || PropertiesService.getScriptProperties().getProperty('rev_' + payload.jti)) {
      Utils.throwError('Sessão encerrada. Faça login novamente.', 'UNAUTHORIZED');
    }

    return payload;
  }

  function requireAuth(authToken) {
    const claims = verifyToken_(authToken);
    const user = Users.findById(claims.sub, true);
    if (!user || user.status !== 'active' || !['client','professional'].includes(user.role) ||
        String(user.session_version || '0') !== claims.version) {
      Utils.throwError('Conta não encontrada ou inativa.', 'UNAUTHORIZED');
    }
    return user;
  }

  function tryGetAuthUser(authToken) {
    if (!authToken) return null;
    try {
      return requireAuth(authToken);
    } catch (_) {
      return null;
    }
  }

  function requireProfessional(authToken) {
    const user = requireAuth(authToken);
    if (user.role !== 'professional') {
      Utils.throwError('Acesso restrito ao profissional.', 'FORBIDDEN');
    }
    return user;
  }

  function codeFor_(purpose, user, windowIndex) {
    // Stateless, unpredictable (HMAC with a server secret), cache-loss safe. It is bound to the account, e-mail and
    // current password hash, so it is single-use (completing the flow changes the hash/state) and a third party
    // asking for a new code can never invalidate the owner's code.
    const material = [purpose, user.user_id, String(user.email).toLowerCase(), windowIndex, String(user.password_hash || '').slice(-24), String(user.session_version || '')].join('|');
    const sig = Utilities.computeHmacSha256Signature(material, getAuthSecret_(), Utilities.Charset.UTF_8);
    let n = 0;
    for (let i = 0; i < 6; i++) n = (n * 256 + (sig[i] & 255)) % 1000000;
    return String(n).padStart(6, '0');
  }
  function currentCode_(purpose, user) { return codeFor_(purpose, user, Math.floor(Date.now() / CODE_WINDOW_MS)); }
  function codeMatches_(purpose, user, candidate) {
    const now = Math.floor(Date.now() / CODE_WINDOW_MS);
    let ok = false;
    for (let i = 0; i < CODE_WINDOWS; i++) {
      if (Utils.constantTimeEquals(codeFor_(purpose, user, now - i), String(candidate))) ok = true;
    }
    return ok;
  }
  /**
   * E-mail de conta (imediato, fora da fila): template institucional + texto simples. Se o template falhar, o código AINDA é enviado em
   * texto simples (fallback): a verificação/recuperação nunca depende da apresentação.
   */
  function trySendMail_(to, type, model, fallback) {
    let message = null;
    try {
      const rendered = EmailTemplates.render(type, model);
      message = { to: to, subject: rendered.subject, body: rendered.text, htmlBody: rendered.html };
    } catch (_) {
      console.error(JSON.stringify({ event: 'mail_template_failed', type: type }));
      message = { to: to, subject: fallback.subject, body: fallback.body };
    }
    const ok = EmailService.sendAccount(message);
    if (!ok) console.error(JSON.stringify({ event: 'mail_failed', type: type }));
    return ok;
  }
  const CODE_VALID_MINUTES = (CODE_WINDOWS - 1) * (CODE_WINDOW_MS / 60000); // pior caso garantido: 10 minutos (o código vale de 10 a 15)
  // Time spent when no mail is sent, so unknown e-mails are not distinguishable by latency.
  function mailLatencyPad_(startedAt) {
    const target = 350, spent = Date.now() - startedAt;
    if (spent < target && typeof Utilities.sleep === 'function') Utilities.sleep(target - spent);
  }
  const REGISTER_MESSAGE = 'Se os dados puderem ser usados, enviamos um código de 6 dígitos para o seu e-mail. Digite-o para concluir o cadastro.';
  function registerResponse_(email) { return { verification_required: true, email: email, message: REGISTER_MESSAGE }; }

  function register(payload) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      Utils.throwError('Dados de cadastro inválidos.', 'INVALID_INPUT');
    }
    const rawRole = payload.role === undefined || payload.role === null || payload.role === '' ? 'client' : String(payload.role).trim();
    if (rawRole !== 'client' && rawRole !== 'professional') Utils.throwError('Tipo de conta não autorizado.', 'FORBIDDEN_ROLE');
    const role = rawRole;
    const name = Validation.validatePersonName(payload.name, 'seu nome completo');
    const email = Validation.validateEmail(payload.email);
    const phone = Validation.brazilPhone(String(payload.phone === undefined || payload.phone === null ? '' : payload.phone));
    const birthDate = Validation.validateBirthDate(payload.birth_date, false);
    const location = Validation.validateLocation(payload.state, payload.city, payload.ibge_city_code, false);
    const password = Validation.validatePassword(payload.password);
    const specialty = role === 'professional'
      ? Validation.profileText(String(payload.specialty === undefined || payload.specialty === null ? '' : payload.specialty), 80, false, 2) : '';
    const rawAddress = role === 'professional' ? Validation.sanitizeText(payload.address || '', 140).replace(/\s+/g, ' ').trim() : '';
    if (role === 'professional' && /[<>{}[\]\\|`~$^=]/.test(rawAddress)) Utils.throwError('Informe um endereço profissional válido.', 'INVALID_INPUT');

    Security.limit('register', email, 3, 600, 240);
    const started = Date.now();
    // Same cost for new and existing e-mails: both derive a PBKDF2 hash before any branching.
    const passwordHash = Password.hash(password);
    const lock = LockService.getScriptLock();
    if (!lock.tryLock(10000)) Utils.throwError('Servidor ocupado. Tente novamente em alguns segundos.', 'BUSY');
    let notify = null;
    try {
      const existing = Users.findByEmail(email);
      if (!existing) {
        const user = Users.createUser({ name: name, email: email, phone: phone, password_hash: passwordHash, specialty: specialty, address: rawAddress,
          city: location.city, state: location.state, ibge_city_code: location.ibge_city_code, birth_date: birthDate, role: role, email_verified: 'pending' });
        if (role === 'professional') Schedule.createDefaultHoursForUser(user.user_id);
        SpreadsheetApp.flush();
        if (typeof AppCache.bumpPlatformVersion === 'function') AppCache.bumpPlatformVersion(['accounts', 'analytics']);
        notify = { kind: 'verify', user: user };
      } else if (existing.email_verified === 'pending') {
        // Unverified registration being retried: replace the credentials; only the mailbox owner can finish it.
        const updated = DB.updateRowByKey('USERS', 'user_id', existing.user_id, { password_hash: passwordHash, name: name, phone: phone, updated_at: Utils.nowIso() });
        SpreadsheetApp.flush();
        AppCache.invalidateUserProfile(existing.user_id, existing.slug, existing.slug);
        notify = { kind: 'verify', user: updated || Object.assign({}, existing, { password_hash: passwordHash }) };
      } else {
        notify = { kind: 'exists', user: existing };
      }
    } finally {
      lock.releaseLock();
    }
    let sent = false;
    if (notify.kind === 'verify') {
      const code = currentCode_('verify', notify.user);
      sent = trySendMail_(email, 'verify_email', { first_name: notify.user.name, code: code, valid_minutes: CODE_VALID_MINUTES },
        { subject: 'Confirme seu e-mail — Agenda de Cortes', body: 'Olá, ' + notify.user.name + '!\n\nSeu código de verificação é: ' + code + '\n\nEle vale por pelo menos ' + CODE_VALID_MINUTES + ' minutos e só pode ser usado uma vez. Se você não pediu este cadastro, ignore esta mensagem.' });
    } else {
      try { Security.limit('register_notice', email, 1, 1800); sent = trySendMail_(email, 'register_exists', {},
        { subject: 'Tentativa de cadastro com seu e-mail — Agenda de Cortes', body: 'Recebemos uma tentativa de criar uma conta com este e-mail, que já possui cadastro. Se foi você, entre ou use "Esqueci minha senha". Se não foi, ignore esta mensagem; nada foi alterado.' }); } catch (_) {}
    }
    if (!sent) mailLatencyPad_(started);
    return registerResponse_(email);
  }

  function verifyEmail(payload) {
    if (!payload || typeof payload !== 'object') Utils.throwError('Dados inválidos.', 'INVALID_INPUT');
    const email = Validation.validateEmail(payload.email);
    const code = typeof payload.code === 'string' ? payload.code.trim() : '';
    if (!/^\d{6}$/.test(code)) Utils.throwError('Código inválido ou expirado.', 'INVALID_CODE');
    Security.limit('verify', emailHashKey_(email), 10, 900, 400);
    const lock = LockService.getScriptLock();
    if (!lock.tryLock(10000)) Utils.throwError('Sistema ocupado.', 'BUSY');
    try {
      const user = Users.findByEmail(email);
      const valid = user && user.email_verified === 'pending' && user.status === 'active' && codeMatches_('verify', user, code);
      if (!valid) Utils.throwError('Código inválido ou expirado.', 'INVALID_CODE');
      const updated = DB.updateRowByKey('USERS', 'user_id', user.user_id, { email_verified: 'verified', updated_at: Utils.nowIso() });
      SpreadsheetApp.flush();
      AppCache.invalidateUserProfile(user.user_id, user.slug, user.slug);
      const fresh = Object.assign({}, user, updated || {}, { email_verified: 'verified' });
      return { authToken: issueToken_(fresh.user_id, fresh.session_version),
        user: fresh.role === 'professional' ? Users.toOwnerView(fresh) : Users.toClientView(fresh) };
    } finally { lock.releaseLock(); }
  }

  function resendVerification(emailInput) {
    const email = Validation.validateEmail(emailInput);
    const eKey = emailHashKey_(email);
    const generic = { sent: true, message: 'Se houver um cadastro aguardando confirmação, enviamos um novo código.' };
    const started = Date.now();
    try { Security.limit('verify_resend', eKey, 1, 60); Security.limit('verify_resend', eKey + ':h', 4, 3600, 300); }
    catch (err) { if (err && err.code === 'RATE_LIMIT') return generic; throw err; }
    const user = Users.findByEmail(email);
    if (user && user.email_verified === 'pending' && user.status === 'active') {
      const code = currentCode_('verify', user);
      trySendMail_(email, 'verify_resend', { first_name: user.name, code: code, valid_minutes: CODE_VALID_MINUTES },
        { subject: 'Seu código de verificação — Agenda de Cortes', body: 'Seu código de verificação é: ' + code + '\n\nEle vale por pelo menos ' + CODE_VALID_MINUTES + ' minutos e só pode ser usado uma vez.' });
    } else mailLatencyPad_(started);
    return generic;
  }

  function trustedDeviceToken_(userId) {
    const payload = userId + '.' + (Date.now() + DEVICE_TTL_MS);
    const sig = Utilities.computeHmacSha256Signature('device|' + payload, getAuthSecret_(), Utilities.Charset.UTF_8);
    return payload + '.' + Utils.bytesToHex(sig).slice(0, 32);
  }
  function deviceMatches_(token, user) {
    const parts = String(token || '').split('.');
    if (parts.length !== 3 || !user || parts[0] !== user.user_id || !(Number(parts[1]) > Date.now())) return false;
    const sig = Utilities.computeHmacSha256Signature('device|' + parts[0] + '.' + parts[1], getAuthSecret_(), Utilities.Charset.UTF_8);
    return Utils.constantTimeEquals(Utils.bytesToHex(sig).slice(0, 32), parts[2]);
  }

  function login(payload) {
    if (!payload || typeof payload !== 'object') Utils.throwError('Informe e-mail e senha.', 'INVALID_INPUT');
    const email = Validation.validateEmail(payload.email);
    const password = String(payload.password || '');
    if (!password || password.length > 100) Utils.throwError('Informe sua senha.', 'INVALID_PASSWORD');

    const user = Users.findByEmail(email);
    // The trusted-device token is signed by the server and bound to the account: only a browser that already authenticated
    // as this user holds one, so third parties cannot throttle the owner out by guessing passwords for the e-mail.
    const trusted = !!(user && payload.device && deviceMatches_(payload.device, user));
    if (Security.loginIdentityBlocked(email, trusted)) Utils.throwError('Muitas tentativas. Aguarde alguns instantes e tente novamente.', 'RATE_LIMIT');
    if (trusted) Security.limit('login_device', user.user_id, 20, 600);
    if (!user && Security.loginFlooded()) Utils.throwError('E-mail ou senha incorretos.', 'INVALID_CREDENTIALS');
    // Unknown e-mails pay the same PBKDF2 cost as known ones, so response time does not reveal which accounts exist.
    const passwordMatches = verifyPassword(password, user ? user.password_hash : UNKNOWN_ACCOUNT_HASH);
    if (!user || !passwordMatches) {
      Security.noteLoginFailure(email);
      Utils.throwError('E-mail ou senha incorretos. Se esqueceu a senha, use "Esqueci minha senha".', 'INVALID_CREDENTIALS');
    }
    if (user.status !== 'active') Utils.throwError('Esta conta está desativada.', 'ACCOUNT_DISABLED');
    Security.limit('login_ok', user.user_id, 30, 3600);
    if (!['client', 'professional'].includes(user.role)) Utils.throwError('Cadastro inconsistente. Contate o suporte.', 'ACCOUNT_INVALID');
    // Password proven: a pending account is sent to verification instead of receiving a session.
    if (user.email_verified === 'pending') return { verification_required: true, email: user.email };

    if (!isPbkdf2_(user.password_hash)) {
      const upgraded = Password.hash(password);
      const lock = LockService.getScriptLock();
      if (!lock.tryLock(10000)) Utils.throwError('Sistema ocupado.', 'BUSY');
      try {
        const fresh = Users.findById(user.user_id, true);
        if (!fresh || fresh.password_hash !== user.password_hash) Utils.throwError('Entre novamente.', 'UNAUTHORIZED');
        DB.updateRowByKey('USERS', 'user_id', user.user_id, { password_hash: upgraded });
        SpreadsheetApp.flush();
        AppCache.invalidateUserProfile(user.user_id, user.slug, user.slug);
      } finally { lock.releaseLock(); }
    }
    return {
      authToken: issueToken_(user.user_id, user.session_version),
      device: trustedDeviceToken_(user.user_id),
      user: user.role === 'professional' ? Users.toOwnerView(user) : Users.toClientView(user)
    };
  }

  function logout(authToken) {
    let claims;
    try { claims = verifyToken_(authToken); } catch (err) {
      if (err.isAppError && err.code === 'UNAUTHORIZED') return {loggedOut:true};
      throw err;
    }
    if (typeof Security !== 'undefined' && typeof Security.ensurePropertyCapacity === 'function') {
      Security.ensurePropertyCapacity(1);
    }
    const props = PropertiesService.getScriptProperties();
    if (props.getProperty('rev_' + claims.jti)) return { loggedOut: true };
    const all = props.getProperties();
    const now = Date.now();
    Object.keys(all).filter(k => k.indexOf('rev_') === 0 && Number(all[k]) <= now).forEach(k => props.deleteProperty(k));
    props.setProperty('rev_' + claims.jti, String(claims.exp));
    return { loggedOut: true };
  }

  function emailHashKey_(email) {
    const digest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, email);
    return Utils.bytesToHex(digest).slice(0, 24);
  }

  const RESET_GENERIC = { sent: true, message: 'Se o e-mail estiver cadastrado, enviamos um código de 6 dígitos.' };
  function requestPasswordReset(emailInput) {
    const email = Validation.validateEmail(emailInput);
    const eKey = emailHashKey_(email);
    const started = Date.now();
    // Throttled requests receive the same generic answer: the owner's code (stateless, same for the whole window) stays valid.
    try { Security.limit('recovery', eKey, 1, 120); Security.limit('recovery', 'g', 40, 3600, 240); }
    catch (err) { if (err && err.code === 'RATE_LIMIT') return RESET_GENERIC; throw err; }
    const user = Users.findByEmail(email);
    if (user && user.status === 'active') {
      const code = currentCode_('reset', user);
      trySendMail_(email, 'password_reset', { first_name: user.name, code: code, valid_minutes: CODE_VALID_MINUTES },
        { subject: 'Código de recuperação de senha — Agenda de Cortes', body: 'Olá, ' + user.name + '!\n\nSeu código de verificação para redefinir a senha é: ' + code +
          '\n\nEste código vale por pelo menos ' + CODE_VALID_MINUTES + ' minutos e só pode ser usado uma vez. Se você não pediu, ignore esta mensagem.' });
    } else {
      mailLatencyPad_(started);
    }
    return RESET_GENERIC;
  }

  function confirmPasswordReset(payload) {
    if (!payload || typeof payload !== 'object') Utils.throwError('Dados inválidos.', 'INVALID_INPUT');
    const email = Validation.validateEmail(payload.email);
    const code = typeof payload.code === 'string' ? payload.code.trim() : '';
    if (!/^\d{6}$/.test(code)) Utils.throwError('Código inválido ou expirado.', 'INVALID_CODE');
    const newPassword = Validation.validatePassword(payload.newPassword);
    const eKey = emailHashKey_(email);
    Security.limit('reset', eKey, 10, 900, 400);
    const preview = Users.findByEmail(email);
    const previewOk = !!(preview && preview.status === 'active' && codeMatches_('reset', preview, code));
    const preparedHash = Password.hash(newPassword); // same cost whether or not the code is valid
    const lock = LockService.getScriptLock();
    if (!lock.tryLock(10000)) Utils.throwError('Sistema ocupado.', 'BUSY');
    try {
      const user = previewOk ? Users.findById(preview.user_id, true) : null;
      if (!user || user.password_hash !== preview.password_hash || user.status !== 'active' || !codeMatches_('reset', user, code)) {
        Utils.throwError('Código inválido ou expirado. Solicite um novo.', 'INVALID_CODE');
      }
      const updated = DB.updateRowByKey('USERS', 'user_id', user.user_id, {
        password_hash: preparedHash,
        session_version: Utilities.getUuid(),
        email_verified: user.email_verified === 'pending' ? 'verified' : user.email_verified, // the code proves control of the mailbox
        updated_at: Utils.nowIso()
      });
      if (!updated) Utils.throwError('Código inválido ou expirado. Solicite um novo.', 'INVALID_CODE');
      AppCache.invalidateUserProfile(updated.user_id, updated.slug, updated.slug);
      SpreadsheetApp.flush();
      return { reset: true };
    } finally { lock.releaseLock(); }
  }

  return {
    verifyPassword: verifyPassword,
    requireAuth: requireAuth,
    tryGetAuthUser: tryGetAuthUser,
    requireProfessional: requireProfessional,
    register: register,
    verifyEmail: verifyEmail,
    resendVerification: resendVerification,
    legacyHashStatus: legacyHashStatus,
    login: login,
    logout: logout,
    requestPasswordReset: requestPasswordReset,
    confirmPasswordReset: confirmPasswordReset
  };
})();
