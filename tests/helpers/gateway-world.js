'use strict';
// Mundo Apps Script completo (todos os .gs reais) para testar o gateway doPost e a integração Worker ↔ Apps Script.
// Planilhas/propriedades/cache em memória; PBKDF2 acelerado só dentro da simulação (Password.gs real permanece intacto).
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { loadAuthWorld } = require('./world');
const { mailbox } = require('./auth');

const ROOT = path.join(__dirname, '..', '..');
const SECRET = 'gateway-test-secret-0123456789abcdef-0123456789';

function loadGatewayWorld(options) {
  const opts = options || {};
  const world = loadAuthWorld();
  const ctx = world.context;
  ctx.ContentService = {
    MimeType: { JSON: 'application/json' },
    createTextOutput: text => ({ text, mime: '', setMimeType(m) { this.mime = m; return this; }, getContent() { return text; } })
  };
  const loaded = new Set(['Utils.gs', 'Cache.gs', 'Database.gs', 'Validation.gs', 'Security.gs', 'Password.gs', 'CommercialPolicy.gs', 'Reputation.gs',
    'ProfileService.gs', 'Schedule.gs', 'Users.gs', 'Auth.gs', 'EmailService.gs', 'EmailTemplates.gs', 'PlatformCommerce.gs', 'PlatformAdmin.gs', 'AdEvents.gs', 'Advertising.gs', 'PlatformAnalytics.gs']);
  const rest = fs.readdirSync(ROOT).filter(f => f.endsWith('.gs') && !loaded.has(f) && f !== 'Homologacao.gs');
  const last = ['Code.gs', 'ApiOperations.gs', 'ApiGateway.gs'];
  rest.filter(f => !last.includes(f)).concat(last).forEach(file => {
    vm.runInContext(fs.readFileSync(path.join(ROOT, file), 'utf8'), ctx, { filename: file });
  });
  world.propsStore.GAS_API_KEY_ID = 'k1';
  world.propsStore.GAS_API_SIGNING_SECRET = opts.secret || SECRET;
  Object.assign(world.propsStore, opts.props || {});
  ctx.DB.ensureInitialized(true);
  const run = code => vm.runInContext(code, ctx);
  /** Envia o corpo bruto ao doPost real e devolve o JSON da resposta. */
  function post(raw) { return JSON.parse(ctx.doPost({ postData: { contents: raw } }).getContent()); }
  return Object.assign(world, { post, run, mailbox, SECRET });
}
module.exports = { loadGatewayWorld, SECRET };
