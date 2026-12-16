const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const TRANSPORT = require('./helpers/transport-src');
const crypto = require('node:crypto');
const { registerVerified, mailApp } = require('./helpers/auth');

function createFullPlatformWorld() {
  const propsStore = {
    AUTH_HMAC_SECRET: 'e2e-hmac-secret-0123456789abcdef',
    AD_EVENT_SECRET: 'e2e-ad-secret-0123456789abcdef',
    COMMERCIAL_POLICY_ACTIVE: 'true'
  };
  const cacheStore = new Map();
  const sheets = {};
  let failOnStage = null;
  let uuidCounter = 0;

  function makeSheet(name, headers) {
    const data = [headers.slice()];
    return {
      _name: name,
      _data: data,
      getLastRow: () => data.length,
      getLastColumn: () => (data[0] ? data[0].length : 0),
      getMaxRows: () => Math.max(100, data.length + 10),
      getMaxColumns: () => Math.max(50, (data[0] ? data[0].length : 0) + 5),
      insertRowsAfter() {},
      insertColumnsAfter() {},
      setFrozenRows() {},
      getDataRange: () => ({ getValues: () => data.map(r => r.slice()) }),
      getRange: (r, c, numRows = 1, numCols = 1) => ({
        setNumberFormat() {},
        getValues: () => {
          const out = [];
          for (let i = 0; i < numRows; i++) {
            const row = data[r - 1 + i] || [];
            const slice = [];
            for (let j = 0; j < numCols; j++) {
              slice.push(row[c - 1 + j] === undefined ? '' : row[c - 1 + j]);
            }
            out.push(slice);
          }
          return out;
        },
        setValues: vals => {
          if (failOnStage && name === failOnStage) {
            const target = failOnStage;
            failOnStage = null;
            throw new Error('SIMULATED_WRITE_FAILURE_' + target);
          }
          for (let i = 0; i < numRows; i++) {
            if (!data[r - 1 + i]) data[r - 1 + i] = [];
            for (let j = 0; j < numCols; j++) {
              data[r - 1 + i][c - 1 + j] = vals[i][j];
            }
          }
        }
      }),
      deleteRow: rowNum => { data.splice(rowNum - 1, 1); },
      deleteRows: (rowNum, count) => { data.splice(rowNum - 1, count); }
    };
  }

  const context = {
    console: { info() {}, warn() {}, error() {}, debug() {} },
    Date, Math, Number, String, Boolean, Array, Object, RegExp, JSON, Error, Map, Set, Promise,
    parseInt, parseFloat, isNaN, isFinite, encodeURIComponent, decodeURIComponent,
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: k => (Object.prototype.hasOwnProperty.call(propsStore, k) ? propsStore[k] : null),
        setProperty: (k, v) => { propsStore[k] = String(v); },
        setProperties: obj => { Object.entries(obj).forEach(([k, v]) => { propsStore[k] = String(v); }); },
        deleteProperty: k => { delete propsStore[k]; },
        getProperties: () => ({ ...propsStore })
      })
    },
    CacheService: {
      getScriptCache: () => ({
        get: k => (cacheStore.has(k) ? cacheStore.get(k) : null),
        getAll: keys => {
          const out = {};
          keys.forEach(k => { if (cacheStore.has(k)) out[k] = cacheStore.get(k); });
          return out;
        },
        put: (k, v) => { cacheStore.set(k, String(v)); },
        putAll: obj => { Object.entries(obj).forEach(([k, v]) => cacheStore.set(k, String(v))); },
        remove: k => { cacheStore.delete(k); },
        removeAll: keys => { keys.forEach(k => cacheStore.delete(k)); }
      })
    },
    LockService: {
      getScriptLock: () => ({ tryLock: () => true, releaseLock() {} })
    },
    SpreadsheetApp: {
      flush() {},
      getActiveSpreadsheet: () => ({
        getId: () => 'sheet_e2e_1',
        getSheetByName: n => sheets[n] || null,
        insertSheet: n => {
          sheets[n] = makeSheet(n, []);
          return sheets[n];
        }
      })
    },
    Utilities: {
      Charset: { UTF_8: 'UTF-8' },
      DigestAlgorithm: { SHA_256: 'SHA_256' },
      MacAlgorithm: { HMAC_SHA_256: 'HMAC_SHA_256', HMAC_SHA_1: 'HMAC_SHA_1' },
      getUuid: () => {
        uuidCounter++;
        const hex = uuidCounter.toString(16).padStart(8, '0');
        return `${hex}-2222-4333-8444-${String(uuidCounter).padStart(12, '0')}`;
      },
      formatDate: (dt, _tz, fmt) => {
        if (fmt === 'yyyy-MM-dd') return '2026-12-11';
        if (fmt === 'HH:mm') return '09:00';
        return (dt instanceof Date ? dt : new Date(dt)).toISOString().slice(0, 19);
      },
      computeDigest: (_alg, input) => Array.from(crypto.createHash('sha256').update(Buffer.isBuffer(input) ? input : String(input), 'utf8').digest()),
      computeHmacSha256Signature: (val, key) => Array.from(crypto.createHmac('sha256', Buffer.isBuffer(key) ? key : String(key)).update(Buffer.isBuffer(val) ? val : String(val), 'utf8').digest()),
      computeHmacSignature: (alg, valueBytes, keyBytes) => {
        const vBuf = Array.isArray(valueBytes) ? Buffer.from(valueBytes.map(b => b & 0xff)) : Buffer.from(String(valueBytes), 'utf8');
        const kBuf = Array.isArray(keyBytes) ? Buffer.from(keyBytes.map(b => b & 0xff)) : Buffer.from(String(keyBytes), 'utf8');
        return Array.from(crypto.createHmac(alg === 'HMAC_SHA_1' ? 'sha1' : 'sha256', kBuf).update(vBuf).digest());
      },
      base64EncodeWebSafe: input => {
        const buf = Array.isArray(input) ? Buffer.from(input.map(b => b & 0xff)) : Buffer.from(String(input), 'utf8');
        return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_');
      },
      base64DecodeWebSafe: str => Array.from(Buffer.from(String(str).replace(/-/g, '+').replace(/_/g, '/'), 'base64')),
      newBlob: bytes => ({
        getBytes: () => Array.from(Buffer.isBuffer(bytes) ? bytes : Buffer.from(String(bytes), 'utf8')),
        getDataAsString: () => Buffer.from(bytes.map(b => b & 0xff)).toString('utf8')
      })
    },
    MailApp: mailApp,
    ScriptApp: {
      getService: () => ({ getUrl: () => 'https://script.google.com/macros/s/e2e/exec' }),
      getProjectTriggers: () => []
    },
    MarkdownRenderer: { render: s => s, safeImageUrl: u => u }
  };

  vm.createContext(context);
  const backendFiles = [
    'Utils.gs', 'Cache.gs', 'Database.gs', 'Validation.gs', 'Security.gs',
    'Password.gs', 'AdminAudit.gs', 'AdminAuth.gs', 'CommercialPolicy.gs',
    'Reputation.gs', 'ProfileService.gs', 'ServiceAudience.gs', 'Rules.gs', 'Recommendations.gs', 'Schedule.gs',
    'Users.gs', 'Auth.gs', 'EmailService.gs', 'EmailTemplates.gs', 'Availability.gs',
    'Appointments.gs', 'AdEvents.gs', 'Advertising.gs', 'AiOperations.gs', 'PlatformCommerce.gs',
    'PlatformAdmin.gs', 'OperationalIntegrity.gs', 'PlatformDiagnostics.gs'
  ];
  for (const file of backendFiles) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), context, { filename: file });
  }
  const compCode = fs.readFileSync(path.join(__dirname, '..', 'Components.html'), 'utf8').replace(/<\/?script[^>]*>/gi, '');
  vm.runInContext(compCode, context, { filename: 'Components.html' });
  // a faixa de situação cadastral é do painel profissional (ProPanel.html): carregada sobre o mesmo contexto
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'ProPanel.html'), 'utf8').replace(/<\/?script[^>]*>/gi, '') , context, { filename: 'ProPanel.html' });

  vm.runInContext(`
    Password.hash = function(pw) { return 'pbkdf2-sha256$600000$00112233445566778899aabbccddeeff$' + Security.digest('pw:' + pw); };
    Password.verify = function(pw, stored) { return stored === Password.hash(pw); };
    this.exports = {
      DB, Utils, AppCache, Auth, AdminAuth, Users, Rules, Schedule, Availability, Appointments,
      CommercialPolicy, PlatformCommerce, PlatformAdmin, Advertising, AdEvents,
      OperationalIntegrity, PlatformDiagnostics, Recommendations, UI, ProUI
    };
  `, context);

  const w = context.exports;
  w.DB.ensureInitialized(true);

  // Bootstrap official Superadmin account with TOTP + step-up reauth
  const adminReg = registerVerified(w, {
    role: 'client',
    name: 'Admin Oficial',
    email: 'superadmin@agendacorte.com',
    phone: '(84) 99999-0000',
    birth_date: '1988-04-12',
    state: 'RN',
    city: 'Natal',
    ibge_city_code: '2408102',
    password: 'adminpassword123'
  });
  const setup = w.AdminAuth.setup('superadmin@agendacorte.com', adminReg.user.user_id);
  const step = Math.floor(Date.now() / 30000);
  w.AdminAuth.confirmSetup(w.AdminAuth.totp(setup.secret, step));
  const adminLogin = w.Auth.login({ email: 'superadmin@agendacorte.com', password: 'adminpassword123' });
  const adminOtp = w.AdminAuth.login(adminLogin.authToken, w.AdminAuth.totp(setup.secret, step + 1));
  w.AdminAuth.reauth(adminLogin.authToken, adminOtp.admin_token, 'adminpassword123');

  // Configure commercial settings (regular price R$ 49,90 = 4990 cents)
  w.PlatformCommerce.run(adminLogin.authToken, adminOtp.admin_token, 'op_init_settings_0001', 'settings', '', {
    ...w.PlatformCommerce.settings(),
    regular_amount_cents: 4990,
    promo_price_cents: 3999,
    promo_enabled: true,
    instructions: 'Pague via Pix e aguarde confirmação.',
    pix_key: 'pix@agendacorte.com'
  });

  return {
    w,
    sheets,
    propsStore,
    cacheStore,
    adminToken: adminLogin.authToken,
    adminSession: adminOtp.admin_token,
    setFailOnSheetWrite: sheetName => { failOnStage = sheetName; }
  };
}

