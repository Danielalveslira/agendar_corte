'use strict';
/** COMPATIBILIDADE DE REVERSÃO (rollback): a versão ANTERIOR do TvBoard (tests/fixtures/TvBoard.versao-anterior.gs.txt, cópia fiel do arquivo
 *  antes da evolução do Modo TV) lendo dados gravados pela versão NOVA. Usa o Users.gs atual (verifyTvAccess e o esquema do hash não mudaram;
 *  o Users.gs anterior não foi arquivado). Nada aqui apaga dados ou colunas. */
const test = require('node:test');
const assert = require('node:assert/strict');

const { world, plain, row, seedAppointment, setConfig, KEY } = require('./helpers/tv-rollback-world');

/** Grava, com a versão NOVA, uma configuração que usa tudo o que é novo. */
function newVersionConfig() {
  const n = world('new');
  const saved = plain(n.api.TvBoard.saveSettings('pro_1', { name_format: 'anonymous', show_qr: false, welcome_text: 'Bem-vindo', show_service: true,
    messages: [{ title: 'Promoção', content: 'Corte + barba', kind: 'promo', priority: 3 }] }));
  return { saved, json: row(n.api).tv_config_json };
}

test('a versão anterior lê a configuração gravada pela nova sem falhar e sem perder mensagens, boas-vindas e opções antigas', () => {
  const { saved, json } = newVersionConfig();
  assert.equal(saved.name_format, 'anonymous'); assert.equal(saved.show_qr, false);
  const o = world('old'); setConfig(o.api, json);
  const read = plain(o.api.TvBoard.settingsFor(row(o.api)));
  assert.equal(read.welcome_text, 'Bem-vindo'); assert.equal(read.show_service, true);
  assert.equal(read.messages.length, 1); assert.equal(read.messages[0].title, 'Promoção'); assert.equal(read.messages[0].kind, 'promo');
  assert.equal(read.show_qr, undefined, 'a versão anterior não conhece show_qr: ignora o campo (não falha)');
  assert.equal(read.name_format, 'short', 'valor desconhecido (anonymous) cai no padrão antigo "short" — ver próximo teste');
  assert.equal(JSON.parse(json).name_format, 'anonymous', 'a leitura não altera o dado armazenado');
});

test('RISCO DOCUMENTADO: a versão anterior NÃO respeita "anonymous" e exibiria "Nome I." — por isso a TV deve ser desativada antes da reversão', () => {
  const { json } = newVersionConfig();
  const o = world('old'); setConfig(o.api, json);
  const cfg = plain(o.api.TvBoard.settingsFor(row(o.api)));
  assert.equal(o.api.TvBoard.displayName('Lucas Silva', cfg.name_format), 'Lucas S.', 'nome abreviado exibido pelo código antigo');
  // Passo obrigatório antes da reversão: revogar o acesso da TV (apiRotateTvKey com revoke=true no painel: "Revogar acesso")
  const n = world('new');
  const revoked = n.api.apiRotateTvKey('pro_1', true); assert.equal(revoked.ok, true, JSON.stringify(revoked));
  const afterRevoke = row(n.api);
  assert.equal(afterRevoke.tv_key_hash, '', 'sem credencial no servidor');
  setConfig(o.api, json); o.api.DB.updateRowByKey('USERS', 'user_id', 'pro_1', { tv_key_hash: afterRevoke.tv_key_hash });
  for (const key of [KEY, 'd'.repeat(128), '']) {
    const r = plain(o.api.apiGetTvDashboardData('rafael', key, ''));
    assert.equal(r.ok, false, 'a versão anterior não entrega nada com a TV revogada'); assert.equal(r.error.code, 'FORBIDDEN');
    assert.ok(!JSON.stringify(r).includes('Lucas'));
  }
});


