/**
 * tv-hardening.test.js — autorização da TV falha de forma segura; revogação/bloqueio/remoção valem na hora pelos endpoints oficiais;
 * cache de autorização (60 s) só é visível para alterações manuais na planilha; falha do cache nunca concede acesso.
 * Simulação: planilha, cache (com TTL) e relógio em memória. Não prova o comportamento do Apps Script real.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { createBackendWorld } = require('./helpers/backend-world');
const { createHarness } = require('./helpers/harness');

const KEY = 'a'.repeat(128), OTHER = 'b'.repeat(128);
const code = fn => { try { fn(); return null; } catch (e) { return e.code || e.message; } };

/* ----- ações oficiais do superadmin (PlatformCommerce.run) ----- */
function commerceWorld() {
  const env = createBackendWorld();
  const { w, addPro } = env;
  addPro('pro_tv');
  w.DB.updateRowByKey('USERS', 'user_id', 'pro_tv', { tv_key_hash: w.Security.digest(KEY) });
  return env;
}
const act = (w, action, id, input = {}) => w.PlatformCommerce.run('t', 'a', ('op_' + action + '_' + id + '_0000000000').slice(0, 40), action, id, input);

test('bloquear, desbloquear e arquivar o profissional pelo superadmin encerra o acesso da TV imediatamente (sem esperar os 60 s do cache)', () => {
  {
    const { w } = commerceWorld();
    assert.deepEqual(JSON.parse(JSON.stringify(w.Users.tvGrant('pro-tv', KEY))), { user_id: 'pro_tv' }, 'antes: acesso normal e autorização em cache');
    assert.ok(w.AppCache.get(w.AppCache.keys.tvAuth('pro-tv')), 'autorização ficou em cache');
    act(w, 'block', 'pro_tv', { reason: 'teste de bloqueio' });
    assert.equal(code(() => w.Users.tvGrant('pro-tv', KEY)), 'NOT_FOUND', 'bloqueio: acesso negado na hora');
    act(w, 'unblock', 'pro_tv', {});
    assert.equal(code(() => w.Users.tvGrant('pro-tv', KEY)), null, 'desbloqueio: volta na hora');
    act(w, 'archive', 'pro_tv', { reason: 'teste de arquivamento' });
    assert.equal(code(() => w.Users.tvGrant('pro-tv', KEY)), 'NOT_FOUND', 'arquivamento: acesso negado na hora');
  }
  // 'remove' só é aceito a partir de "arquivado" e sem histórico (o próprio endpoint audita bloqueio/arquivamento, o que gera HAS_HISTORY): a invalidação
  // dessa ramificação foi acrescentada porque releaseHold() não encontra mais o usuário depois de apagado; fica coberta pelo teste de contrato abaixo.
});

test('contrato: a remoção definitiva (única ação que apagava o usuário antes da invalidação) invalida o perfil e, com ele, a autorização da TV', () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'PlatformCommerce.gs'), 'utf8');
  assert.match(src, /releaseHold\(targetId\)/, 'ações de conta (bloqueio, arquivamento…) já invalidam via releaseHold (comprovado pelo teste acima)');
  assert.match(src, /DB\.deleteRowByKey\('USERS','user_id',user\.user_id\);\s*\r?\n\s*if\(user\.role==='professional'\)AppCache\.invalidateUserProfile/);
});

test('desbloquear restabelece o acesso na hora (o cache negativo de 30 s é apagado pela invalidação)', () => {
  const { w } = commerceWorld();
  act(w, 'block', 'pro_tv', { reason: 'teste de bloqueio' });
  assert.equal(code(() => w.Users.tvGrant('pro-tv', KEY)), 'NOT_FOUND');
  assert.ok(w.AppCache.get(w.AppCache.keys.tvAuth('pro-tv')).none, 'negativo em cache');
  act(w, 'unblock', 'pro_tv', {});
  assert.equal(code(() => w.Users.tvGrant('pro-tv', KEY)), null, 'liberado imediatamente');
});

/* ----- cache de autorização: janela de 60 s para alterações manuais; falha segura ----- */
function tvWorld(opts = {}) {
  const h = createHarness({ files: ['Utils.gs', 'Cache.gs', 'Database.gs', 'Validation.gs', 'Security.gs', 'Users.gs'], cacheTtl: true });
  const RealDate = Date, clock = { offset: 0 };
  h.context.Date = class extends RealDate {
    constructor(...a) { if (a.length) super(...a); else super(RealDate.now() + clock.offset); }
    static now() { return RealDate.now() + clock.offset; }
  };
  h.run('this.api = {DB, Utils, AppCache, Security, Users};');
  const api = h.context.api;
  api.DB.ensureInitialized(true);
  const now = api.Utils.nowIso();
  api.DB.appendRows('USERS', [{ user_id: 'p1', name: 'P Um', email: 'p1@x.com', role: 'professional', status: 'active', slug: 'p-um', tv_key_hash: api.Security.digest(KEY), created_at: now, updated_at: now }]);
  return { h, api, clock, reads: () => api.DB.readCount() };
}

