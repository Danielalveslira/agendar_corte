/** Contexto Apps Script simulado (planilha, cache, propriedades, locks) para testes que não dependem de Auth.gs.
 *  Auth é substituído por um stub: o token de teste é o próprio user_id. */
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');

function readProjectFile(name) {
  return fs.readFileSync(path.join(__dirname, '..', '..', name), 'utf8');
}
function extractScript(name) {
  return readProjectFile(name).replace(/<\/?script[^>]*>/gi, '');
}

function createHarness(options) {
  options = options || {};
  const files = options.files || [];
  const mails = [];
  const sheets = new Map();
  const props = new Map();
  const cache = new Map();
  const cacheExpiry = new Map(); // só com options.cacheTtl: valida o TTL pelo relógio do contexto (Date.now simulado nos testes)
  const lockStats = { tryLock: 0, released: 0 };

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
      deleteRows(r, n) { grid.splice(r - 1, n); },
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
    insertSheet: n => { const s = makeSheet(n); sheets.set(n, s); return s; },
    getSheets: () => Array.from(sheets.values()),
    deleteSheet: s => { sheets.delete(s.getName()); }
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
        get: k => {
          if (options.cacheTtl && cacheExpiry.has(k) && context.Date.now() >= cacheExpiry.get(k)) { cache.delete(k); cacheExpiry.delete(k); }
          return cache.has(k) ? cache.get(k) : null;
        },
        put: (k, v, ttl) => { cache.set(k, String(v)); if (options.cacheTtl) cacheExpiry.set(k, context.Date.now() + (Number(ttl) || 600) * 1000); },
        remove: k => { cache.delete(k); cacheExpiry.delete(k); },
        removeAll: keys => { (keys || []).forEach(k => { cache.delete(k); cacheExpiry.delete(k); }); }
      })
    },
    LockService: { getScriptLock: () => ({ tryLock: () => { lockStats.tryLock++; return true; }, releaseLock() { lockStats.released++; } }) },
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
    MailApp: { sendEmail(m) { mails.push(m); } },
    ScriptApp: {
      getService: () => ({ getUrl: () => 'https://script.google.com/macros/s/dep/exec' }),
      getProjectTriggers: () => { throw new Error('SCOPE_RESTRICTED_IN_WEBAPP'); }
    }
  };
  Object.assign(context, options.globals || {});
  vm.createContext(context);
  vm.runInContext(`
    const Auth = {
      requireAuth(t) { const u = DB.readAll('USERS').find(r => r.user_id === t); if (!u) Utils.throwError('Sessão inválida.', 'UNAUTHORIZED'); return u; },
      tryGetAuthUser(t) { try { return Auth.requireAuth(t); } catch (e) { return null; } },
      requireProfessional(t) { const u = Auth.requireAuth(t); if (u.role !== 'professional') Utils.throwError('Acesso negado.', 'FORBIDDEN'); return u; }
    };
  `, context);
  for (const f of files) {
    if (f.endsWith('.html')) vm.runInContext(extractScript(f), context, { filename: f });
    else vm.runInContext(readProjectFile(f), context, { filename: f });
  }
  return { context, props, sheets, cache, mails, lockStats, run: code => vm.runInContext(code, context) };
}

module.exports = { createHarness, readProjectFile, extractScript };
