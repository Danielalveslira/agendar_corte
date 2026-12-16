'use strict';
// Gateway doPost (ApiGateway.gs): assinatura HMAC, janela de tempo, replay, ambiente, chaves/rotação e lista explícita de operações.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { loadGatewayWorld, SECRET } = require('./helpers/gateway-world');

const rnd = () => crypto.randomBytes(18).toString('base64url');
const sha = text => crypto.createHash('sha256').update(text, 'utf8').digest('hex');
const mac = (secret, text) => crypto.createHmac('sha256', secret).update(text, 'utf8').digest('hex');
function envelope(over, secret) {
  const e = Object.assign({ v: 1, env: 'producao', kid: 'k1', op: 'apiGetBootstrap', ts: Date.now(), nonce: rnd(), rid: rnd(), a: JSON.stringify([{}]) }, over);
  const canonical = ['AC1', e.env, e.kid, e.op, e.ts, e.nonce, e.rid, sha(e.a)].join('\n');
  if (!('sig' in (over || {}))) e.sig = mac(secret || SECRET, canonical);
  return e;
}
const raw = (over, secret) => JSON.stringify(envelope(over, secret));
const code = r => r && r.error && r.error.code;

test('G01 vetor de teste conhecido: a assinatura do Apps Script bate com a calculada de forma independente (Node crypto)', () => {
  const w = loadGatewayWorld();
  const vector = { env: 'producao', kid: 'k1', op: 'apiGetBootstrap', ts: 1700000000000, nonce: 'AAAAAAAAAAAAAAAAAAAAAAAA', rid: 'req_12345678', a: '[{"p":"joao"}]' };
  const canonical = w.run(`ApiGateway.canonical(${JSON.stringify(vector.env)},${JSON.stringify(vector.kid)},${JSON.stringify(vector.op)},${vector.ts},${JSON.stringify(vector.nonce)},${JSON.stringify(vector.rid)},${JSON.stringify(vector.a)})`);
  assert.equal(canonical, ['AC1', 'producao', 'k1', 'apiGetBootstrap', '1700000000000', vector.nonce, vector.rid, sha(vector.a)].join('\n'));
  const signature = w.run(`ApiGateway.sign(${JSON.stringify('segredo-de-teste-com-mais-de-32-caracteres!!')},${JSON.stringify(canonical)})`);
  assert.equal(signature, mac('segredo-de-teste-com-mais-de-32-caracteres!!', canonical));
  assert.equal(signature, VECTOR_SIGNATURE, 'vetor fixo documentado em docs/ARQUITETURA.md');
});
const VECTOR_SIGNATURE = (() => {
  const a = '[{"p":"joao"}]';
  return mac('segredo-de-teste-com-mais-de-32-caracteres!!', ['AC1', 'producao', 'k1', 'apiGetBootstrap', '1700000000000', 'AAAAAAAAAAAAAAAAAAAAAAAA', 'req_12345678', sha(a)].join('\n'));
})();

test('G02 requisição válida executa a operação existente e devolve o mesmo JSON de executeApi_ + request_id', () => {
  const w = loadGatewayWorld();
  const rid = rnd(), r = w.post(raw({ rid }));
  assert.equal(r.ok, true);
  assert.equal(r.request_id, rid);
  assert.ok(r.correlation_id, 'correlation_id do backend preservado');
  assert.equal(r.data.page, 'client');
  assert.ok(r.data.boot.timezone && r.data.boot.today, 'a abertura traz os mesmos dados que o doGet injeta');
});

test('G03 assinatura inválida, chave desconhecida e segredo errado recebem a MESMA recusa (não revela chaves)', () => {
  const w = loadGatewayWorld();
  const bad = w.post(raw({ sig: '0'.repeat(64) }));
  const unknown = w.post(raw({ kid: 'zzz' }));
  const wrong = w.post(raw({}, 'outro-segredo-qualquer-0123456789abcdef0123456789'));
  for (const r of [bad, unknown, wrong]) { assert.equal(r.ok, false); assert.equal(code(r), 'INVALID_SIGNATURE'); }
  assert.deepEqual(Object.keys(unknown.error).sort(), Object.keys(bad.error).sort());
});

