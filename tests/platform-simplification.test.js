const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const TRANSPORT = require('./helpers/transport-src');
const crypto = require('node:crypto');
const { registerVerified, mailApp } = require('./helpers/auth');

function readProjectFile(name) {
  return fs.readFileSync(path.join(__dirname, '..', name), 'utf8');
}

function extractScript(name) {
  return readProjectFile(name).replace(/<\/?script[^>]*>/gi, '');
}

function createPlatformHarness() {
  const sheets = new Map();
  const props = new Map();
  const cache = new Map();

  function makeSheet(name) {
    const grid = [];
    return {
      getName: () => name,
      getLastRow: () => grid.length,
      getLastColumn: () => (grid[0] ? grid[0].length : 0),
      getMaxRows: () => Math.max(20, grid.length),
      getMaxColumns: () => Math.max(45, grid[0] ? grid[0].length : 45),
      insertRowsAfter() {},
      insertColumnsAfter() {},
      deleteRow(r) { grid.splice(r - 1, 1); },
      getDataRange() {
        return this.getRange(1, 1, Math.max(1, grid.length), Math.max(1, grid[0] ? grid[0].length : 1));
      },
      getRange(r, c, nr = 1, nc = 1) {
        return {
          getValues() {
            const out = [];
            for (let i = 0; i < nr; i++) {
              const row = grid[r - 1 + i] || [];
              const slice = [];
              for (let j = 0; j < nc; j++) slice.push(row[c - 1 + j] === undefined ? '' : row[c - 1 + j]);
              out.push(slice);
            }
            return out;
          },
          setValues(vals) {
            for (let i = 0; i < nr; i++) {
              const idx = r - 1 + i;
              while (grid.length <= idx) grid.push([]);
              for (let j = 0; j < nc; j++) grid[idx][c - 1 + j] = vals[i][j] == null ? '' : String(vals[i][j]);
            }
          },
          setNumberFormat() { return this; }
        };
      },
      setFrozenRows() {}
    };
  }

  const ss = {
    getId: () => 'sheet_simplification_test',
    getSheetByName: n => sheets.get(n) || null,
    insertSheet: n => { const s = makeSheet(n); sheets.set(n, s); return s; }
  };

  const context = {
    console: { info() {}, warn() {}, error() {}, debug() {} },
    Date, Math, Number, String, Boolean, Array, Object, Set, Map, RegExp, Error, JSON, Promise, URL, Intl,
    encodeURIComponent, decodeURIComponent,
    SpreadsheetApp: { openById: () => ss, getActiveSpreadsheet: () => ss, flush() {} },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: k => (props.has(k) ? props.get(k) : null),
        getProperties: () => Object.fromEntries(props),
        setProperty: (k, v) => { props.set(k, String(v)); },
        setProperties: obj => { for (const [k, v] of Object.entries(obj)) props.set(k, String(v)); },
        deleteProperty: k => { props.delete(k); }
      })
    },
    CacheService: {
      getScriptCache: () => ({
        get: k => (cache.has(k) ? cache.get(k) : null),
        put: (k, v) => { cache.set(k, String(v)); },
        remove: k => { cache.delete(k); },
        removeAll: keys => { (keys || []).forEach(k => cache.delete(k)); }
      })
    },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
    Utilities: {
      Charset: { UTF_8: 'utf8' },
      DigestAlgorithm: { SHA_256: 'sha256' },
      MacAlgorithm: { HMAC_SHA_256: 'sha256', HMAC_SHA_1: 'sha1' },
      getUuid: () => crypto.randomUUID(),
      formatDate: (d, _tz, fmt) => {
        const dt = new Date(d.getTime() - 3 * 3600000);
        const iso = dt.toISOString();
        if (fmt === 'yyyy-MM-dd') return iso.slice(0, 10);
        if (fmt === 'HH:mm') return iso.slice(11, 16);
        return iso.slice(0, 19);
      },
      computeDigest: (_alg, val) => Array.from(crypto.createHash('sha256').update(Buffer.isBuffer(val) ? val : String(val), 'utf8').digest()),
      computeHmacSignature: (alg, val, key) => {
        const h = alg === 'sha1' ? 'sha1' : 'sha256';
        const vBuf = Array.isArray(val) ? Buffer.from(val.map(b => (b < 0 ? b + 256 : b))) : Buffer.from(String(val), 'utf8');
        const kBuf = Array.isArray(key) ? Buffer.from(key.map(b => (b < 0 ? b + 256 : b))) : Buffer.from(String(key), 'utf8');
        return Array.from(crypto.createHmac(h, kBuf).update(vBuf).digest());
      },
      computeHmacSha256Signature: (val, key) => {
        const vBuf = Array.isArray(val) ? Buffer.from(val.map(b => (b < 0 ? b + 256 : b))) : Buffer.from(String(val), 'utf8');
        const kBuf = Array.isArray(key) ? Buffer.from(key.map(b => (b < 0 ? b + 256 : b))) : Buffer.from(String(key), 'utf8');
        return Array.from(crypto.createHmac('sha256', kBuf).update(vBuf).digest());
      },
      base64EncodeWebSafe: bytes => Buffer.from(Array.isArray(bytes) ? bytes.map(b => (b < 0 ? b + 256 : b)) : String(bytes)).toString('base64url'),
      base64DecodeWebSafe: str => Array.from(Buffer.from(String(str), 'base64url')),
      newBlob: bytes => ({ getDataAsString: () => Buffer.from(bytes.map(b => (b < 0 ? b + 256 : b))).toString('utf8') })
    },
    MailApp: mailApp,
    ScriptApp: {
      getService: () => ({ getUrl: () => 'https://script.google.com/macros/s/dep/exec' }),
      getProjectTriggers: () => { throw new Error('SCOPE_RESTRICTED_IN_WEBAPP'); }
    },
    MarkdownRenderer: {
      render: s => '<p>' + String(s || '') + '</p>',
      safeImageUrl: u => (typeof u === 'string' && u.startsWith('https://') ? u : '')
    },
    AiAssistant: {
      businessMessage: () => ({
        content: '### Resumo do período\nRecebimento confirmado de R$ 90,00 em 2 atendimentos.\n\n### Principal oportunidade de melhoria\nAumentar movimento na terça-feira.\n\n### Recomendações práticas\n- Divulgar agenda de terça\n- Confirmar clientes via WhatsApp'
      })
    }
  };

  vm.createContext(context);
  const gsFiles = [
    'Utils.gs', 'Cache.gs', 'Database.gs', 'Validation.gs', 'Security.gs',
    'Password.gs', 'AdminAudit.gs', 'AdminAuth.gs', 'CommercialPolicy.gs',
    'Reputation.gs', 'Reviews.gs', 'Payments.gs', 'ProfileService.gs',
    'ServiceAudience.gs', 'Rules.gs', 'Schedule.gs', 'Users.gs', 'Auth.gs', 'EmailService.gs', 'EmailTemplates.gs', 'Availability.gs',
    'Appointments.gs', 'AdEvents.gs', 'Advertising.gs', 'AiOperations.gs',
    'Analytics.gs', 'AnalyticsAI.gs', 'PlatformCommerce.gs', 'PlatformAdmin.gs',
    'PlatformAnalytics.gs', 'OperationalIntegrity.gs', 'PlatformDiagnostics.gs',
    'PlatformMaintenance.gs', 'Code.gs'
  ];
  for (const f of gsFiles) {
    vm.runInContext(readProjectFile(f), context, { filename: f });
  }
  vm.runInContext(extractScript('Components.html'), context, { filename: 'Components.html' });
  vm.runInContext(extractScript('ProPanel.html') + '\nthis.ProUI = ProUI;', context, { filename: 'ProPanel.html' });
  vm.runInContext(extractScript('Analytic.html'), context, { filename: 'Analytic.html' });
  vm.runInContext(`
    Password.hash = function(pw) { return 'pbkdf2-sha256$600000$00112233445566778899aabbccddeeff$' + Security.digest('pw:' + pw); };
    Password.verify = function(pw, stored) { return stored === Password.hash(pw); };
    this.exports = {
      DB, Utils, Auth, AdminAuth, Users, Rules, Schedule, Appointments, Payments, Reviews,
      Advertising, AiOperations, Analytics, AnalyticsAI, PlatformCommerce, PlatformAdmin,
      PlatformAnalytics, PlatformDiagnostics, UI, ProUI, AnalyticsUI,
      apiGetSessionBoot, apiGetAdminBoot, apiAdminRunMaintenance
    };
  `, context);

  context.exports.DB.ensureInitialized(true);
  return { w: context.exports, props, sheets };
}

