'use strict';
// Compact backend world (in-memory sheets/properties/cache, controllable clock) for authentication and rate-limit tests.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const { mailApp } = require('./auth');

function loadAuthWorld(options) {
  const opts = options || {};
  const clock = { offset: 0, sleeps: 0, locks: 0, mailFail: false };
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
    Date: class FakeDate extends Date {
      constructor(...a) { if (a.length) super(...a); else super(Date.now() + clock.offset); }
      static now() { return Date.now() + clock.offset; }
    },
    Math, Number, String, Boolean, Array, Object, RegExp, JSON, Error, Map, Set, Promise,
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
      getScriptLock: () => ({ tryLock: () => { clock.locks++; return true; }, releaseLock() {} })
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
      sleep() { clock.sleeps++; },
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
    MailApp: { sendEmail(m) { if (clock.mailFail) throw new Error('mail down'); mailApp.sendEmail(m); } },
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
    const code = fs.readFileSync(path.join(__dirname, '..', '..', file), 'utf8');
    vm.runInContext(code, context, { filename: file });
  }
  vm.runInContext(
    'this.DB=DB;this.Security=Security;this.Utils=Utils;this.Validation=Validation;this.Password=Password;this.Users=Users;this.Auth=Auth;this.ProfileService=ProfileService;this.PlatformAdmin=PlatformAdmin;this.PlatformAnalytics=PlatformAnalytics;',
    context
  );
  // Fast PBKDF2 stub ONLY inside unit test VM so 10 registrations run in <50ms while verifying hash format;
  // Password.gs itself keeps 600,000 iterations untouched in production!
  vm.runInContext(`
    Password.hash = function(pw) { return 'pbkdf2-sha256$600000$00112233445566778899aabbccddeeff$' + Security.digest('pw:' + pw); };
    Password.verify = function(pw, stored) { return stored === Password.hash(pw); };
  `, context);

  context.DB.ensureInitialized(true);
  return { context, sheets, propsStore, cacheStore, clock };
}
module.exports = { loadAuthWorld };