test('G04 adulteração: qualquer campo assinado alterado depois de assinar invalida a requisição', () => {
  const w = loadGatewayWorld();
  const base = envelope({});
  for (const change of [{ a: JSON.stringify([{ p: 'outro' }]) }, { op: 'apiGetSessionBoot' }, { rid: rnd() }, { nonce: rnd() }, { ts: base.ts + 1 }, { kid: 'k1x' }]) {
    const e = Object.assign({}, base);
    const tampered = Object.assign({}, e, change);
    assert.equal(code(w.post(JSON.stringify(tampered))), 'INVALID_SIGNATURE', JSON.stringify(Object.keys(change)));
  }
});

test('G05 janela de tempo: expirada e futura demais são recusadas; dentro da janela passa', () => {
  const w = loadGatewayWorld();
  assert.equal(code(w.post(raw({ ts: Date.now() - 61000 }))), 'EXPIRED_REQUEST');
  assert.equal(code(w.post(raw({ ts: Date.now() + 61000 }))), 'EXPIRED_REQUEST');
  assert.equal(w.post(raw({ ts: Date.now() - 30000 })).ok, true);
});

test('G06 replay: nonce repetido é recusado (leitura via cache; escrita também no registro persistente)', () => {
  const w = loadGatewayWorld();
  const read = raw({});
  assert.equal(w.post(read).ok, true);
  assert.equal(code(w.post(read)), 'REPLAYED_REQUEST');
  const write = raw({ op: 'apiLogin', a: JSON.stringify([{ email: 'nao@existe.com', password: 'x' }]) });
  assert.equal(code(w.post(write)), 'INVALID_CREDENTIALS', 'a escrita/autenticação foi executada (e falhou por credenciais, não por replay)');
  assert.equal(code(w.post(write)), 'REPLAYED_REQUEST');
  w.cacheStore.clear();   // cache descartado: escrita continua protegida pelo registro persistente
  assert.equal(code(w.post(write)), 'REPLAYED_REQUEST');
  assert.ok(Object.keys(w.propsStore).some(k => k.startsWith('GW_NONCE_')), 'registro persistente fragmentado');
  assert.ok(Object.keys(w.propsStore).filter(k => k.startsWith('GW_NONCE_')).every(k => w.propsStore[k].length <= 9000));
});

test('G07 o registro persistente de nonces expira entradas antigas e respeita o teto de tamanho', () => {
  const w = loadGatewayWorld();
  for (let i = 0; i < 200; i++) w.post(raw({ op: 'apiLogin', a: JSON.stringify([{ email: 'a@b.co', password: 'x' }]), nonce: 'n' + String(i).padStart(20, '0') }));
  const shards = Object.keys(w.propsStore).filter(k => k.startsWith('GW_NONCE_'));
  assert.ok(shards.length > 1 && shards.every(k => w.propsStore[k].length <= 8000));
  w.clock.offset += 200000;   // avança o relógio simulado do Apps Script além do TTL do registro
  // a poda é preguiçosa, por fragmento: 16 novos pedidos (um por fragmento) removem tudo o que expirou
  for (let i = 0; i < 16; i++) {
    const nonce = 'z00000000000000000' + String(i).padStart(3, '0').slice(0, 2) + String.fromCharCode(65 + i);
    const answer = code(w.post(raw({ op: 'apiLogin', a: JSON.stringify([{ email: 'a@b.co', password: 'x' }]), ts: Date.now() + 200000, nonce })));
    assert.ok(['INVALID_CREDENTIALS', 'RATE_LIMIT'].includes(answer), 'o pedido chegou ao backend (limite de tentativas do backend pode responder): ' + answer);
  }
  const after = Object.keys(w.propsStore).filter(k => k.startsWith('GW_NONCE_')).reduce((n, k) => n + JSON.parse(w.propsStore[k]).length, 0);
  assert.equal(after, 16, 'só os 16 novos permanecem; os 200 antigos expiraram: ' + after);
});