test('Obsolete files and self-service ad endpoints are completely removed while historical schema stays intact', () => {
  assert.equal(fs.existsSync(path.join(__dirname, '..', 'CapacityHistory.gs')), false);
  const codeGs = readProjectFile('Code.gs');
  assert.equal(codeGs.includes('apiRequestAdvertising'), false);
  assert.equal(codeGs.includes('apiGetPublicVersion'), false);
  const clientServices = readProjectFile('ClientServices.html');
  assert.equal(clientServices.includes('requestAdvertising'), false);
  assert.equal(clientServices.includes('getPublicVersion'), false);
  // Historical CAPACITY_HISTORY sheet schema remains preserved in Database.gs
  assert.ok(readProjectFile('Database.gs').includes('CAPACITY_HISTORY'));
});

test('Superadmin unified campaign creation, default 3 modalities, WhatsApp redirect, and consolidated boots work end-to-end', () => {
  const { w, props } = createPlatformHarness();

  // Setup Superadmin
  const adminReg = registerVerified(w, {
    role: 'client', name: 'Super Admin', email: 'admin@plataforma.com', phone: '(84) 99999-0001',
    birth_date: '1985-05-10', state: 'RN', city: 'Natal', ibge_city_code: '2408102', password: 'adminpassword123'
  });
  const setup = w.AdminAuth.setup('admin@plataforma.com', adminReg.user.user_id);
  const step = Math.floor(Date.now() / 30000);
  w.AdminAuth.confirmSetup(w.AdminAuth.totp(setup.secret, step));
  const adminLogin = w.Auth.login({ email: 'admin@plataforma.com', password: 'adminpassword123' });
  const adminOtp = w.AdminAuth.login(adminLogin.authToken, w.AdminAuth.totp(setup.secret, step + 1));
  w.AdminAuth.reauth(adminLogin.authToken, adminOtp.admin_token, 'adminpassword123');

  // Configure commercial policy + platform commercial WhatsApp
  w.PlatformCommerce.run(adminLogin.authToken, adminOtp.admin_token, 'op_cfg_whatsapp_0001', 'settings', '', {
    ...w.PlatformCommerce.settings(),
    regular_amount_cents: 4990,
    platform_whatsapp: '(84) 98888-7777',
    pix_key: 'chave@plataforma.com'
  });
  assert.equal(w.PlatformCommerce.settings().platform_whatsapp, '+5584988887777');
  w.PlatformAdmin.activate_();

  // Activating Advertising with empty AD_PLANS automatically seeds the 3 standard modalities (7d R$19,99, 15d R$29,99, 30d R$39,99)
  w.Advertising.activate(adminLogin.authToken, adminOtp.admin_token);
  const plans = w.Advertising.plans();
  assert.equal(plans.length, 3);
  assert.deepEqual(
    JSON.parse(JSON.stringify(plans.map(p => [p.duration_days, p.price_cents]))),
    [[7, 1999], [15, 2999], [30, 3999]]
  );

  // Register and publish a professional
  const proReg = registerVerified(w, {
    role: 'professional', name: 'Rafael Barber', email: 'rafael@barber.com', phone: '(84) 99111-2222',
    birth_date: '1992-03-15', state: 'RN', city: 'Natal', ibge_city_code: '2408102',
    specialty: 'Degradê', address: 'Rua das Flores, 100', password: 'propassword123'
  });
  const proId = proReg.user.user_id;
  w.Rules.saveServices(proReg.authToken, [{ name: 'Corte Masculino', duration: 30, price: '45,00', enabled: true }]);

  // Before approval/payment, Superadmin cannot activate campaign for ineligible pro
  assert.throws(
    () => w.PlatformCommerce.run(adminLogin.authToken, adminOtp.admin_token, 'op_ad_ineligible_001', 'ad_create_direct', proId, {
      plan_id: 'adplan_7d', method: 'pix', paid_date: w.Utils.todayStr(), start_date: w.Utils.todayStr()
    }),
    err => err.code === 'NOT_ELIGIBLE'
  );

  // Approve and confirm subscription payment
  const today = w.Utils.todayStr();
  w.PlatformCommerce.run(adminLogin.authToken, adminOtp.admin_token, 'op_pro_approve_0001', 'approve', proId, {});
  w.PlatformCommerce.run(adminLogin.authToken, adminOtp.admin_token, 'op_pro_subpay_00001', 'confirm_payment', proId, {
    amount_cents: 4990, method: 'pix', modality: 'period', start_date: today, end_date: w.Utils.addDays(today, 29)
  });

  // Superadmin creates & activates 15-day campaign in ONE idempotent step
  const campPayload = {
    plan_id: 'adplan_15d',
    amount_cents: 2999,
    method: 'pix',
    paid_date: today,
    start_date: today,
    reference: 'PIX-IMPULSO-15D'
  };
  const created = w.PlatformCommerce.run(adminLogin.authToken, adminOtp.admin_token, 'op_ad_create_15d_001', 'ad_create_direct', proId, campPayload);
  assert.equal(created.status, 'active');
  assert.equal(created.end_date, w.Utils.addDays(today, 14));

  // Replay of same operationId does NOT duplicate receipt in PLATFORM_PAYMENTS or campaign in AD_CAMPAIGNS
  const replayed = w.PlatformCommerce.run(adminLogin.authToken, adminOtp.admin_token, 'op_ad_create_15d_001', 'ad_create_direct', proId, campPayload);
  assert.equal(replayed.campaign_id, created.campaign_id);
  assert.equal(w.DB.readAll('PLATFORM_PAYMENTS').filter(p => p.product_type === 'advertising').length, 1);
  assert.equal(w.DB.readAll('AD_CAMPAIGNS').filter(c => c.user_id === proId).length, 1);

  // Consolidated Professional Boot (apiGetAdminBoot) delivers dashboard + todayAgenda + scheduleConfig + advertising in 1 RPC!
  const adminBootRes = w.apiGetAdminBoot(proReg.authToken);
  assert.equal(adminBootRes.ok, true);
  assert.ok(adminBootRes.data.todayAgenda);
  assert.ok(Array.isArray(adminBootRes.data.scheduleConfig.services));
  assert.equal(adminBootRes.data.advertising.whatsapp_status, 'valid');
  assert.equal(adminBootRes.data.advertising.state, 'active');
  assert.equal(adminBootRes.data.advertising.can_contract, false);
  assert.equal(adminBootRes.data.advertising.active_campaign.days_remaining, 15);

  // Render professional "Impulsione seu perfil" UI -> shows compact active summary + WhatsApp link, zero internal forms!
  const adHtml = w.ProUI.renderContent({
    adminTab: 'advertising',
    adminHasData: true,
    advertising: adminBootRes.data.advertising
  });
  assert.match(adHtml, /Impulsione seu perfil/);
  assert.match(adHtml, /Impulsionamento ativo/);
  assert.match(adHtml, /15 dias/);
  assert.equal(adHtml.includes('wa.me'), false); // active campaign: summary only, no contracting button
  assert.equal(adHtml.includes('Impulsionar meu perfil'), false);
  assert.equal(adHtml.includes('data-action="request-ad"'), false);

  // Consolidated Client Boot (apiGetSessionBoot) delivers user + bookings + reviewSummary + personalized catalog in 1 RPC!
  const clientReg = registerVerified(w, {
    role: 'client', name: 'Lucas Cliente', email: 'lucas@cliente.com', phone: '(84) 99333-4444',
    birth_date: '1998-11-20', state: 'RN', city: 'Natal', ibge_city_code: '2408102', password: 'clientpassword123'
  });
  const sessBoot = w.apiGetSessionBoot(clientReg.authToken, '', 'visitor_abcd1234efgh5678');
  assert.equal(sessBoot.ok, true);
  assert.equal(sessBoot.data.user.name, 'Lucas Cliente');
  assert.equal(sessBoot.data.reviewSummary.pending, 0);
  assert.equal(sessBoot.data.reviewSummary.history, 0);
  assert.equal(Array.isArray(sessBoot.data.catalog), true);
  assert.ok(sessBoot.data.catalog[0].sponsored);

  // Simplified Analytics: strictly counts confirmed received payments, never future scheduled appointments
  const svcId = adminBootRes.data.scheduleConfig.services[0].id;
  // 1 future scheduled appointment on Monday (must NOT enter Valor Recebido!)
  w.Appointments.createAppointment(clientReg.authToken, {
    request_id: 'req_future_appt_0001', slug: proReg.user.slug, service_id: svcId,
    expected_price: 45, date: w.Utils.addDays(today, 3), start_time: '10:00'
  });
  // 1 completed appointment today with recorded receipt of R$ 50,00
  const pastApptId = 'apt_done_today_1';
  w.DB.appendRows('APPOINTMENTS', [{
    appointment_id: pastApptId, user_id: proId, client_user_id: clientReg.user.user_id,
    customer_name: 'Lucas Cliente', customer_phone: '+5584993334444',
    service_id: svcId, service_name: 'Corte Masculino', service_price: '45',
    appointment_date: today, start_time: '08:00', end_time: '08:30',
    status: 'completed', completed_at: w.Utils.nowIso(), created_at: w.Utils.nowIso(), updated_at: w.Utils.nowIso()
  }]);
  w.Payments.record(proReg.authToken, {
    appointment_id: pastApptId, state: 'paid', amount: '50,00', method: 'pix', date: today
  });

  const proAnalytics = w.Analytics.get(proReg.authToken, { period: 'month' });
  assert.equal(proAnalytics.metrics.completed, 1);
  assert.equal(proAnalytics.metrics.received.value, 5000); // Strictly R$ 50,00 received, zero future!
  assert.equal(proAnalytics.metrics.ticket, 5000);
  assert.equal(proAnalytics.metrics.occupancy, undefined); // Obsolete heatmap removed

  const aiInsight = w.AnalyticsAI.ask(proReg.authToken, { filters: { period: 'month' }, recommend: true });
  assert.match(aiInsight.reply, /Resumo do período/);
  assert.match(aiInsight.reply, /Principal oportunidade/);
  assert.match(aiInsight.reply, /Recomendações práticas/);

  // Superadmin Executive Analytics strictly separates platform revenue (4990 + 2999 = 7989) from haircut payment (5000)
  const platAnalytics = w.PlatformAnalytics.get({ start: today.slice(0, 7) + '-01', end: today });
  assert.equal(platAnalytics.executive.monthly_revenue_cents, 4990 + 2999);
  assert.equal(platAnalytics.executive.advertising_revenue_cents, 2999);
  assert.equal(platAnalytics.executive.paying_professionals, 1);
  assert.equal(platAnalytics.executive.published_professionals, 1);

  // Diagnostics & AI stale configuration error cleanup + Manual consolidation
  props.set('PROXY_IA_URL', 'https://api.openai.com/v1/chat/completions');
  props.set('PROXY_IA_KEY', 'sk-test');
  props.set('PROXY_IA_MODEL', 'gpt-4o-mini');
  w.AiOperations.noteConfigurationError();
  assert.ok(w.AiOperations.health().configuration_error_at);
  // Successful AI call clears stale AI_CONFIG_ERROR_AT automatically!
  w.AiOperations.after('', null, 0);
  assert.equal(w.AiOperations.health().configuration_error_at, null);

  // Record an AI usage batch and verify Diagnostics flags pending consolidation -> then consolidate manually!
  w.AiOperations.record({ operation: 'attendance', professional_id: proId, first: true }, 'gpt-4o-mini', 120, 200, { prompt_tokens: 100, completion_tokens: 40 }, null);
  const diagBefore = w.PlatformDiagnostics.inspect();
  assert.equal(diagBefore.health_areas.length, 6);
  assert.equal(diagBefore.pending_ai_batches, 1);
  assert.equal(diagBefore.health_areas.find(a => a.key === 'maintenance').status, 'warn');
  assert.equal(diagBefore.trigger_inspection_status, 'unverifiable_webapp');

  w.AdminAuth.reauth(adminLogin.authToken, adminOtp.admin_token, 'adminpassword123');
  const diagAfterRes = w.apiAdminRunMaintenance(adminLogin.authToken, adminOtp.admin_token);
  assert.equal(diagAfterRes.ok, true);
  assert.equal(diagAfterRes.data.pending_ai_batches, 0);
  assert.equal(diagAfterRes.data.health_areas.find(a => a.key === 'maintenance').status, 'ok');
});

