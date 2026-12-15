/**
 * backup-inventory.test.js — o inventário de configuração (BackupInventario.gs) nunca expõe valores de propriedades e
 * o modo "legado desligado" (LEGACY_WEB_ACCESS=off) do doGet não entrega app, dados nem google.script.run.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { loadGatewayWorld } = require('./helpers/gateway-world');

const ROOT = path.join(__dirname, '..');

test('inventário: nomes, tamanhos e gatilhos — nenhum valor, nem de segredos', () => {
  const secrets = { GAS_API_SIGNING_SECRET: 'SEGREDO-SUPER-SECRETO-0123456789abcdefghij', AUTH_HMAC_SECRET: 'outro-segredo-xyz-0123456789', PROXY_IA_URL: 'https://exemplo.test/chave-na-url?token=abc123' };
  const logs = [];
  const ctx = vm.createContext({
    PropertiesService: { getScriptProperties: () => ({ getProperties: () => Object.assign({ EMPTY: '' }, secrets) }) },
    ScriptApp: { getProjectTriggers: () => [{ getHandlerFunction: () => 'processarNotificacoesEmail_', getEventType: () => 'CLOCK', getTriggerSource: () => 'CLOCK', getUniqueId: () => '1234567890123' }] },
    Session: { getScriptTimeZone: () => 'America/Sao_Paulo' }, console: { log: m => logs.push(m) }, Date, JSON, String, Object
  });
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'BackupInventario.gs'), 'utf8'), ctx);
  const report = vm.runInContext('inventarioConfiguracaoBackup_()', ctx);
  const text = JSON.stringify(report) + logs.join('\n');
  for (const value of Object.values(secrets)) assert.equal(text.includes(value), false, 'valor vazou');
  assert.equal(text.includes('chave-na-url'), false); assert.equal(text.includes('abc123'), false);
  assert.deepEqual(report.properties.map(p => p.name), ['AUTH_HMAC_SECRET', 'EMPTY', 'GAS_API_SIGNING_SECRET', 'PROXY_IA_URL']);
  assert.equal(report.properties.find(p => p.name === 'PROXY_IA_URL').https_url, true);
  assert.deepEqual(report.triggers.map(t => [t.handler, t.id_prefix]), [['processarNotificacoesEmail_', '123456']]);
  assert.equal(report.triggers_count, 1);
});

test('inventário: função privada (sufixo _), fora do gateway e fora da lista de operações', () => {
  const ops = fs.readFileSync(path.join(ROOT, 'ApiOperations.gs'), 'utf8');
  assert.equal(/inventarioConfiguracaoBackup/.test(ops), false);
  assert.match(fs.readFileSync(path.join(ROOT, 'BackupInventario.gs'), 'utf8'), /function inventarioConfiguracaoBackup_\(/);
});

function legacyWorld(props) {
  const w = loadGatewayWorld({ props });
  let touchedDb = false;
  const outputs = [];
  w.context.HtmlService = {
    createHtmlOutput: html => { const o = { html, title: '', setTitle(t) { this.title = t; return this; }, addMetaTag() { return this; } }; outputs.push(o); return o; },
    createTemplateFromFile: () => { throw new Error('não deve carregar o app'); }
  };
  const original = w.context.DB.ensureInitialized;
  w.context.DB.ensureInitialized = (...a) => { touchedDb = true; return original(...a); };
  return { w, outputs, touched: () => touchedDb };
}

test('legado desligado (LEGACY_WEB_ACCESS=off): página estática com o novo endereço; sem planilha, sem app, sem google.script', () => {
  const { w, outputs, touched } = legacyWorld({ LEGACY_WEB_ACCESS: 'off', APP_PUBLIC_BASE_URL: 'https://agenda-de-cortes.exemplo.workers.dev' });
  const page = w.context.doGet({ parameter: { p: 'joao-silva' } });
  assert.equal(touched(), false, 'não lê a planilha');
  assert.equal(page, outputs[0]);
  assert.match(page.html, /href="https:\/\/agenda-de-cortes\.exemplo\.workers\.dev\/\?p=joao-silva"/);
  assert.equal(/google\.script|<script/i.test(page.html), false);
  assert.match(w.context.doGet({ parameter: { page: 'superadmin' } }).html, /href="https:\/\/agenda-de-cortes\.exemplo\.workers\.dev\/superadmin\/"/);
  assert.match(w.context.doGet({ parameter: { page: 'tv', p: 'joao' } }).html, /\/tv\/\?p=joao"/);
  // parâmetro malicioso nunca vira parte do link
  const evil = w.context.doGet({ parameter: { p: '"><script>alert(1)</script>' } }).html;
  assert.equal(/alert\(1\)/.test(evil), false);
});

test('legado desligado sem APP_PUBLIC_BASE_URL: mensagem sem link; doPost (gateway) segue funcionando', () => {
  const { w } = legacyWorld({ LEGACY_WEB_ACCESS: 'OFF' });
  const html = w.context.doGet({ parameter: {} }).html;
  assert.equal(/<a /.test(html), false); assert.match(html, /não está mais em uso/);
  // o gateway continua exigindo a assinatura e responde (rejeição de envelope inválido, não indisponibilidade)
  const r = w.post('{"v":1}');
  assert.equal(r.ok, false);
});

test('legado ligado (padrão, ou valor diferente de "off"): o app continua sendo servido como antes', () => {
  for (const props of [{}, { LEGACY_WEB_ACCESS: 'on' }, { LEGACY_WEB_ACCESS: '' }]) {
    const { w, touched } = legacyWorld(props);
    assert.throws(() => w.context.doGet({ parameter: {} }), /não deve carregar o app/);   // chegou ao carregamento do template do app
    assert.equal(touched(), true);
  }
});