test('G08 ambiente: produção (sem APP_ENVIRONMENT) recusa envelope de outro ambiente e vice-versa', () => {
  const prod = loadGatewayWorld();
  assert.equal(code(prod.post(raw({ env: 'homologacao' }))), 'WRONG_ENVIRONMENT');
  const hml = loadGatewayWorld({ props: { APP_ENVIRONMENT: 'homologacao' } });
  assert.equal(code(hml.post(raw({ env: 'producao' }))), 'WRONG_ENVIRONMENT');
  assert.equal(hml.post(raw({ env: 'homologacao' })).ok, true);
  const named = loadGatewayWorld({ props: { APP_ENVIRONMENT: 'Produção' } });
  assert.equal(named.post(raw({ env: 'producao' })).ok, true, 'nomes de produção equivalem a producao');
});

test('G09 lista explícita: função global não listada, nomes especiais e funções internas nunca executam', () => {
  const w = loadGatewayWorld();
  w.run('this.apiManutencaoSecreta = function () { return { ok: true, data: "executou" }; }; this.pwned = 0; this.apiEfeito = function () { pwned++; return {ok:true,data:1}; };');
  for (const op of ['apiManutencaoSecreta', 'apiEfeito', 'apiToString', 'apiHasOwnProperty', 'apiConstructor', 'executeApi_', 'doGet', 'buildPublicBoot_', 'eval', 'constructor', '__proto__', 'api']) {
    const r = w.post(raw({ op }));
    assert.ok(['UNKNOWN_OPERATION', 'BAD_REQUEST'].includes(code(r)), op + ' → ' + code(r));
  }
  assert.equal(w.run('pwned'), 0);
  const src = fs.readFileSync(path.join(__dirname, '..', 'ApiGateway.gs'), 'utf8');
  assert.equal(/globalThis\s*\[|this\s*\[|\beval\s*\(|new Function|Function\s*\(/.test(src.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')), false, 'sem despacho por nome livre');
});

test('G10 argumentos: lixo, excesso, chave perigosa, corpo grande e envelope malformado são recusados antes de executar', () => {
  const w = loadGatewayWorld();
  assert.equal(code(w.post('')), 'BAD_REQUEST');
  assert.equal(code(w.post('[]')), 'BAD_REQUEST');
  assert.equal(code(w.post('{"v":1}')), 'BAD_REQUEST');
  assert.equal(code(w.post(raw({ a: '{"nao":"array"}' }))), 'BAD_REQUEST');
  assert.equal(code(w.post(raw({ a: '[1,2,3]' }))), 'BAD_REQUEST', 'apiGetBootstrap aceita 1 argumento');
  assert.equal(code(w.post(raw({ a: '[{"__proto__":{"x":1}}]' }))), 'BAD_REQUEST');
  assert.equal(code(w.post(raw({ a: '[{"constructor":1}]' }))), 'BAD_REQUEST');
  assert.equal(code(w.post(raw({ a: 'x'.repeat(150001) }))), 'BAD_REQUEST');
  assert.equal(code(w.post(raw({ v: 2 }))), 'BAD_REQUEST');
  assert.equal(code(w.post(raw({ nonce: 'curto' }))), 'BAD_REQUEST');
  assert.equal(code(w.post(JSON.stringify(Object.assign(envelope({}), { ts: '123' })))), 'BAD_REQUEST');
  assert.equal(w.context.doPost({}).getContent().includes('BAD_REQUEST'), true);
  assert.equal(w.context.doPost({ postData: {} }).getContent().includes('BAD_REQUEST'), true);
});

test('G11 sem chave configurada o gateway recusa tudo; segredo fraco é ignorado', () => {
  const w = loadGatewayWorld();
  delete w.propsStore.GAS_API_SIGNING_SECRET;
  assert.equal(code(w.post(raw({}))), 'GATEWAY_NOT_CONFIGURED');
  w.propsStore.GAS_API_SIGNING_SECRET = 'curto';
  assert.equal(code(w.post(raw({}, 'curto'))), 'GATEWAY_NOT_CONFIGURED');
});

test('G12 rotação de chaves sem mudar código: atual + anterior aceitas; removida a anterior, deixa de valer', () => {
  const w = loadGatewayWorld();
  const NEW = 'nova-chave-0123456789abcdef-0123456789abcdef';
  w.propsStore.GAS_API_KEY_ID_PREVIOUS = 'k1'; w.propsStore.GAS_API_SIGNING_SECRET_PREVIOUS = SECRET;
  w.propsStore.GAS_API_KEY_ID = 'k2'; w.propsStore.GAS_API_SIGNING_SECRET = NEW;
  assert.equal(w.post(raw({ kid: 'k2' }, NEW)).ok, true, 'chave nova');
  assert.equal(w.post(raw({ kid: 'k1' }, SECRET)).ok, true, 'chave anterior durante a janela de rotação');
  assert.equal(code(w.post(raw({ kid: 'k1' }, NEW))), 'INVALID_SIGNATURE', 'id da anterior com segredo da nova');
  delete w.propsStore.GAS_API_KEY_ID_PREVIOUS; delete w.propsStore.GAS_API_SIGNING_SECRET_PREVIOUS;
  assert.equal(code(w.post(raw({ kid: 'k1' }, SECRET))), 'INVALID_SIGNATURE', 'anterior removida');
});

test('G13 erros de negócio atravessam o gateway sem alteração e erros internos não vazam detalhes', () => {
  const w = loadGatewayWorld();
  const r = w.post(raw({ op: 'apiLogin', a: JSON.stringify([{ email: 'x@y.co', password: 'senha-errada' }]) }));
  assert.equal(r.ok, false);
  assert.equal(r.error.code, 'INVALID_CREDENTIALS');
  assert.ok(r.error.correlation_id);
  w.context.DB.ensureInitialized = () => { throw new Error('segredo interno'); };
  const boom = w.post(raw({ op: 'apiGetSessionBoot', a: '["tok"]' }));
  assert.equal(boom.ok, false);
  assert.equal(boom.error.code, 'INTERNAL_ERROR');
  assert.equal(JSON.stringify(boom).includes('segredo interno'), false);
});

test('G14 lista de operações sincronizada com Code.gs e sem funções internas', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'Code.gs'), 'utf8');
  const declared = Array.from(src.matchAll(/^function (api[A-Za-z0-9]+)\(/gm)).map(m => m[1]).sort();
  const gs = fs.readFileSync(path.join(__dirname, '..', 'ApiOperations.gs'), 'utf8');
  const listed = Array.from(gs.matchAll(/^\s{4}(api[A-Za-z0-9]+): Object\.freeze\(\{ run:/gm)).map(m => m[1]).sort();
  assert.deepEqual(listed, declared, 'rode: node scripts/api-manifest.mjs');
  assert.ok(listed.every(n => !/_$/.test(n)));
  const mjs = fs.readFileSync(path.join(__dirname, '..', 'worker', 'operations.generated.mjs'), 'utf8');
  declared.forEach(n => assert.ok(mjs.includes('"' + n + '"'), n));
});

test('G15 o legado continua: doGet existe e doPost só aceita o envelope assinado (sem outro uso de POST)', () => {
  const w = loadGatewayWorld();
  assert.equal(typeof w.context.doGet, 'function');
  assert.equal(code(JSON.parse(w.context.doPost({ postData: { contents: '{"action":"apiLogin"}' } }).getContent())), 'BAD_REQUEST');
});

test('G16 APP_PUBLIC_BASE_URL: link público central, validado (https, sem credenciais/consulta); inválido nunca cai para o Web App na PWA (sem link) e só cai no modo legado (sem gateway)', () => {
  const w = loadGatewayWorld();
  assert.equal(w.run('Utils.publicBaseUrl()'), '');
  w.propsStore.APP_PUBLIC_BASE_URL = 'https://agenda-de-cortes.exemplo.workers.dev';
  assert.equal(w.run('Utils.publicBaseUrl()'), 'https://agenda-de-cortes.exemplo.workers.dev/');
  assert.equal(w.run('Utils.buildPublicUrl("joao")'), 'https://agenda-de-cortes.exemplo.workers.dev/?p=joao');
  for (const bad of ['http://x.workers.dev', 'https://user:pw@x.workers.dev', 'https://x.workers.dev/?a=1', 'https://x.workers.dev/#f', 'javascript:alert(1)', 'https://x', '//x.dev']) {
    w.propsStore.APP_PUBLIC_BASE_URL = bad;
    assert.equal(w.run('Utils.publicBaseUrl()'), '', bad);
  }
  // modo PWA (gateway configurado): sem base válida NÃO existe link público (nunca aponta em silêncio para script.google.com)
  assert.equal(w.run('Utils.pwaMode()'), true);
  assert.equal(w.run('Utils.buildPublicUrl("joao")'), '');
  assert.equal(w.run('Utils.buildTvUrl("joao")'), '');
  assert.equal(w.run('Utils.appBaseUrl()'), '');
  // modo legado (sem chave de gateway): continua usando o endereço do Web App
  delete w.propsStore.GAS_API_KEY_ID; delete w.propsStore.GAS_API_SIGNING_SECRET;
  assert.equal(w.run('Utils.pwaMode()'), false);
  assert.equal(w.run('Utils.buildPublicUrl("joao")').startsWith('https://script.google.com/'), true);
  assert.equal(w.run('Utils.buildTvUrl("joao")').endsWith('?p=joao&page=tv'), true);
  // com a base central: TV na rota própria da Cloudflare
  w.propsStore.APP_PUBLIC_BASE_URL = 'https://agenda-de-cortes.exemplo.workers.dev';
  assert.equal(w.run('Utils.buildTvUrl("joao")'), 'https://agenda-de-cortes.exemplo.workers.dev/tv/?p=joao');
});

test('G16b PUBLIC_LINKS=legacy: reversão total — com o gateway configurado, os links voltam ao Web App só por decisão explícita', () => {
  const w = loadGatewayWorld();
  assert.equal(w.run('Utils.pwaMode()'), true);
  assert.equal(w.run('Utils.buildPublicUrl("joao")'), '', 'modo PWA sem base: nenhum link');
  w.propsStore.PUBLIC_LINKS = 'legacy';
  assert.equal(w.run('Utils.pwaMode()'), false);
  assert.equal(w.run('Utils.buildPublicUrl("joao")').startsWith('https://script.google.com/'), true);
  w.propsStore.APP_PUBLIC_BASE_URL = 'https://agendar-corte.exemplo.workers.dev';
  assert.equal(w.run('Utils.buildPublicUrl("joao")'), 'https://agendar-corte.exemplo.workers.dev/?p=joao', 'a base central sempre vence');
});

test('G16c Notifications: em modo PWA sem APP_PUBLIC_BASE_URL nenhum link de e-mail aponta ao Apps Script (NOTIFICATIONS_BASE_URL não é alternativa)', () => {
  const w = loadGatewayWorld();
  w.propsStore.NOTIFICATIONS_BASE_URL = 'https://script.google.com/macros/s/AKfycbx0123456789abcdefghijklmnopqrstuvwxyz/exec';
  assert.equal(w.run('Notifications.baseUrl()'), '');
  assert.equal(w.run('Notifications.baseUrlSource()'), 'none');
  w.propsStore.APP_PUBLIC_BASE_URL = 'https://agendar-corte.exemplo.workers.dev';
  assert.equal(w.run('Notifications.baseUrl()'), 'https://agendar-corte.exemplo.workers.dev/');
  assert.equal(w.run('Notifications.baseUrlSource()'), 'central');
});