test('Api.withButtonLoading applies immediate loading state, blocks duplicate clicks, preserves width, and always restores on error', async () => {
  const clientSrc = extractScript('ClientServices.html');
  const context = {
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    document: { documentElement: { setAttribute() {} } },
    window: { __BOOT__: {} },
    performance: { now: () => 0 },
    crypto: { randomUUID: () => '12345678-1234-4123-8123-1234567890ab' },
    Map, Date, Math, Error, Promise, console
  };
  vm.createContext(context);
  vm.runInContext(TRANSPORT + '\n' + clientSrc + '\nthis.Api = Api;', context);

  const classes = new Set();
  const attrs = new Map();
  const btn = {
    disabled: false,
    textContent: 'Salvar horários',
    isConnected: true,
    dataset: {},
    style: { minWidth: '' },
    getBoundingClientRect: () => ({ width: 142.4 }),
    setAttribute: (k, v) => attrs.set(k, v),
    removeAttribute: k => attrs.delete(k),
    classList: {
      add: c => classes.add(c),
      remove: c => classes.delete(c)
    }
  };

  let executions = 0;
  let releaseTask;
  const pendingPromise = context.Api.withButtonLoading(btn, 'Salvando…', () => new Promise((_resolve, reject) => {
    executions++;
    releaseTask = reject;
  }));

  // Immediate synchronous feedback (< 1ms)
  assert.equal(btn.disabled, true);
  assert.equal(btn.textContent, 'Salvando…');
  assert.equal(btn.style.minWidth, '143px');
  assert.equal(attrs.get('aria-busy'), 'true');
  assert.equal(classes.has('is-processing'), true);

  // Duplicate click while in flight is ignored
  await context.Api.withButtonLoading(btn, 'Salvando…', () => { executions++; });
  assert.equal(executions, 1);

  // Failure restores original state in finally
  releaseTask(new Error('NETWORK_TIMEOUT'));
  await assert.rejects(() => pendingPromise, /NETWORK_TIMEOUT/);
  assert.equal(btn.disabled, false);
  assert.equal(btn.textContent, 'Salvar horários');
  assert.equal(btn.style.minWidth, '');
  assert.equal(attrs.has('aria-busy'), false);
  assert.equal(classes.has('is-processing'), false);
});