test('de ponta a ponta: com configuração anônima gravada pela versão nova, o servidor ANTERIOR entrega "Lucas S." à TV (exposição) — e a nova entrega "Cliente"', () => {
  const { json } = newVersionConfig();
  const o = world('old'); setConfig(o.api, json); seedAppointment(o.api);
  const oldPayload = JSON.stringify(plain(o.api.apiGetTvDashboardData('rafael', KEY, '')));
  assert.match(oldPayload, /Lucas S\./, 'versão anterior ignora o modo anônimo');
  const n = world('new'); setConfig(n.api, json); seedAppointment(n.api);
  const newPayload = JSON.stringify(plain(n.api.apiGetTvDashboardData('rafael', KEY, '')));
  assert.doesNotMatch(newPayload, /Lucas/); assert.match(newPayload, /Cliente/);
});

test('credencial: a chave gerada pela versão nova (hash SHA-256 de 128 hex) continua válida na anterior; credencial revogada NÃO é reativada', () => {
  const o = world('old');
  const ok = plain(o.api.apiGetTvDashboardData('rafael', KEY, ''));
  assert.equal(ok.ok, true, JSON.stringify(ok));
  assert.equal(plain(o.api.apiGetTvDashboardData('rafael', 'd'.repeat(128), '')).error.code, 'FORBIDDEN');
  assert.equal(plain(o.api.apiGetTvDashboardData('rafael', 'curta', '')).ok, false, 'formato antigo/curto continua recusado');
  // revogada pela versão nova: o hash vazio nunca volta a valer na antiga, mesmo com cache limpo
  const n = world('new'); n.api.apiRotateTvKey('pro_1', true);
  const revokedRow = row(n.api); assert.equal(revokedRow.tv_key_hash, '');
  const o2 = world('old'); o2.api.DB.updateRowByKey('USERS', 'user_id', 'pro_1', { tv_key_hash: '' });
  assert.equal(plain(o2.api.apiGetTvDashboardData('rafael', KEY, '')).error.code, 'FORBIDDEN');
});

test('valores ausentes, vazios, corrompidos e campos desconhecidos: a versão anterior usa os padrões e não quebra', () => {
  const o = world('old');
  for (const raw of ['', '   ', '{', 'null', '[]', '"texto"', '{"campo_futuro":{"a":1},"show_qr":"talvez","messages":"x"}', '{"messages":[null,1,{"title":""}]}']) {
    setConfig(o.api, raw);
    const read = plain(o.api.TvBoard.settingsFor(row(o.api)));
    assert.equal(read.show_next, true, 'padrão: ' + raw); assert.deepEqual(read.messages, []);
    const r = plain(o.api.apiGetTvDashboardData('rafael', KEY, '')); assert.equal(r.ok, true, raw + ' → ' + JSON.stringify(r).slice(0, 120));
  }
});

test('o painel da versão anterior que salvar a TV regrava SÓ tv_config_json (perde show_qr/anonymous), sem tocar credencial nem outras colunas', () => {
  const { json } = newVersionConfig();
  const o = world('old'); setConfig(o.api, json);
  const before = row(o.api);
  const saved = plain(o.api.TvBoard.saveSettings('pro_1', { welcome_text: 'Olá' }));
  const after = row(o.api);
  assert.equal(saved.name_format, 'short');
  const changed = Object.keys(after).filter(k => String(after[k]) !== String(before[k]) && k !== 'updated_at');
  assert.deepEqual(changed, ['tv_config_json'], 'só a configuração mudou; tv_key_hash e demais colunas intactos');
  assert.equal(after.tv_key_hash, before.tv_key_hash);
});

test('reversão não apaga colunas nem registros: a versão anterior lê a mesma planilha que a nova criou', () => {
  const n = world('new'), o = world('old');
  const cols = api => Object.keys(row(api)).sort();
  assert.deepEqual(cols(o.api), cols(n.api), 'mesmo esquema (as colunas novas já existiam antes: tv_key_hash, tv_key_issued_at, tv_config_json)');
});