test('E2E Flows A, B, C, D, E, G: Registration -> Correction -> Resubmit -> Payment -> Approval -> Catalog Publication -> Ads -> Suspension', () => {
  const env = createFullPlatformWorld();
  const { w, adminToken, adminSession } = env;

  // Regular user calling admin endpoint is strictly denied
  const clientReg = registerVerified(w, {
    role: 'client',
    name: 'Cliente Real',
    email: 'cliente@teste.com',
    phone: '(84) 98888-1234',
    birth_date: '1996-07-10',
    state: 'RN',
    city: 'Natal',
    ibge_city_code: '2408102',
    password: 'clientpassword123'
  });
  assert.throws(
    () => w.AdminAuth.requireAdmin(clientReg.authToken, adminSession, false),
    err => err.code === 'ADMIN_ACCESS_REVOKED'
  );

  // === FLUXO A: Cadastro profissional -> Solicitação de correção -> Aviso -> Correção -> Reenvio -> Aprovação ===
  const proReg = registerVerified(w, {
    role: 'professional',
    name: 'João Cortes',
    email: 'joao@barbearia.com',
    phone: '(84) 99777-6655',
    birth_date: '1993-02-14',
    state: 'RN',
    city: 'Natal',
    ibge_city_code: '2408102',
    specialty: 'Barbearia',
    address: 'Rua Sem Número',
    password: 'propassword123'
  });
  const proId = proReg.user.user_id;

  // Appears in Superadmin 'pending' queue and 'payment_pending' queue
  let pendingQueue = w.PlatformAdmin.people({ role: 'professional', queue: 'pending' });
  assert.equal(pendingQueue.items.some(u => u.user_id === proId), true);
  assert.equal(pendingQueue.queue_counts.pending, 1);
  assert.equal(pendingQueue.queue_counts.payment_pending, 1);

  // Superadmin requests correction with specific fields and reason
  w.PlatformCommerce.run(adminToken, adminSession, 'op_req_corr_00000001', 'request_corrections', proId, {
    fields: ['address', 'services'],
    reason: 'Informe o número do estabelecimento e cadastre ao menos um serviço.'
  });

  // Removed from 'pending' queue, moved to 'correction_requested' queue
  pendingQueue = w.PlatformAdmin.people({ role: 'professional', queue: 'pending' });
  const corrQueue = w.PlatformAdmin.people({ role: 'professional', queue: 'correction_requested' });
  assert.equal(pendingQueue.items.some(u => u.user_id === proId), false);
  assert.equal(corrQueue.items.some(u => u.user_id === proId), true);

  // Professional queries status and renders persistent banner -> sees exact reason and actions!
  const proNotice1 = w.PlatformAdmin.professionalNotice(proReg.authToken);
  assert.equal(proNotice1.approval, 'correction_requested');
  assert.equal(proNotice1.can_resubmit, true);
  assert.match(proNotice1.approval_note, /Endereço\/Localização/);
  assert.match(proNotice1.approval_note, /Informe o número do estabelecimento/);

  const bannerHtml1 = w.ProUI.renderProfessionalStatusBanner(proNotice1);
  assert.match(bannerHtml1, /Correção necessária no cadastro/);
  assert.match(bannerHtml1, /data-action="resubmit-registration"/);

  // Professional updates services and resubmits registration
  w.Rules.saveServices(proReg.authToken, [
    { name: 'Corte Degradê', category_name: 'Cortes', duration: 30, price: '45,00', enabled: true }
  ]);
  const proNoticeAfterResubmit = w.PlatformAdmin.resubmitRegistration(proReg.authToken);
  assert.equal(proNoticeAfterResubmit.approval, 'resubmitted');

  // Record moves from 'correction_requested' to 'resubmitted' queue in Superadmin!
  assert.equal(w.PlatformAdmin.people({ role: 'professional', queue: 'correction_requested' }).total, 0);
  assert.equal(w.PlatformAdmin.people({ role: 'professional', queue: 'resubmitted' }).total, 1);

  // Superadmin approves registration BEFORE payment -> approved registration must NOT invent payment or publish prematurely!
  w.PlatformCommerce.run(adminToken, adminSession, 'op_approve_000000001', 'approve', proId, {});
  const detailBeforePay = w.PlatformAdmin.detail(proId);
  assert.equal(detailBeforePay.user.approval_status, 'approved');
  assert.equal(detailBeforePay.user.financial_status, 'pending');
  assert.equal(detailBeforePay.user.published, false);
  assert.equal(w.Users.publicProfessionals().length, 0);

  // === FLUXO B & C: Pagamento confirmado -> Persistência financeira -> Contratação -> Painel profissional -> Publicação ===
  const payPayload = {
    amount_cents: 4990,
    method: 'pix',
    modality: 'period',
    start_date: '2026-12-11',
    end_date: '2027-01-09',
    reference: 'PIX-E2E-001'
  };
  const payOut = w.PlatformCommerce.run(adminToken, adminSession, 'op_confirm_pay_00001', 'confirm_payment', proId, payPayload);
  assert.equal(payOut.commercial_state.payment_state, 'confirmed');
  assert.equal(payOut.commercial_state.contract_state, 'confirmed');
  assert.equal(payOut.commercial_state.published, true);

  // Exact replay is idempotent (zero duplicate payment rows!)
  const replayOut = w.PlatformCommerce.run(adminToken, adminSession, 'op_confirm_pay_00001', 'confirm_payment', proId, payPayload);
  assert.equal(replayOut.payment_id, payOut.payment_id);
  assert.equal(w.DB.readAll('PLATFORM_PAYMENTS').filter(p => p.user_id === proId).length, 1);

  // Duplicate new payment attempt for active overlapping period is rejected
  assert.throws(
    () => w.PlatformCommerce.run(adminToken, adminSession, 'op_confirm_pay_00002', 'confirm_payment', proId, payPayload),
    err => err.code === 'INVALID_STATE'
  );

  // Account no longer appears in 'payment_pending' queue!
  assert.equal(w.PlatformAdmin.people({ role: 'professional', queue: 'payment_pending' }).items.some(u => u.user_id === proId), false);

  // Professional panel immediately sees published: true, financial: 'confirmed'
  const proNoticeLive = w.PlatformAdmin.professionalNotice(proReg.authToken);
  assert.equal(proNoticeLive.published, true);
  assert.equal(proNoticeLive.financial, 'confirmed');
  assert.equal(w.ProUI.renderProfessionalStatusBanner(proNoticeLive), '');

  // Public site lists professional and allows real appointment booking!
  assert.equal(w.Users.publicProfessionals().some(u => u.user_id === proId), true);
  const services = w.Rules.services(proId, false);
  const booking = w.Appointments.createAppointment(clientReg.authToken, {
    request_id: 'req_book_e2e_0000001',
    slug: proReg.user.slug,
    service_id: services[0].id,
    expected_price: 45,
    date: '2026-12-12',
    start_time: '09:00'
  });
  assert.equal(booking.booking.status, 'scheduled');

  // Also verify confirming payment FIRST on an unapproved professional immediately updates financial_status to 'confirmed'!
  const pro2 = registerVerified(w, {
    role: 'professional',
    name: ' Ana Studio ',
    email: 'ana@studio.com',
    phone: '(84) 99666-5544',
    birth_date: '1995-08-22',
    state: 'RN',
    city: 'Natal',
    ibge_city_code: '2408102',
    specialty: 'Cortes',
    address: 'Av. Central, 50',
    password: 'anapassword123'
  });
  w.PlatformCommerce.run(adminToken, adminSession, 'op_pay_first_0000001', 'confirm_payment', pro2.user.user_id, payPayload);
  const pro2Detail = w.PlatformAdmin.detail(pro2.user.user_id);
  assert.equal(pro2Detail.user.approval_status, 'pending'); // Registration NOT auto-approved!
  assert.equal(pro2Detail.user.financial_status, 'confirmed'); // Payment IS confirmed (bug fixed!)
  assert.equal(pro2Detail.user.published, false);

  // === FLUXO D: Publicidade ponta a ponta (gestão exclusiva pelo Superadmin) ===
  const savedPlan = w.Advertising.savePlan(adminToken, adminSession, 'op_ad_plan_000000001', {
    name: 'Destaque Semanal',
    duration_days: 7,
    price_cents: 1999,
    max_active: 5,
    spaces: 'assistant,catalog',
    enabled: true
  });
  w.Advertising.activate(adminToken, adminSession);
  const directCamp = w.PlatformCommerce.run(adminToken, adminSession, 'op_ad_direct_0000001', 'ad_create_direct', proId, {
    plan_id: savedPlan.id,
    amount_cents: 1999,
    method: 'pix',
    paid_date: '2026-12-11',
    start_date: '2026-12-11',
    reference: 'PIX-AD-1'
  });
  assert.equal(directCamp.status, 'active');
  const proAdSummary = w.Advertising.mine(proReg.authToken);
  assert.ok(proAdSummary.active_campaign);
  assert.equal(proAdSummary.active_campaign.end_date, '2026-12-17');
  assert.equal(proAdSummary.active_campaign.days_remaining, 7);

  const decorated = w.Advertising.decorateCatalog(
    [w.Users.findById(proId, true)],
    { [proId]: { average: 5, count: 1 } },
    clientReg.user,
    'visitor_1234567890abcdef'
  );
  assert.ok(decorated[0].sponsored);

  // === FLUXO E: Suspensão administrativa remove do catálogo, das recomendações e bloqueia novas reservas ===
  const revBeforeSuspend = w.AppCache.domainVersions();
  w.PlatformCommerce.run(adminToken, adminSession, 'op_suspend_pro_00001', 'suspend', proId, {
    reason: 'Suspensão temporária para auditoria cadastral.'
  });
  const revAfterSuspend = w.AppCache.domainVersions();
  assert.notEqual(revAfterSuspend.catalog, revBeforeSuspend.catalog); // Fluxo G: revisões por domínio atualizadas!
  assert.equal(w.Users.publicProfessionals().some(u => u.user_id === proId), false);
  assert.equal(w.Advertising.activeCampaigns([w.Users.findById(proId, true)]).length, 0);
  assert.throws(
    () => w.Appointments.createAppointment(clientReg.authToken, {
      request_id: 'req_book_e2e_0000002',
      slug: proReg.user.slug,
      service_id: services[0].id,
      expected_price: 45,
      date: '2026-12-12',
      start_time: '10:00'
    }),
    err => err.code === 'NOT_FOUND'
  );
});

