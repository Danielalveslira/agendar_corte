/**
 * Minimal Apps Script world for the commercial backend tests (Fase 4, Frente B).
 * It deliberately avoids Auth.register so that these tests do not depend on the registration flow:
 * accounts are inserted straight into the sheets and the Superadmin guard is stubbed.
 */
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');

const ROOT = path.join(__dirname, '..', '..');

function makeSheet(name, headers, hooks) {
  const data = [headers.slice()];
  return {
    _data: data,
    getLastRow: () => data.length,
    getLastColumn: () => (data[0] ? data[0].length : 0),
    getMaxRows: () => Math.max(100, data.length + 10),
    getMaxColumns: () => Math.max(50, (data[0] ? data[0].length : 0) + 5),
    insertRowsAfter() {}, insertColumnsAfter() {}, setFrozenRows() {},
    getDataRange: () => ({ getValues: () => data.map(r => r.slice()) }),
    getRange: (r, c, numRows = 1, numCols = 1) => ({
      setNumberFormat() {},
      getValues: () => {
        const out = [];
        for (let i = 0; i < numRows; i++) {
          const row = data[r - 1 + i] || [];
          const slice = [];
          for (let j = 0; j < numCols; j++) slice.push(row[c - 1 + j] === undefined ? '' : row[c - 1 + j]);
          out.push(slice);
        }
        return out;
      },
      setValues: vals => {
        if (hooks.failWrite && hooks.failWrite(name, vals)) throw new Error('SIMULATED_WRITE_FAILURE_' + name);
        for (let i = 0; i < numRows; i++) {
          if (!data[r - 1 + i]) data[r - 1 + i] = [];
          for (let j = 0; j < numCols; j++) data[r - 1 + i][c - 1 + j] = vals[i][j];
        }
      }
    }),
    deleteRow: n => { data.splice(n - 1, 1); },
    deleteRows: (n, count) => { data.splice(n - 1, count); }
  };
}

