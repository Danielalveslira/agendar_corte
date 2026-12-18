const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const { registerVerified, mailApp } = require('./helpers/auth');

function loadBackendHarness() {
  const propsStore = {
    AUTH_HMAC_SECRET: 'test-hmac-secret-key-0123456789abcdef',
    AD_EVENT_SECRET: 'test-ad-secret-key-0123456789abcdef',
    COMMERCIAL_POLICY_ACTIVE: 'true'
  };
  const cacheStore = new Map();
  const sheets = {};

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

  let uuidSeq = 0;
  const context = {
    console,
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
        getId: () => 'sheet_reg_test',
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
        uuidSeq++;
        const hex = uuidSeq.toString(16).padStart(8, '0');
        return `${hex}-1234-4000-8000-${String(uuidSeq).padStart(12, '0')}`;
      },
      formatDate: (dt, _tz, fmt) => {
        const d = dt instanceof Date ? dt : new Date(dt);
        const iso = d.toISOString();
        if (fmt === 'yyyy-MM-dd') return '2026-12-11';
        if (fmt === 'HH:mm') return '13:30';
        return iso.slice(0, 19);
      },
      computeDigest: (_alg, input) => Array.from(crypto.createHash('sha256').update(Buffer.isBuffer(input) ? input : String(input), 'utf8').digest()),
      computeHmacSha256Signature: (val, key) => Array.from(crypto.createHmac('sha256', Buffer.isBuffer(key) ? key : String(key)).update(Buffer.isBuffer(val) ? val : String(val), 'utf8').digest()),
      computeHmacSignature: (_alg, valueBytes, keyBytes) => {
        const vBuf = Buffer.isBuffer(valueBytes) ? valueBytes : Buffer.from(valueBytes.map(b => b & 0xff));
        const kBuf = Buffer.isBuffer(keyBytes) ? keyBytes : Buffer.from(keyBytes.map(b => b & 0xff));
        return Array.from(crypto.createHmac('sha256', kBuf).update(vBuf).digest());
      },
      base64EncodeWebSafe: input => {
        const buf = Array.isArray(input) ? Buffer.from(input.map(b => b & 0xff)) : Buffer.from(String(input), 'utf8');
        return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_');
      },
      base64DecodeWebSafe: str => {
        const b64 = String(str).replace(/-/g, '+').replace(/_/g, '/');
        return Array.from(Buffer.from(b64, 'base64'));
      },
      newBlob: bytes => ({
        getBytes: () => Array.from(Buffer.isBuffer(bytes) ? bytes : Buffer.from(String(bytes), 'utf8')),
        getDataAsString: () => Buffer.from(bytes.map(b => b & 0xff)).toString('utf8')
      })
    },
    MailApp: mailApp,
    ScriptApp: { getService: () => ({ getUrl: () => 'https://script.google.com/macros/s/test/exec' }) }
  };

  vm.createContext(context);
  const files = [
    'Utils.gs', 'Cache.gs', 'Database.gs', 'Validation.gs', 'Security.gs',
    'Password.gs', 'CommercialPolicy.gs', 'Reputation.gs', 'ProfileService.gs',
    'Schedule.gs', 'Users.gs', 'Auth.gs', 'EmailService.gs', 'EmailTemplates.gs',
    'PlatformCommerce.gs', 'PlatformAdmin.gs', 'AdEvents.gs', 'Advertising.gs', 'PlatformAnalytics.gs'
  ];
  for (const file of files) {
    const code = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
    vm.runInContext(code, context, { filename: file });
  }
  vm.runInContext(
    'this.DB=DB;this.Utils=Utils;this.Validation=Validation;this.Password=Password;this.Users=Users;this.Auth=Auth;this.ProfileService=ProfileService;this.PlatformAdmin=PlatformAdmin;this.PlatformAnalytics=PlatformAnalytics;',
    context
  );
  // Fast PBKDF2 stub ONLY inside unit test VM so 10 registrations run in <50ms while verifying hash format;
  // Password.gs itself keeps 600,000 iterations untouched in production!
  vm.runInContext(`
    Password.hash = function(pw) { return 'pbkdf2-sha256$600000$00112233445566778899aabbccddeeff$' + Security.digest('pw:' + pw); };
    Password.verify = function(pw, stored) { return stored === Password.hash(pw); };
  `, context);

  context.DB.ensureInitialized(true);
  return { context, sheets, propsStore, cacheStore };
}