test('E2E Flow F & Integrity Diagnostics: Partial write failure holds account, reconciles without duplicate charge, and detects orphan payments', () => {
  const env = createFullPlatformWorld();
  const { w, sheets, adminToken, adminSession, setFailOnSheetWrite } = env;

  const pro = registerVerified(w, {
    role: 'professional',
    name: 'Pedro Navalha',
    email: 'pedro@navalha.com',
    phone: '(84) 99555-4433',
    birth_date: '1991-09-09',
    state: 'RN',
    city: 'Natal',
    ibge_city_code: '2408102',
    specialty: 'Barba',
    address: 'Rua A, 10',
    password: 'pedropassword123'
  });
  w.Rules.saveServices(pro.authToken, [{ name: 'Barba', duration: 30, price: '35,00', enabled: true }]);
  w.PlatformCommerce.run(adminToken, adminSession, 'op_approve_pedro_001', 'approve', pro.user.user_id, {});

  // Simulate failure during ADMIN_AUDIT write AFTER payment & contract have already been written!
  setFailOnSheetWrite('ADMIN_AUDIT');
  assert.throws(() => w.PlatformCommerce.run(adminToken, adminSession, 'op_partial_pay_00001', 'confirm_payment', pro.user.user_id, {
    amount_cents: 4990,
    method: 'pix',
    modality: 'period',
    start_date: '2026-12-11',
    end_date: '2027-01-09'
  }));

  // Account is safely held (commercial_hold === 'true', NOT published while operation is pending!)
  const heldUser = w.Users.findById(pro.user.user_id, true);
  assert.equal(heldUser.commercial_hold, 'true');
  assert.equal(w.CommercialPolicy.eligible(heldUser), false);
  assert.equal(w.PlatformDiagnostics.inspect().pending_operations, 1);

  // Reconcile recovers cleanly without duplicating payment or contract and releases hold!
  const recReport = w.PlatformCommerce.reconcilePending_();
  assert.equal(recReport.reconciled >= 1, true);
  assert.equal(w.DB.readAll('PLATFORM_PAYMENTS').filter(p => p.user_id === pro.user.user_id).length, 1);
  assert.equal(w.DB.readAll('PLATFORM_CONTRACTS').filter(c => c.user_id === pro.user.user_id).length, 1);
  const releasedUser = w.Users.findById(pro.user.user_id, true);
  assert.equal(releasedUser.commercial_hold, 'false');
  assert.equal(w.CommercialPolicy.eligible(releasedUser), true);

  // Verify OperationalIntegrity detects an orphan payment without contract in read-only mode
  w.DB.appendRows('PLATFORM_PAYMENTS', [{
    id: 'platform_pay_orphan001',
    user_id: pro.user.user_id,
    contract_id: 'contract_missing_001',
    kind: 'receipt',
    amount_cents: '4990',
    method: 'pix',
    paid_date: '2026-12-11',
    product_type: 'subscription',
    created_at: '2026-12-11T12:00:00'
  }]);
  const integrity = w.OperationalIntegrity.inspect();
  assert.equal(integrity.counts.payment_without_contract, 1);
  assert.equal(integrity.reconciliation_candidates[0].payment_id, 'platform_pay_orphan001');
  assert.equal(integrity.schema.valid, true);

  // Corrupting a sheet header is caught by DB.verifySchemaIntegrity
  sheets.AD_PLANS._data[0][1] = 'wrong_column_name';
  assert.equal(w.DB.verifySchemaIntegrity().valid, false);
});