test('alteração MANUAL na planilha (sem endpoint): a TV só percebe depois dos 60 s do cache de autorização; depois disso nega', () => {
  const { api, clock, reads } = tvWorld();
  api.Users.tvGrant('p-um', KEY);                       // aquece (1 leitura)
  api.DB.updateRowByKey('USERS', 'user_id', 'p1', { status: 'blocked' }); // alteração manual
  const base = reads();
  assert.deepEqual(JSON.parse(JSON.stringify(api.Users.tvGrant('p-um', KEY))), { user_id: 'p1' }, 'dentro da janela: ainda autorizado (limitação documentada)');
  assert.equal(reads(), base, 'e sem custo extra de leitura');
  clock.offset += 59000; assert.equal(code(() => api.Users.tvGrant('p-um', KEY)), null, 'aos 59 s ainda vale');
  clock.offset += 2000;  assert.equal(code(() => api.Users.tvGrant('p-um', KEY)), 'NOT_FOUND', 'após 60 s: lê a planilha e nega');
});

test('troca da chave pelo endpoint oficial invalida na hora: a chave antiga falha, a nova funciona', () => {
  const { api } = tvWorld();
  api.Users.tvGrant('p-um', KEY);
  api.DB.updateRowByKey('USERS', 'user_id', 'p1', { tv_key_hash: api.Security.digest(OTHER) });
  api.AppCache.invalidateUserProfile('p1', 'p-um', 'p-um'); // exatamente o que Users.rotateTvAccess faz
  assert.equal(code(() => api.Users.tvGrant('p-um', KEY)), 'FORBIDDEN');
  assert.equal(code(() => api.Users.tvGrant('p-um', OTHER)), null);
});

test('falha do CacheService nunca concede acesso: lê a planilha e continua validando a chave', () => {
  const { h, api, reads } = tvWorld();
  h.context.CacheService.getScriptCache = () => { throw new Error('cache indisponível'); };
  const base = reads();
  assert.equal(code(() => api.Users.tvGrant('p-um', KEY)), null, 'chave correta continua funcionando (via planilha)');
  assert.equal(code(() => api.Users.tvGrant('p-um', OTHER)), 'FORBIDDEN', 'chave errada negada');
  assert.equal(code(() => api.Users.tvGrant('inexistente', KEY)), 'NOT_FOUND');
  assert.ok(reads() > base, 'o custo da falha do cache é a leitura da planilha, não um acesso indevido');
});

test('cache vazio/expirado reconstrói a autorização; entrada de cache adulterada sem hash não concede acesso', () => {
  const { h, api } = tvWorld();
  api.Users.tvGrant('p-um', KEY);
  h.cache.clear();
  assert.equal(code(() => api.Users.tvGrant('p-um', KEY)), null, 'cache apagado: reconstrói');
  h.cache.set(api.AppCache.keys.tvAuth('p-um'), JSON.stringify({ user_id: 'p1', hash: '' }));
  assert.equal(code(() => api.Users.tvGrant('p-um', KEY)), 'FORBIDDEN', 'sem hash no cache não existe acesso');
  h.cache.set(api.AppCache.keys.tvAuth('p-um'), 'isto-nao-e-json');
  assert.equal(code(() => api.Users.tvGrant('p-um', KEY)), null, 'cache corrompido é ignorado e a planilha decide');
});

test('tentativas com slug inexistente ou chave malformada não geram uma leitura de planilha por tentativa', () => {
  const { api, reads } = tvWorld();
  const base = reads();
  for (let i = 0; i < 100; i++) assert.equal(code(() => api.Users.tvGrant('nao-existe', KEY)), 'NOT_FOUND');
  assert.ok(reads() - base <= 1, `100 tentativas = ${reads() - base} leitura(s) (cache negativo de 30 s)`);
  const b2 = reads();
  for (let i = 0; i < 100; i++) assert.equal(code(() => api.Users.tvGrant('p-um', 'curta')), 'FORBIDDEN');
  assert.equal(reads(), b2, 'chave malformada é rejeitada sem consultar nada');
  for (let i = 0; i < 100; i++) assert.equal(code(() => api.Users.tvGrant('p-um', OTHER)), 'FORBIDDEN');
  assert.ok(reads() - b2 <= 1, 'chave errada com profissional existente: no máximo uma leitura (autorização em cache)');
});

test('ninguém usa o cache negativo para bloquear o próprio profissional: gerar a chave logo depois libera o acesso', () => {
  const { api } = tvWorld();
  api.DB.updateRowByKey('USERS', 'user_id', 'p1', { tv_key_hash: '' });
  api.AppCache.invalidateUserProfile('p1', 'p-um', 'p-um');
  assert.equal(code(() => api.Users.tvGrant('p-um', KEY)), 'FORBIDDEN', 'sem chave: nega');
  api.DB.updateRowByKey('USERS', 'user_id', 'p1', { tv_key_hash: api.Security.digest(KEY) });
  api.AppCache.invalidateUserProfile('p1', 'p-um', 'p-um'); // rotateTvAccess
  assert.equal(code(() => api.Users.tvGrant('p-um', KEY)), null);
});

test('o cache de autorização guarda só {user_id, hash} (nunca a chave) e a chave não aparece em nenhuma entrada do cache', () => {
  const { h, api } = tvWorld();
  api.Users.tvGrant('p-um', KEY);
  const dump = JSON.stringify([...h.cache.entries()]);
  assert.equal(dump.includes(KEY), false);
  assert.deepEqual(Object.keys(JSON.parse(h.cache.get(api.AppCache.keys.tvAuth('p-um')))).sort(), ['hash', 'user_id']);
});