test('SuperadminClient renders unified campaign creation form, platform_whatsapp field, executive KPIs, and 6 health cards', () => {
  const source = extractScript('SuperadminClient.html')
    .replace('return {navigate};', 'return {navigate, renderTab, renderDiagnostics, state};');
  const root = { dataset: {}, className: '', innerHTML: '', querySelector: () => null, querySelectorAll: () => [] };
  const context = {
    URL, Intl, Map, Set, Date, Math, Number, String, Array, Object, JSON, Error, Promise,
    crypto: { randomUUID: () => '12345678-1234-4123-8123-1234567890ab' },
    performance: { now: () => 0 },
    requestAnimationFrame: fn => fn(),
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    localStorage: { getItem: () => 'light', setItem() {} },
    MarkdownRenderer: { render: s => s, safeImageUrl: () => '' },
    document: {
      documentElement: { dataset: {}, style: { setProperty() {} } },
      getElementById: id => (id === 'superadmin-app' ? root : null),
      querySelectorAll: () => [],
      addEventListener() {},
      activeElement: null
    },
    window: { addEventListener() {}, scrollY: 0, scrollTo() {}, innerHeight: 800 },
    history: { pushState() {} }
  };
  vm.createContext(context);
  vm.runInContext(TRANSPORT + '\n' + source + '\nthis.SA = SuperadminUI;', context);

  const adHtml = context.SA.renderTab('advertising', {
    master_enabled: true,
    commercial_active: true,
    serving_enabled: true,
    plans: [{ id: 'adplan_7d', name: 'Impulso 7 dias', duration_days: 7, price_cents: 1999, enabled: true, configuration_error: false }],
    professionals: [{ user_id: 'pro_1', name: 'Rafael Barber', published: true }],
    items: []
  });
  assert.ok(adHtml.includes('id="sa-ad-create-form"'));
  assert.ok(adHtml.includes('Confirmar pagamento e ativar campanha'));

  const settingsHtml = context.SA.renderTab('settings', {
    platform_whatsapp: '+5584988887777',
    commercial_active: true,
    advertising_active: true,
    app_identity: { release_id: 'agendar-corte-2026.12.11-r3', environment_label: 'Produção (padrão)' }
  });
  assert.ok(settingsHtml.includes('name="platform_whatsapp"'));
  assert.ok(settingsHtml.includes('Produção (padrão)'));
  assert.ok(settingsHtml.includes('data-action="run-maintenance"'));

  const insightsHtml = context.SA.renderTab('insights', {
    executive: {
      monthly_revenue_cents: 14970,
      paying_professionals: 3,
      published_professionals: 3,
      pending_approvals: 1,
      expiring_soon: 0,
      advertising_revenue_cents: 2999,
      ai_calls: 12,
      ai_estimated_cost_cents: 15
    },
    monthly: []
  });
  assert.ok(insightsHtml.includes('Receita mensal da plataforma'));
  assert.ok(insightsHtml.includes('<details class="sa-panel sa-details"><summary>Indicadores secundários'));

  const diagHtml = context.SA.renderDiagnostics({
    release_id: 'agendar-corte-2026.12.11-r3',
    schema_version: 'db_init_v22',
    storage_status: 'available',
    health_areas: [
      { key: 'database', title: 'Banco de dados', status: 'ok', status_label: 'Normal', summary: 'Planilha acessível.' },
      { key: 'security', title: 'Segurança e integridade', status: 'ok', status_label: 'Normal', summary: 'Íntegro.' },
      { key: 'ai', title: 'Inteligência artificial', status: 'ok', status_label: 'Normal', summary: 'Operando.' },
      { key: 'advertising', title: 'Publicidade', status: 'ok', status_label: 'Normal', summary: 'Ativa.' },
      { key: 'maintenance', title: 'Manutenção', status: 'warn', status_label: 'Atenção necessária', summary: '4 lotes aguardando.' },
      { key: 'operations', title: 'Operações pendentes', status: 'ok', status_label: 'Normal', summary: 'Nenhuma.' }
    ],
    pending_operations: 0
  });
  assert.ok(diagHtml.includes('Atenção necessária'));
  assert.ok(diagHtml.includes('<summary>Detalhes técnicos</summary>'));
});