test('Superadmin UI regressions: reauth cancellation performs zero writes and floating action menu renders outside table overflow', async () => {
  let rpcMutations = 0;
  const bodyChildren = [];
  const source = fs.readFileSync(path.join(__dirname, '..', 'SuperadminClient.html'), 'utf8')
    .replace(/^<script>\s*/, '').replace(/\s*<\/script>\s*$/, '')
    .replace('return {navigate};', 'return {navigate, renderTab, openFloatingMenu, closeFloatingMenu, mutate, state};');

  const runner = {
    withSuccessHandler(fn) { this.ok = fn; return this; },
    withFailureHandler(fn) { this.fail = fn; return this; },
    apiAdminMutate() {
      rpcMutations++;
      this.ok({ ok: false, error: { code: 'ADMIN_REAUTH_REQUIRED', message: 'Confirme sua senha.' } });
    }
  };

  const context = {
    URL, Intl, Date, Map, Set, Math, Number, String, Array, Object, JSON, Error, Promise,
    performance: { now: () => 0 },
    crypto: { randomUUID: () => 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee' },
    requestAnimationFrame: fn => fn(),
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    localStorage: { getItem: () => 'light', setItem() {} },
    MarkdownRenderer: { render: s => s, safeImageUrl: () => '' },
    history: { pushState() {} },
    window: {
      google: { script: { run: runner } },
      innerWidth: 1280,
      innerHeight: 600,
      visualViewport: { height: 600, addEventListener() {} },
      scrollY: 0,
      scrollTo() {},
      addEventListener() {}
    },
    google: { script: { run: runner } },
    document: {
      hidden: false,
      activeElement: null,
      documentElement: { dataset: {}, style: { setProperty() {} } },
      body: { append: el => bodyChildren.push(el) },
      getElementById: id => bodyChildren.find(el => el.id === id) || (id === 'superadmin-app' ? {
        className: '', dataset: {}, innerHTML: '',
        querySelector: () => ({ textContent: '', innerHTML: '', hasChildNodes: () => true, querySelectorAll: () => [] }),
        querySelectorAll: () => []
      } : null),
      querySelectorAll: () => [],
      addEventListener() {},
      createElement: tag => {
        const el = {
          tagName: tag.toUpperCase(),
          id: '',
          className: '',
          innerHTML: '',
          returnValue: 'cancel',
          style: {},
          offsetWidth: 220,
          offsetHeight: 190,
          setAttribute() {},
          addEventListener(ev, fn) { if (ev === 'close') this._onClose = fn; },
          querySelector: () => ({ value: '', focus() {} }),
          showModal() {
            // Simulate administrator clicking 'Cancel' on password reauth dialog
            this.returnValue = 'cancel';
            if (this._onClose) this._onClose();
          },
          remove() {
            const idx = bodyChildren.indexOf(el);
            if (idx >= 0) bodyChildren.splice(idx, 1);
          }
        };
        return el;
      }
    }
  };
  vm.createContext(context);
  vm.runInContext(TRANSPORT + '\n' + source + '\nthis.SA = SuperadminUI;', context);
  context.SA.state.token = 'tok_1';
  context.SA.state.admin = 'adm_1';

  // 1. Cancelling reauthentication returns status: 'cancelled' without retrying mutation
  const cancelledOutcome = await context.SA.mutate('approve', 'usr_1', {}, ['accounts']);
  assert.equal(cancelledOutcome.status, 'cancelled');
  assert.equal(rpcMutations, 1); // Initial call asked for reauth, user cancelled -> zero second call!

  // 2. Floating menu renders directly in document.body outside overflow containers and flips upward near bottom edge
  const attrs = { 'aria-expanded': 'false' };
  const fakeTrigger = {
    getAttribute: k => attrs[k],
    setAttribute: (k, v) => { attrs[k] = v; },
    getBoundingClientRect: () => ({ top: 540, bottom: 572, left: 1080, right: 1170 }),
    parentElement: {
      querySelector: sel => (sel === '.sa-menu-source' ? { innerHTML: '<button data-action="detail" data-id="usr_1">Visualizar detalhes</button>' } : null)
    }
  };
  context.SA.openFloatingMenu(fakeTrigger);
  const floating = bodyChildren.find(el => el.id === 'sa-floating-menu');
  assert.ok(floating, 'Floating menu appended to document.body');
  assert.equal(parseInt(floating.style.top, 10) < 540, true, 'Menu flipped upward so bottom viewport edge does not clip options');
  context.SA.closeFloatingMenu();
  assert.equal(bodyChildren.some(el => el.id === 'sa-floating-menu'), false);

  // 3. Mobile viewport (<= 560px) renders bottom action-sheet without horizontal overflow
  attrs['aria-expanded'] = 'false';
  context.window.innerWidth = 375;
  context.SA.openFloatingMenu(fakeTrigger);
  const mobileSheet = bodyChildren.find(el => el.id === 'sa-floating-menu');
  assert.match(mobileSheet.className, /is-sheet/);
  context.SA.closeFloatingMenu();
});

test('E2E: a generic reversal never touches an advertising payment; ad_reverse closes the campaign instead', () => {
  const env = createFullPlatformWorld();
  const { w, adminToken, adminSession } = env;
  const pro = registerVerified(w, {
    role: 'professional', name: 'Rita Studio', email: 'rita@studio.com', phone: '(84) 99444-3322', birth_date: '1990-01-01',
    state: 'RN', city: 'Natal', ibge_city_code: '2408102', specialty: 'Cortes', address: 'Rua B, 20', password: 'ritapassword123'
  });
  const id = pro.user.user_id;
  w.Rules.saveServices(pro.authToken, [{ name: 'Corte', duration: 30, price: '40,00', enabled: true }]);
  w.PlatformCommerce.run(adminToken, adminSession, 'op_rita_approve_0001', 'approve', id, {});
  w.PlatformCommerce.run(adminToken, adminSession, 'op_rita_pay_00000001', 'confirm_payment', id,
    { amount_cents: 4990, method: 'pix', modality: 'period', start_date: '2026-12-11', end_date: '2027-01-09' });
  const plan = w.Advertising.savePlan(adminToken, adminSession, 'op_rita_plan_0000001',
    { name: 'Semanal', duration_days: 7, price_cents: 1999, max_active: 5, spaces: 'assistant,catalog', enabled: true });
  w.Advertising.activate(adminToken, adminSession);
  const campaign = w.PlatformCommerce.run(adminToken, adminSession, 'op_rita_ad_00000001', 'ad_create_direct', id,
    { plan_id: plan.id, amount_cents: 1999, method: 'pix', paid_date: '2026-12-11', start_date: '2026-12-11', reference: 'PIX-AD-9' });
  assert.equal(campaign.status, 'active');
  const adReceipt = w.DB.readAll('PLATFORM_PAYMENTS').find(p => p.user_id === id && p.product_type === 'advertising' && p.kind === 'receipt');
  assert.ok(adReceipt, 'advertising receipt recorded');

  assert.throws(() => w.PlatformCommerce.run(adminToken, adminSession, 'op_rita_rev_00000001', 'reverse', id,
    { payment_id: adReceipt.id, reason: 'Estorno indevido pelo caminho de assinatura.' }), err => err.code === 'INVALID_STATE');
  assert.equal(w.DB.readAll('PLATFORM_PAYMENTS').filter(p => p.kind === 'reversal').length, 0, 'no reversal row was written');
  assert.equal(w.DB.readAll('AD_CAMPAIGNS').find(c => c.user_id === id).payment_status, 'confirmed');

  // The proper path reverses the advertising payment and the campaign stops being served.
  w.PlatformCommerce.run(adminToken, adminSession, 'op_rita_adrev_0000001', 'ad_reverse', id,
    { campaign_id: campaign.campaign_id || campaign.id, reason: 'Estorno solicitado pelo profissional.' });
  assert.equal(w.Advertising.activeCampaigns([w.Users.findById(id, true)]).length, 0);
  assert.equal(w.DB.readAll('PLATFORM_PAYMENTS').filter(p => p.kind === 'reversal' && p.product_type === 'advertising').length, 1);
});

test('sheet reads per request are measured and bounded (in-memory sheets; counts, not latency)', () => {
  const env = createFullPlatformWorld();
  const { w, adminToken, adminSession } = env;
  const client = registerVerified(w, { role: 'client', name: 'Cliente Medido', email: 'medido@teste.com', phone: '(84) 98888-0000', birth_date: '1996-07-10',
    state: 'RN', city: 'Natal', ibge_city_code: '2408102', password: 'clientpassword123' });
  const pro = registerVerified(w, { role: 'professional', name: 'Maria Medida', email: 'maria@medida.com', phone: '(84) 99777-0000', birth_date: '1993-02-14',
    state: 'RN', city: 'Natal', ibge_city_code: '2408102', specialty: 'Cabelo', address: 'Rua A, 1', password: 'propassword123' });
  const id = pro.user.user_id;
  w.Rules.saveServices(pro.authToken, [{ name: 'Corte feminino', duration: 30, price: '60,00', enabled: true, audience: ['female'] }]);
  w.PlatformCommerce.run(adminToken, adminSession, 'op_med_approve_0001', 'approve', id, {});
  w.PlatformCommerce.run(adminToken, adminSession, 'op_med_pay_00000001', 'confirm_payment', id,
    { amount_cents: 4990, method: 'pix', modality: 'period', start_date: '2026-12-11', end_date: '2027-01-09' });
  const service = w.Rules.services(id, false)[0];
  const measure = fn => { const before = w.DB.readCount(); fn(); return w.DB.readCount() - before; };
  const members = w.Users.publicProfessionals();
  const rank = measure(() => w.DB.withReadMemo(() => w.Recommendations.rank(members, { service: 'corte', audience: 'female', date: '2026-12-14' })));
  const booking = measure(() => w.Appointments.createAppointment(client.authToken, { request_id: 'req_measure_00000001', slug: pro.user.slug,
    service_id: service.id, expected_price: 60, date: '2026-12-14', start_time: '09:00' }));
  console.log(JSON.stringify({ event: 'sheet_reads_measured', recommendation_rank_with_availability: rank, create_appointment: booking }));
  assert.ok(rank <= 8, 'rank reads ' + rank);
  assert.ok(booking <= 10, 'booking reads ' + booking + ' (was 13 before the column memo)');
});

/* ---------- Superadmin: sessão, trilha de auditoria e limitação por falhas ---------- */
function withClock(fn) {
  const real = Date.now; let offset = 0;
  Date.now = () => real() + offset;
  try { return fn(ms => { offset += ms; }); } finally { Date.now = real; }
}
const auditRows = (env, action) => env.w.DB.readAll('ADMIN_AUDIT').filter(row => row.action === action);
const codeOf = fn => { try { fn(); } catch (e) { return e.code || 'ERR:' + e.message; } return null; };

test('Superadmin: logins corretos nunca consomem o limite; só 5 falhas em 10 min bloqueiam, e tudo é auditado sem segredos', () => {
  const env = createFullPlatformWorld(), { w } = env, secret = env.propsStore.SUPERADMIN_TOTP_SECRET;
  withClock(advance => {
    const good = () => { advance(95000); return w.AdminAuth.login(env.adminToken, w.AdminAuth.totp(secret, Math.floor(Date.now() / 30000))); };
    for (let i = 0; i < 7; i++) assert.ok(good().admin_token, 'login correto #' + (i + 1) + ' (o limite antigo cortava no 6º)');
    assert.equal(auditRows(env, 'admin_login').length >= 7, true, 'logins bem-sucedidos auditados');
    for (let i = 0; i < 5; i++) assert.equal(codeOf(() => w.AdminAuth.login(env.adminToken, '000000')), 'INVALID_SECOND_FACTOR');
    assert.equal(auditRows(env, 'admin_login_failed').length, 5, 'falhas auditadas');
    advance(95000);
    const valid = w.AdminAuth.totp(secret, Math.floor(Date.now() / 30000));
    assert.equal(codeOf(() => w.AdminAuth.login(env.adminToken, valid)), 'RATE_LIMIT', 'bloqueado após 5 falhas, mesmo com código correto');
    advance(11 * 60 * 1000);
    assert.ok(w.AdminAuth.login(env.adminToken, w.AdminAuth.totp(secret, Math.floor(Date.now() / 30000))).admin_token, 'volta ao normal depois da janela');
    const dump = JSON.stringify(w.DB.readAll('ADMIN_AUDIT'));
    for (const forbidden of [secret, 'adminpassword123', '"000000"', 'senha-errada']) assert.equal(dump.includes(forbidden), false, 'a auditoria não guarda ' + forbidden);
  });
});

test('Superadmin: senha errada na confirmação (step-up) conta só falhas, é auditada e a sessão não é perdida', () => {
  const env = createFullPlatformWorld(), { w } = env, reauthBefore = auditRows(env, 'admin_reauth').length;
  withClock(advance => {
    for (let i = 0; i < 5; i++) assert.equal(codeOf(() => w.AdminAuth.reauth(env.adminToken, env.adminSession, 'senha-errada')), 'INVALID_CREDENTIALS');
    assert.equal(auditRows(env, 'admin_reauth_failed').length, 5);
    assert.equal(codeOf(() => w.AdminAuth.reauth(env.adminToken, env.adminSession, 'adminpassword123')), 'RATE_LIMIT', 'bloqueio por falhas, mesmo com a senha certa');
    assert.ok(w.AdminAuth.requireAdmin(env.adminToken, env.adminSession), 'a sessão administrativa continua válida');
    advance(11 * 60 * 1000);
    assert.equal(w.AdminAuth.reauth(env.adminToken, env.adminSession, 'adminpassword123').valid_minutes, 5);
    assert.equal(auditRows(env, 'admin_reauth').length, reauthBefore + 1);
  });
});

test('Superadmin: renovar a sessão (last) nunca apaga a confirmação de senha mais recente e o logout é auditado', () => {
  const env = createFullPlatformWorld(), { w } = env;
  withClock(advance => {
    w.AdminAuth.reauth(env.adminToken, env.adminSession, 'adminpassword123');
    const before = JSON.parse(env.propsStore.SUPERADMIN_SESSION);
    advance(40000);
    w.AdminAuth.requireAdmin(env.adminToken, env.adminSession, true);
    const after = JSON.parse(env.propsStore.SUPERADMIN_SESSION);
    assert.ok(after.last > before.last, 'last foi renovado');
    assert.equal(after.stepup_until, before.stepup_until, 'step-up preservado');
    w.AdminAuth.logout(env.adminSession);
    assert.equal(env.propsStore.SUPERADMIN_SESSION, undefined, 'sessão removida');
    assert.equal(auditRows(env, 'admin_logout').length, 1, 'saída auditada');
    assert.equal(codeOf(() => w.AdminAuth.requireAdmin(env.adminToken, env.adminSession)), 'ADMIN_SESSION_EXPIRED');
  });
});

test('Superadmin: trocar a chave Pix deixa rastro verificável na auditoria sem gravar a chave', () => {
  const env = createFullPlatformWorld(), { w } = env;
  w.PlatformCommerce.run(env.adminToken, env.adminSession, 'op_pix_change_000001', 'settings', '', { ...w.PlatformCommerce.settings(), pix_key: 'outra-chave@pix.example' });
  const rows = auditRows(env, 'settings'), last = rows[rows.length - 1];
  const before = JSON.parse(last.before_state), after = JSON.parse(last.after_state);
  assert.match(after.pix_key_fingerprint, /^[a-f0-9]{8}$/);
  assert.notEqual(before.pix_key_fingerprint, after.pix_key_fingerprint, 'a troca é detectável');
  assert.equal(JSON.stringify(last).includes('pix@agendacorte.com') || JSON.stringify(last).includes('outra-chave@pix.example'), false, 'a chave em si não é gravada');
});