function createBackendWorld(options = {}) {
  const propsStore = Object.assign({
    AUTH_HMAC_SECRET: 'backend-hmac-secret-0123456789abcdef',
    AD_EVENT_SECRET: 'backend-ad-secret-0123456789abcdef',
    COMMERCIAL_POLICY_ACTIVE: 'true'
  }, options.props || {});
  const cacheStore = new Map();
  const sheets = {};
  const hooks = { failWrite: null };
  const state = { today: options.today || '2026-12-11', uuid: 0, flushes: 0, propGets: 0, propGetAll: 0, propSets: 0, mails: [], mailQuota: 100, triggers: [] };
  const lockSpans = [];
  let activeSpan = null;
  let dbRef = null;

  const pad = n => String(n).padStart(2, '0');
  const context = {
    console: { info() {}, warn() {}, error() {}, debug() {} },
    Date, Math, Number, String, Boolean, Array, Object, RegExp, JSON, Error, Map, Set, Promise,
    parseInt, parseFloat, isNaN, isFinite, encodeURIComponent, decodeURIComponent,
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: k => { state.propGets++; return Object.prototype.hasOwnProperty.call(propsStore, k) ? propsStore[k] : null; },
        setProperty: (k, v) => { state.propSets++; propsStore[k] = String(v); },
        setProperties: obj => { Object.entries(obj).forEach(([k, v]) => { propsStore[k] = String(v); }); },
        deleteProperty: k => { delete propsStore[k]; },
        getProperties: () => { state.propGetAll++; return { ...propsStore }; }
      })
    },
    CacheService: {
      getScriptCache: () => ({
        get: k => (cacheStore.has(k) ? cacheStore.get(k) : null),
        getAll: keys => { const out = {}; keys.forEach(k => { if (cacheStore.has(k)) out[k] = cacheStore.get(k); }); return out; },
        put: (k, v) => { cacheStore.set(k, String(v)); },
        putAll: obj => { Object.entries(obj).forEach(([k, v]) => cacheStore.set(k, String(v))); },
        remove: k => { cacheStore.delete(k); },
        removeAll: keys => { keys.forEach(k => cacheStore.delete(k)); }
      })
    },
    LockService: {
      getScriptLock: () => ({
        tryLock: () => { activeSpan = { flushes: state.flushes, propGets: state.propGets, propGetAll: state.propGetAll, propSets: state.propSets, reads: dbRef ? dbRef.readCount() : 0, writes: dbRef ? dbRef.writeCount() : 0 }; return true; },
        releaseLock: () => {
          if (!activeSpan) return;
          lockSpans.push({ flushes: state.flushes - activeSpan.flushes, propGets: state.propGets - activeSpan.propGets, propGetAll: state.propGetAll - activeSpan.propGetAll,
            propSets: state.propSets - activeSpan.propSets, reads: dbRef.readCount() - activeSpan.reads, writes: dbRef.writeCount() - activeSpan.writes });
          activeSpan = null;
        }
      })
    },
    SpreadsheetApp: {
      flush() { state.flushes++; },
      getActiveSpreadsheet: () => ({
        getId: () => 'sheet_backend_1',
        getSheetByName: n => sheets[n] || null,
        insertSheet: n => { sheets[n] = makeSheet(n, [], hooks); return sheets[n]; }
      })
    },
    MailApp: {
      sendEmail(msg) { if (state.mailFail) throw new Error('MAIL_DOWN'); state.mails.push(msg); state.mailQuota--; },
      getRemainingDailyQuota: () => state.mailQuota
    },
    ScriptApp: {
      getService: () => ({ getUrl: () => 'https://script.google.com/macros/s/backend/exec' }),
      getProjectTriggers: () => state.triggers.map(handler => ({ getHandlerFunction: () => handler })),
      newTrigger() { throw new Error('TRIGGER_INSTALL_FORBIDDEN_IN_TESTS'); }
    },
    Utilities: {
      Charset: { UTF_8: 'UTF-8' },
      DigestAlgorithm: { SHA_256: 'SHA_256' },
      MacAlgorithm: { HMAC_SHA_256: 'HMAC_SHA_256', HMAC_SHA_1: 'HMAC_SHA_1' },
      getUuid: () => { state.uuid++; const hex = state.uuid.toString(16).padStart(8, '0'); return `${hex}-2222-4333-8444-${String(state.uuid).padStart(12, '0')}`; },
      formatDate: (dt, _tz, fmt) => {
        const d = dt instanceof Date ? dt : new Date(dt);
        const local = new Date(d.getTime() - 3 * 3600000); // America/Sao_Paulo/Fortaleza are UTC-3 (no DST since 2019)
        const day = local.toISOString().slice(0, 10);
        if (fmt === 'yyyy-MM-dd') return Math.abs(d.getTime() - Date.now()) < 5000 ? state.today : day;
        if (fmt === 'HH:mm') return pad(local.getUTCHours()) + ':' + pad(local.getUTCMinutes());
        return (Math.abs(d.getTime() - Date.now()) < 5000 ? state.today : day) + 'T' + local.toISOString().slice(11, 19);
      },
      computeDigest: (_a, input) => Array.from(crypto.createHash('sha256').update(Buffer.isBuffer(input) ? input : String(input), 'utf8').digest()),
      computeHmacSignature: (alg, valueBytes, keyBytes) => {
        const v = Array.isArray(valueBytes) ? Buffer.from(valueBytes.map(b => b & 0xff)) : Buffer.from(String(valueBytes), 'utf8');
        const k = Array.isArray(keyBytes) ? Buffer.from(keyBytes.map(b => b & 0xff)) : Buffer.from(String(keyBytes), 'utf8');
        return Array.from(crypto.createHmac(alg === 'HMAC_SHA_1' ? 'sha1' : 'sha256', k).update(v).digest());
      },
      base64EncodeWebSafe: input => {
        const buf = Array.isArray(input) ? Buffer.from(input.map(b => b & 0xff)) : Buffer.from(String(input), 'utf8');
        return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_');
      },
      base64DecodeWebSafe: str => Array.from(Buffer.from(String(str).replace(/-/g, '+').replace(/_/g, '/'), 'base64')),
      newBlob: bytes => ({
        getBytes: () => Array.from(bytes),
        getDataAsString: () => Buffer.from(bytes.map(b => b & 0xff)).toString('utf8')
      })
    },
    MarkdownRenderer: { render: s => s, safeImageUrl: u => u }
  };

  vm.createContext(context);
  const files = ['Utils.gs', 'Cache.gs', 'Database.gs', 'Validation.gs', 'Security.gs', 'AdminAudit.gs', 'AdminAuth.gs',
    'CommercialPolicy.gs', 'Users.gs', 'AdEvents.gs', 'Advertising.gs', 'AiOperations.gs', 'PlatformCommerce.gs',
    'PlatformAdmin.gs', 'OperationalIntegrity.gs', 'PlatformDiagnostics.gs', 'EmailService.gs', 'EmailTemplates.gs', 'PlatformMaintenance.gs'];
  for (const file of files) vm.runInContext(fs.readFileSync(path.join(ROOT, file), 'utf8'), context, { filename: file });
  vm.runInContext(`
    this.Reviews = { reconcilePending_: () => ({ reconciled: 0, failed: 0 }) };
    this.PlatformAnalytics = { captureDaily_() {} };
    this.exports = { DB, Utils, AppCache, Security, AdminAuth, Users, CommercialPolicy, PlatformCommerce, PlatformAdmin, Advertising, AdEvents,
      OperationalIntegrity, PlatformDiagnostics, AdminAudit, AiOperations,
      platformDailyMaintenance_, runAdminMaintenanceConsolidation_, instalarGatilhoComercial_,
      auditarGatilhos_: typeof auditarGatilhos_ === 'function' ? auditarGatilhos_ : null };
  `, context);

  const w = context.exports;
  dbRef = w.DB;
  w.DB.ensureInitialized(true);

  const admin = { user_id: 'user_admin', name: 'Admin', email: 'admin@example.test', role: 'client', status: 'active', platform_role: 'superadmin', slug: '', created_at: '2026-01-01T00:00:00' };
  w.DB.appendRows('USERS', [admin]);
  propsStore.SUPERADMIN_USER_ID = admin.user_id;
  vm.runInContext(`AdminAuth.requireAdmin = function(){ return Users.findById('user_admin', true); };`, context);

  function addPro(id, extra = {}) {
    w.DB.appendRows('USERS', [Object.assign({ user_id: id, name: 'Profissional ' + id, email: id + '@example.test', phone: '(84) 99999-0000', role: 'professional',
      status: 'active', slug: id.replace(/_/g, '-'), city: 'Natal', state: 'RN', approval_status: 'approved', commercial_cohort: 'new', booking_visible: 'true',
      created_at: '2026-10-01T00:00:00' }, extra)]);
    w.DB.appendRows('SERVICES', [{ id: 'svc_' + id, user_id: id, name: 'Corte', duration: '30', enabled: 'true', price: '45', sort_order: '1', archived: 'false' }]);
    w.DB.appendRows('BUSINESS_HOURS', [{ id: 'bh_' + id, user_id: id, weekday: '1', start_time: '09:00', end_time: '18:00', enabled: 'true' }]);
    return id;
  }
  function addContract(id, userId, extra = {}) {
    const row = Object.assign({ id, user_id: userId, kind: 'paid', status: 'confirmed', plan: 'mensal', modality: 'period', start_date: '2026-12-01', end_date: '2026-12-31',
      amount_cents: '4990', payment_id: 'pay_' + id, created_at: '2026-12-01T00:00:00', created_by: admin.user_id, reversed_by: '' }, extra);
    w.DB.appendRows('PLATFORM_CONTRACTS', [row]);
    return row;
  }
  function setRegularPrice(cents = 4990) {
    w.PlatformCommerce.run('t', 'a', 'op_settings_backend_0001', 'settings', '', Object.assign({}, w.PlatformCommerce.settings(), { regular_amount_cents: cents, warning_days: 7 }));
  }
  const pay = (userId, opId, extra = {}) => w.PlatformCommerce.run('t', 'a', opId, 'confirm_payment', userId,
    Object.assign({ amount_cents: 4990, method: 'pix', modality: 'period', start_date: state.today, end_date: '2027-01-09' }, extra));

  return { w, ctx: context, sheets, propsStore, cacheStore, hooks, state, lockSpans, admin, addPro, addContract, setRegularPrice, pay,
    resetMeasure() { lockSpans.length = 0; } };
}

module.exports = { createBackendWorld };