test('Utils.calculateAge and Validation.validateBirthDate handle leap years, invalid dates, and future dates', () => {
  const { context } = loadBackendHarness();
  const { Utils, Validation } = context;

  assert.equal(Utils.calculateAge('2000-02-29', '2024-02-28'), 23);
  assert.equal(Utils.calculateAge('2000-02-29', '2024-02-29'), 24);
  assert.equal(Utils.calculateAge('2000-02-29', '2025-02-28'), 24);
  assert.equal(Utils.calculateAge('2000-02-29', '2025-03-01'), 25);
  assert.equal(Utils.calculateAge('2025-02-29', '2026-12-11'), null); // Non-leap year Feb 29
  assert.equal(Utils.calculateAge('2026-04-31', '2026-12-11'), null); // April 31 does not exist
  assert.equal(Utils.calculateAge('2027-01-01', '2026-12-11'), null); // Future date

  assert.equal(Validation.validateBirthDate('29/02/2024', false), '2024-02-29');
  assert.throws(() => Validation.validateBirthDate('2025-02-29', false), err => err.code === 'INVALID_DATE');
  assert.throws(() => Validation.validateBirthDate('2026-12-12', false), err => err.code === 'FUTURE_BIRTH_DATE');
  assert.throws(() => Validation.validateBirthDate('1880-01-01', false), err => err.code === 'INVALID_BIRTH_DATE');
});

test('Client & Professional registration, privilege escalation defense, duplicate email, legacy accounts, and LGPD privacy', () => {
  const { context, sheets } = loadBackendHarness();
  const { Auth, Users, ProfileService, PlatformAdmin, PlatformAnalytics, DB } = context;

  // Schema migration preserves column indices and appends birth_date & ibge_city_code at the end (cols 40 and 41)
  const headers = sheets.USERS._data[0];
  assert.equal(headers.indexOf('city'), 27);
  assert.equal(headers.indexOf('state'), 28);
  assert.equal(headers[headers.length - 4], 'birth_date');
  assert.equal(headers[headers.length - 3], 'ibge_city_code');
  assert.equal(headers[headers.length - 2], 'email_verified');
  assert.equal(headers[headers.length - 1], 'tv_config_json');

  // 1. Privilege escalation via role manipulation is strictly rejected
  assert.throws(
    () => Auth.register({
      role: 'superadmin',
      name: 'Attacker',
      email: 'attacker@example.com',
      phone: '(84) 99999-1111',
      birth_date: '1995-05-10',
      state: 'RN',
      city: 'Natal',
      ibge_city_code: '2408102',
      password: 'strongpassword123'
    }),
    err => err.code === 'FORBIDDEN_ROLE'
  );

  // 2. Client registration strips professional fields and injected privileges
  const clientRes = registerVerified(context, {
    role: 'client',
    name: '  Maria   José   Sant\'Ana  ',
    email: 'MARIA@Example.com ',
    phone: '(84) 99888-7766',
    birth_date: '1998-06-15',
    state: 'rn',
    city: 'Natal',
    ibge_city_code: '2408102',
    specialty: 'Should Be Stripped',
    address: 'Should Be Stripped',
    platform_role: 'superadmin',
    approval_status: 'approved',
    password: 'senhasegura123'
  });

  assert.equal(clientRes.user.role, 'client');
  assert.equal(clientRes.user.name, "Maria José Sant'Ana");
  assert.equal(clientRes.user.email, 'maria@example.com');
  assert.equal(clientRes.user.phone.replace(/^'/, ''), '+5584998887766');
  assert.equal(clientRes.user.birth_date, '1998-06-15');
  assert.equal(clientRes.user.age, 28);
  assert.equal(clientRes.user.state, 'RN');
  assert.equal(clientRes.user.city, 'Natal');
  assert.equal(clientRes.user.ibge_city_code, '2408102');

  const storedClient = Users.findById(clientRes.user.user_id, true);
  assert.equal(storedClient.specialty, '');
  assert.equal(storedClient.address, '');
  assert.equal(storedClient.platform_role, '');

  // 3. Duplicate email is blocked in the backend but answers exactly like a new registration (no account enumeration)
  const usersBefore = DB.readAll('USERS').length;
  const duplicate = Auth.register({
    role: 'client',
    name: 'Outra Maria',
    email: 'maria@example.com',
    phone: '(84) 99111-2222',
    birth_date: '1995-01-01',
    state: 'RN',
    city: 'Natal',
    password: 'senhasegura123'
  });
  assert.equal(duplicate.verification_required, true);
  assert.equal(Object.prototype.hasOwnProperty.call(duplicate, 'authToken'), false);
  assert.equal(DB.readAll('USERS').length, usersBefore);

  // 4. IBGE code mismatch with UF is rejected
  assert.throws(
    () => Auth.register({
      role: 'client',
      name: 'Teste UF',
      email: 'uf@example.com',
      phone: '(84) 99111-2222',
      birth_date: '1995-01-01',
      state: 'RN',
      city: 'Natal',
      ibge_city_code: '3550308', // SP code with RN state!
      password: 'senhasegura123'
    }),
    err => err.code === 'INVALID_IBGE_CODE'
  );

  // 5. Professional registration stores specialty, location, pending approval, and default hours
  const proRes = registerVerified(context, {
    role: 'professional',
    name: 'Carlos Barbeiro',
    email: 'carlos@barbearia.com',
    phone: '(84) 3222-4455', // Landline 8-digit phone supported
    birth_date: '1990-03-20',
    state: 'RN',
    city: 'Parnamirim',
    ibge_city_code: '2403251',
    specialty: 'Cortes Clássicos e Barba',
    address: 'Av. Brigadeiro Everaldo Breves, 200',
    password: 'senhaparaopro123'
  });

  assert.equal(proRes.user.role, 'professional');
  assert.equal(proRes.user.phone.replace(/^'/, ''), '+558432224455');
  assert.equal(proRes.user.city, 'Parnamirim');
  assert.equal(proRes.user.state, 'RN');
  assert.equal(proRes.user.birth_date, '1990-03-20');
  const storedPro = Users.findById(proRes.user.user_id, true);
  assert.equal(storedPro.approval_status, 'pending');
  assert.equal(DB.readAll('BUSINESS_HOURS').filter(h => h.user_id === storedPro.user_id).length, 7);

  // 6. Privacy (LGPD): Public & Catalog views and Superadmin list NEVER expose birth_date
  const pubView = Users.toPublicView(storedPro, { average: null, count: 0, services: [], categories: {} });
  const catView = Users.toCatalogView(storedPro, { average: null, count: 0, services: [], categories: {} });
  assert.equal(Object.prototype.hasOwnProperty.call(pubView, 'birth_date'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(pubView, 'age'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(catView, 'birth_date'), false);

  const adminPeople = PlatformAdmin.people({ state: 'RN', city: 'parnamirim' });
  assert.equal(adminPeople.total, 1);
  assert.equal(adminPeople.items[0].user_id, storedPro.user_id);
  assert.equal(Object.prototype.hasOwnProperty.call(adminPeople.items[0], 'birth_date'), false);

  // Analytics computes age brackets dynamically without exposing birth_date
  const analytics = PlatformAnalytics.get({ start: '2026-12-01', end: '2026-12-11' });
  assert.equal(JSON.stringify(analytics).includes('1998-06-15'), false);
  assert.equal(JSON.stringify(analytics).includes('1990-03-20'), false);
  const b2534 = analytics.demographics.age_brackets.find(b => b.key === '25_34');
  const b3544 = analytics.demographics.age_brackets.find(b => b.key === '35_44');
  assert.equal(b2534.clients, 1);
  assert.equal(b3544.professionals, 1);

  // 7. Legacy client account with empty birth_date/city/state logs in and completes profile later
  DB.appendRows('USERS', [{
    user_id: 'usr_legacy_cli',
    name: 'Cliente Antigo',
    email: 'antigo@example.com',
    phone: '84988881111',
    password_hash: context.Password.hash('senhaantiga123'),
    status: 'active',
    created_at: '2026-01-10T10:00:00',
    updated_at: '2026-01-10T10:00:00',
    role: 'client',
    profile_version: '0',
    commercial_hold: 'false'
  }]);
  const legacyLogin = Auth.login({ email: 'antigo@example.com', password: 'senhaantiga123' });
  assert.equal(legacyLogin.user.birth_date, '');
  assert.equal(legacyLogin.user.city, '');

  const completed = ProfileService.saveClient(legacyLogin.authToken, {
    profile_version: legacyLogin.user.profile_version,
    name: 'Cliente Antigo Atualizado',
    phone: '(84) 98888-1111',
    birth_date: '1985-11-05',
    state: 'CE',
    city: 'Fortaleza',
    ibge_city_code: '2304400'
  });
  assert.equal(completed.city, 'Fortaleza');
  assert.equal(completed.state, 'CE');
  assert.equal(completed.age, 41);
});

test('Frontend ClientServices IBGE lookup caches per UF, normalizes accents, deduplicates calls, and falls back offline; UI hides pro fields for clients', async () => {
  const storage = new Map();
  let fetchCalls = 0;
  let shouldFailFetch = false;

  const clientCtx = {
    console: { debug() {}, warn() {}, error() {} },
    window: {},
    document: { documentElement: { setAttribute() {} } },
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    localStorage: {
      getItem: k => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: k => storage.delete(k)
    },
    performance: { now: () => 0 },
    AbortController,
    setTimeout,
    clearTimeout,
    fetch: async url => {
      fetchCalls++;
      if (shouldFailFetch) throw new Error('Network offline');
      assert.match(url, /servicodados\.ibge\.gov\.br\/api\/v1\/localidades\/estados\/RN\/municipios/);
      return {
        ok: true,
        json: async () => [
          { id: 2408102, nome: 'Natal' },
          { id: 2412005, nome: 'São Gonçalo do Amarante' },
          { id: 2408003, nome: 'Mossoró' }
        ]
      };
    },
    MarkdownRenderer: { render: s => s, safeImageUrl: u => u },
    Date, Math, Number, String, Boolean, Array, Object, RegExp, JSON, Error, Map, Set, Promise, encodeURIComponent
  };
  vm.createContext(clientCtx);
  const csCode = fs.readFileSync(path.join(__dirname, '..', 'ClientServices.html'), 'utf8').replace(/<\/?script[^>]*>/gi, '');
  const compCode = fs.readFileSync(path.join(__dirname, '..', 'Components.html'), 'utf8').replace(/<\/?script[^>]*>/gi, '');
  vm.runInContext(csCode + '\nthis.Api = Api;', clientCtx);
  vm.runInContext(compCode + '\nthis.UI = UI;', clientCtx);
  // cadastro/confirmação/recuperação vivem no módulo "account" (carregado sob demanda na PWA; no teste, já registrado)
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'ComponentsAccount.html'), 'utf8').replace(/<\/?script[^>]*>/gi, ''), clientCtx);

  // Deduplicates concurrent IBGE requests and caches result
  const [r1, r2] = await Promise.all([
    clientCtx.Api.getCitiesByState('RN'),
    clientCtx.Api.getCitiesByState('RN')
  ]);
  assert.equal(fetchCalls, 1);
  assert.equal(r1.fallback, false);
  assert.equal(r2.cities.length, 3);
  assert.ok(storage.has('agenda_ibge_uf_RN_v1'));

  // Accent-insensitive filtering and matching
  const filtered = clientCtx.Api.filterCities(r1.cities, 'sao goncalo');
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].name, 'São Gonçalo do Amarante');
  assert.equal(clientCtx.Api.matchCity(r1.cities, 'MOSSORO').id, '2408003');

  // Offline contingency fallback
  shouldFailFetch = true;
  const offlineRes = await clientCtx.Api.getCitiesByState('PB');
  assert.equal(offlineRes.fallback, true);
  assert.equal(offlineRes.cities.length, 0);

  // UI.renderAuthModal('register') renders role selector at top and hides/disables professional fields by default (client)
  const clientModalHtml = clientCtx.UI.renderAuthModal('register', { today: '2026-12-11', role: 'client' });
  assert.ok(clientModalHtml.indexOf('role="radiogroup"') < clientModalHtml.indexOf('name="name"'));
  assert.match(clientModalHtml, /name="specialty"[^>]*disabled/);
  assert.match(clientModalHtml, /name="address"[^>]*disabled/);

  const proModalHtml = clientCtx.UI.renderAuthModal('register', { today: '2026-12-11', role: 'professional' });
  assert.doesNotMatch(proModalHtml, /name="specialty"[^>]*disabled/);
  assert.match(proModalHtml, /aprovação administrativa/i);
});
