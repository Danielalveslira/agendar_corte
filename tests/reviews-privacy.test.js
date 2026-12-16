/**
 * Reformulação das avaliações: privacidade, consentimento e página pública de comentários (backend).
 * Cobre os cenários 11–27, 28–50 e 51–76 do roteiro de aceite que dependem do servidor.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHarness } = require('./helpers/harness');

const FILES = ['Utils.gs', 'Cache.gs', 'Database.gs', 'Validation.gs', 'Security.gs', 'AdminAudit.gs', 'CommercialPolicy.gs',
  'Reputation.gs', 'Reviews.gs', 'ProfileService.gs', 'Users.gs', 'Code.gs'];
const plain = v => JSON.parse(JSON.stringify(v));
const ALL = { technical: 5, expectation: 5, service: 5, environment: 5, hygiene: 5, punctuality: 5, value: 5 };

function setup() {
  const h = createHarness({ files: FILES });
  h.run(`this.api = {DB, Utils, Reputation, Reviews, AppCache, apiGetPublicReviews, apiGetPublicReputation, apiGetProfessionalReviews,
    apiWithdrawReviewConsent, apiSaveReview, apiReportReview};
    this.AdminAuth = {requireAdmin: () => ({user_id: 'adm', role: 'client', platform_role: 'superadmin'})};`);
  const api = h.context.api;
  api.DB.ensureInitialized(true);
  const now = api.Utils.nowIso();
  api.DB.appendRows('USERS', [
    { user_id: 'pro_1', name: 'Rafael Barbeiro', email: 'r@x.com', role: 'professional', status: 'active', slug: 'rafael', specialty: 'Barbeiro', created_at: now, updated_at: now },
    { user_id: 'pro_2', name: 'Outro Profissional', email: 'o@x.com', role: 'professional', status: 'active', slug: 'outro', created_at: now, updated_at: now },
    { user_id: 'cli_1', name: 'Lucas Cliente Silva', email: 'lucas@x.com', phone: '+5584993334444', role: 'client', status: 'active', created_at: now, updated_at: now },
    { user_id: 'cli_2', name: 'Maria Outra Cliente', email: 'maria@x.com', role: 'client', status: 'active', created_at: now, updated_at: now }
  ]);
  let n = 0;
  /** Insere atendimento concluído + avaliação já gravada (estado arbitrário, inclusive legado). */
  const add = (pro, extra = {}, apptExtra = {}) => {
    n++;
    const appointment_id = 'apt' + n, client = extra.client_user_id || 'cli_1';
    api.DB.appendRows('APPOINTMENTS', [{ appointment_id, user_id: pro, client_user_id: client, customer_name: 'Lucas Cliente Silva', customer_phone: '+5584993334444',
      appointment_date: '2026-11-10', start_time: '09:00', end_time: '09:30', status: 'completed', service_id: 's1', service_name: 'Corte', created_at: now, updated_at: now, ...apptExtra }]);
    api.DB.appendRows('REVIEWS', [{ id: 'rev' + n, appointment_id, user_id: pro, client_user_id: client, technical: '5', expectation: '5', service: '5', environment: '', hygiene: '',
      punctuality: '', value: '', comment: '', comment_status: 'private', review_status: 'active',
      created_at: '2026-12-' + String(n % 27 + 1).padStart(2, '0') + 'T10:' + String(n % 60).padStart(2, '0') + ':00', updated_at: now, comment_public_opt_in: 'false', ...extra }]);
    return { id: 'rev' + n, appointment_id };
  };
  /** Atendimento concluído sem avaliação, para exercitar Reviews.save de ponta a ponta. */
  const open = (pro = 'pro_1', client = 'cli_1') => {
    n++;
    api.DB.appendRows('APPOINTMENTS', [{ appointment_id: 'apt' + n, user_id: pro, client_user_id: client, customer_name: 'X', appointment_date: '2026-11-10', start_time: '09:00',
      end_time: '09:30', status: 'completed', service_id: 's1', service_name: 'Corte', created_at: now, updated_at: now }]);
    return 'apt' + n;
  };
  const pub = (extra = {}) => ({ comment_status: 'public', comment_public_opt_in: 'true', ...extra });
  const row = id => api.DB.readByKey('REVIEWS', 'id', id);
  const changes = id => plain(api.DB.readAll('REVIEW_CHANGES')).filter(c => c.review_id === id);
  return { h, api, add, open, pub, row, changes };
}
const page = (api, sort, p, slug = 'rafael') => plain(api.Reviews.publicPage(slug, sort, p));

test('P01: a página pública só traz comentário ativo + consentido + aprovado (legado sem consentimento, pendente, removido e denunciado ficam de fora)', () => {
  const { api, add, pub } = setup();
  add('pro_1', pub({ comment: 'Público aprovado' }));
  add('pro_1', { comment: 'Privado', comment_status: 'private', comment_public_opt_in: 'false' });
  add('pro_1', { comment: 'Pendente de moderação', comment_status: 'private', comment_public_opt_in: 'true' });
  add('pro_1', { comment: 'Legado público sem consentimento', comment_status: 'public', comment_public_opt_in: 'false' });
  add('pro_1', { comment: 'Removido', comment_status: 'hidden', comment_public_opt_in: 'true' });
  add('pro_1', { comment: 'Denunciado', comment_status: 'reported', comment_public_opt_in: 'true' });
  add('pro_1', pub({ comment: 'Avaliação invalidada', review_status: 'invalid' }));
  add('pro_2', pub({ comment: 'De outro profissional' }));
  const res = page(api);
  assert.deepEqual(res.comments.items.map(i => i.text), ['Público aprovado']);
  assert.equal(res.comments.total, 1);
  assert.equal(res.state, 'ok');
  assert.equal(res.summary.count, 6, 'as notas das avaliações válidas continuam contando, com ou sem comentário público');
});

test('P02: a resposta pública não contém nome, foto, e-mail, telefone, ids de conta/atendimento nem horário', () => {
  const { api, add, pub } = setup();
  add('pro_1', pub({ comment: 'Muito bom' }));
  const json = JSON.stringify(page(api));
  for (const secret of ['Lucas', 'lucas@x.com', '+5584993334444', 'cli_1', 'client_user_id', 'appointment', 'apt1', 'pro_1', 'user_id', 'photo', 'T10:', 'phone', 'email'])
    assert.equal(json.includes(secret), false, 'expõe ' + secret);
  const item = page(api).comments.items[0];
  assert.deepEqual(Object.keys(item).sort(), ['average', 'date', 'id', 'text']);
  assert.match(item.date, /^\d{4}-\d{2}-\d{2}$/, 'só o dia, sem horário');
});

test('P03: ordenação (recentes / maior / menor nota) é feita no servidor sobre TODOS os comentários, antes da paginação, com desempate determinístico', () => {
  const { api, add, pub } = setup();
  const notes = [5, 1, 3, 4, 2, 5, 1, 3, 4, 2, 5, 3];
  notes.forEach((v, i) => add('pro_1', pub({ comment: 'c' + i, technical: String(v), expectation: String(v), service: String(v), created_at: '2026-12-' + String(i + 1).padStart(2, '0') + 'T08:00:00' })));
  const collect = sort => [1, 2, 3].flatMap(p => page(api, sort, p).comments.items);
  const high = collect('high'), low = collect('low'), recent = collect('recent');
  assert.deepEqual(high.map(i => i.average), [...notes].sort((a, b) => b - a));
  assert.deepEqual(low.map(i => i.average), [...notes].sort((a, b) => a - b));
  assert.deepEqual(recent.map(i => i.date), recent.map(i => i.date).slice().sort().reverse());
  for (const list of [high, low, recent]) assert.equal(new Set(list.map(i => i.id)).size, 12, 'sem duplicatas nem lacunas entre páginas');
  // Empate de nota: o mais recente vem primeiro, sempre na mesma ordem.
  const fives = high.filter(i => i.average === 5).map(i => i.date);
  assert.deepEqual(fives, fives.slice().sort().reverse());
  assert.deepEqual(collect('high').map(i => i.id), high.map(i => i.id), 'determinístico');
  // O melhor comentário do conjunto inteiro está na página 1 de "maior nota" (não só entre os mais recentes).
  assert.equal(page(api, 'high', 1).comments.items[0].average, 5);
  assert.equal(page(api, 'low', 1).comments.items[0].average, 1);
});

test('P04: 5 por página, has_more correto, página fora do intervalo vazia, parâmetros inválidos limitados ou recusados', () => {
  const { api, add, pub } = setup();
  for (let i = 0; i < 12; i++) add('pro_1', pub({ comment: 'c' + i }));
  const [p1, p2, p3, p4] = [1, 2, 3, 4].map(p => page(api, 'recent', p));
  assert.deepEqual([p1.comments.items.length, p2.comments.items.length, p3.comments.items.length, p4.comments.items.length], [5, 5, 2, 0]);
  assert.deepEqual([p1.comments.has_more, p2.comments.has_more, p3.comments.has_more], [true, true, false]);
  assert.equal(p1.comments.total, 12);
  assert.equal(page(api, undefined, 'x').comments.page, 1);
  assert.equal(page(api, 'recent', -3).comments.page, 1);
  assert.equal(page(api, null, 1).comments.sort, 'recent', 'ordem padrão: recentes');
  for (const bad of ['stars', 'RECENT', '1; DROP', {}]) assert.throws(() => api.Reviews.publicPage('rafael', bad, 1), e => e.code === 'INVALID_INPUT');
});

test('P05: estados vazios distintos e nunca "0" como reputação', () => {
  const { api, add } = setup();
  const none = page(api);
  assert.equal(none.state, 'no_reviews'); assert.equal(none.summary.count, 0); assert.equal(none.summary.average, null);
  assert.equal(none.comments.total, 0);
  add('pro_1', { comment: 'Só privado', comment_status: 'private', comment_public_opt_in: 'false' });
  api.Reputation.invalidate('pro_1'); // o mesmo que Reviews.save faz ao gravar
  const priv = page(api);
  assert.equal(priv.state, 'no_public_comments'); assert.equal(priv.summary.count, 1); assert.equal(priv.summary.average, 5);
  assert.equal(page(api, 'recent', 1, 'outro').state, 'no_reviews');
});

test('P06: slug vazio, desconhecido ou de conta não pública nunca devolve outro profissional; é leitura pública sem sessão', () => {
  const { api, add, pub, h } = setup();
  add('pro_1', pub({ comment: 'x' }));
  for (const slug of ['', '  ', null, undefined, 'naoexiste', 'cli_1', 'a'.repeat(101), 'rafael; x']) assert.throws(() => api.Reviews.publicPage(slug, 'recent', 1), e => e.code === 'NOT_FOUND', String(slug));
  api.DB.updateRowByKey('USERS', 'user_id', 'pro_2', { status: 'inactive' });
  assert.throws(() => api.Reviews.publicPage('outro', 'recent', 1), e => e.code === 'NOT_FOUND');
  assert.equal(api.Reviews.publicPage.length, 3, 'sem token: leitura pública');
  const viaApi = plain(api.apiGetPublicReviews('rafael', 'recent', 1));
  assert.equal(viaApi.ok, true); assert.equal(viaApi.data.comments.total, 1);
  assert.equal(plain(api.apiGetPublicReviews('', 'recent', 1)).ok, false);
});

test('P07: o resumo público (cacheado) não carrega texto de comentário; a reputação pública só traz agregados', () => {
  const { api, add, pub } = setup();
  add('pro_1', pub({ comment: 'TextoSecretoDoComentario' }));
  const summary = api.Reputation.summary('pro_1');
  assert.equal(JSON.stringify(summary).includes('TextoSecretoDoComentario'), false);
  assert.equal('comments' in summary, false);
  const rep = plain(api.apiGetPublicReputation('rafael'));
  assert.deepEqual(Object.keys(rep.data).sort(), ['average', 'categories', 'count', 'distribution']);
  assert.equal(JSON.stringify(rep).includes('TextoSecretoDoComentario'), false);
  const cached = [...api.DB.readAll('USERS')].length && JSON.stringify(plain(api.Reputation.summary('pro_1')));
  assert.equal(cached.includes('TextoSecreto'), false, 'também na leitura em cache');
});

test('P08: salvar — privado por padrão; com consentimento explícito o comentário nasce público; só `true` booleano consente', () => {
  const { api, open, row } = setup();
  const save = (apt, payload, who = 'cli_1') => plain(api.Reviews.save(who, apt, payload));
  const a = open(); const r1 = save(a, { scores: ALL, comment: 'Gostei' });
  assert.equal(r1.review.visibility, 'private'); assert.equal(row(r1.review.id).comment_public_opt_in, 'false');
  assert.equal(r1.review.can_withdraw, false);
  const b = open(); const r2 = save(b, { scores: ALL, comment: 'Gostei', comment_public_opt_in: true });
  assert.equal(r2.review.visibility, 'public'); assert.equal(row(r2.review.id).comment_status, 'public', 'consentimento explícito: publicado na gravação, sem aprovação');
  assert.equal(page(api).comments.total, 1, 'já aparece na página pública');
  assert.equal(r2.review.can_withdraw, true);
  const c = open(); const r3 = save(c, { scores: ALL, comment: '', comment_public_opt_in: true });
  assert.equal(row(r3.review.id).comment_public_opt_in, 'false', 'sem comentário não há consentimento a registrar');
  assert.equal(r3.review.visibility, 'none'); assert.equal(row(r3.review.id).comment, '');
  const d = open(); const r4 = save(d, { scores: ALL, comment: 'Gostei', comment_public_opt_in: 'true' });
  assert.equal(row(r4.review.id).comment_public_opt_in, 'false', 'string "true" não é consentimento');
  const e = open(); const r5 = save(e, { scores: ALL, comment: '   ', comment_public_opt_in: true });
  assert.equal(row(r5.review.id).comment, ''); assert.equal(row(r5.review.id).comment_public_opt_in, 'false');
});

test('P09: moderação por exceção — publicado na gravação; ocultar tira do público; republicar só com consentimento vigente', () => {
  const { api, open, add } = setup();
  const apt = open();
  const saved = plain(api.Reviews.save('cli_1', apt, { scores: ALL, comment: 'Atendimento ótimo', comment_public_opt_in: true }));
  assert.deepEqual(page(api).comments.items.map(i => i.text), ['Atendimento ótimo'], 'público imediatamente, sem aprovação manual');
  api.Reviews.moderate('t', 'a', 'op_oculta_000000001', saved.review.id, 'hide_comment', 'Linguagem ofensiva');
  assert.equal(page(api).comments.total, 0, 'ocultado pela moderação sai do público');
  const again = open();   // salvar de novo outro atendimento não republica o ocultado
  plain(api.Reviews.save('cli_1', again, { scores: ALL, comment: 'Outro', comment_public_opt_in: false }));
  assert.equal(page(api).comments.total, 0);
  api.Reviews.moderate('t', 'a', 'op_republica_00000001', saved.review.id, 'publish_comment', '');
  assert.equal(page(api).comments.total, 1, 'republicação autorizada pelo superadmin com consentimento vigente');
  // Comentário privado (sem consentimento): o superadmin não consegue publicar.
  const priv = add('pro_1', { comment: 'Só para o profissional', comment_status: 'private', comment_public_opt_in: 'false' });
  assert.throws(() => api.Reviews.moderate('t', 'a', 'op_aprova_000000002', priv.id, 'publish_comment', ''), e => e.code === 'FORBIDDEN');
  const legacy = add('pro_1', { comment: 'Legado público sem consentimento', comment_status: 'hidden', comment_public_opt_in: 'false' });
  assert.throws(() => api.Reviews.moderate('t', 'a', 'op_aprova_000000003', legacy.id, 'publish_comment', ''), e => e.code === 'FORBIDDEN', 'restaurar legado sem consentimento também é recusado');
  assert.equal(page(api).comments.total, 1);
});

test('P10: tornar privado — sai das consultas públicas, notas e texto intactos, média não muda, histórico registra, idempotente', () => {
  const { api, add, pub, row, changes } = setup();
  const keep = add('pro_1', { ...pub({ comment: 'Fica público' }), technical: '3', expectation: '3', service: '3' });
  const target = add('pro_1', pub({ comment: 'Vai ficar privado', technical: '5', expectation: '4', service: '5', client_user_id: 'cli_2' }));
  const before = plain(api.Reputation.summary('pro_1'));
  assert.equal(page(api).comments.total, 2);
  const res = plain(api.Reviews.withdrawPublic('cli_2', target.appointment_id));
  assert.equal(res.changed, true); assert.equal(res.review.visibility, 'private'); assert.equal(res.review.can_withdraw, false);
  const stored = row(target.id);
  assert.equal(stored.comment_public_opt_in, 'false'); assert.equal(stored.comment_status, 'private');
  assert.equal(stored.comment, 'Vai ficar privado', 'o texto é preservado');
  assert.deepEqual([stored.technical, stored.expectation, stored.service], ['5', '4', '5'], 'as notas não mudam');
  assert.deepEqual(page(api).comments.items.map(i => i.text), ['Fica público']);
  const afterSummary = plain(api.Reputation.summary('pro_1'));
  assert.equal(afterSummary.average, before.average, 'média inalterada'); assert.equal(afterSummary.count, before.count);
  const log = changes(target.id);
  assert.equal(log.length, 1); assert.equal(log[0].action, 'withdraw_consent'); assert.equal(log[0].actor_id, 'cli_2');
  assert.equal(JSON.parse(log[0].before_json).comment_public_opt_in, 'true'); assert.equal(JSON.parse(log[0].after_json).comment_public_opt_in, 'false');
  assert.equal(log[0].before_json.includes('Vai ficar'), false, 'o conteúdo do comentário não é duplicado no histórico');
  const again = plain(api.Reviews.withdrawPublic('cli_2', target.appointment_id));
  assert.equal(again.changed, false); assert.equal(changes(target.id).length, 1, 'idempotente: sem novo registro');
  assert.equal(row(keep.id).comment_status, 'public', 'não toca nas outras avaliações');
});

test('P11: a retirada vale mesmo se o cache falhar (o texto dos comentários nunca é cacheado)', () => {
  const { api, add, pub, h } = setup();
  const target = add('pro_1', pub({ comment: 'Retirado', client_user_id: 'cli_2' }));
  assert.equal(page(api).comments.total, 1);
  h.run('AppCache.remove = () => {}; AppCache.bumpPlatformVersion = () => {}; AppCache.bumpAnalyticsVersion = () => {};');
  api.Reviews.withdrawPublic('cli_2', target.appointment_id);
  assert.equal(page(api).comments.total, 0);
  assert.equal(JSON.stringify(plain(api.Reputation.summary('pro_1'))).includes('Retirado'), false);
});

test('P12: autorização — só o dono da avaliação retira; outro cliente, profissional e visitante são recusados', () => {
  const { api, add, pub, row } = setup();
  const target = add('pro_1', pub({ comment: 'Meu comentário' }));
  assert.throws(() => api.Reviews.withdrawPublic('cli_2', target.appointment_id), e => e.code === 'NOT_FOUND');
  assert.throws(() => api.Reviews.withdrawPublic('pro_1', target.appointment_id), e => e.code === 'FORBIDDEN');
  assert.throws(() => api.Reviews.withdrawPublic('visitante', target.appointment_id), e => e.code === 'UNAUTHORIZED');
  assert.throws(() => api.Reviews.withdrawPublic('cli_1', 'apt_inexistente'), e => e.code === 'NOT_FOUND');
  for (const bad of [null, '', 123, 'x'.repeat(101), {}]) assert.throws(() => api.Reviews.withdrawPublic('cli_1', bad), e => e.code === 'INVALID_INPUT');
  assert.equal(row(target.id).comment_status, 'public', 'nada mudou');
  assert.equal(plain(api.apiWithdrawReviewConsent('cli_2', target.appointment_id)).ok, false);
  assert.equal(plain(api.apiWithdrawReviewConsent('cli_1', target.appointment_id)).ok, true);
});

test('P13: aprovação pendente nunca restaura consentimento retirado (corrida moderação × retirada)', () => {
  const { api, open, row, h } = setup();
  const saved = plain(api.Reviews.save('cli_1', open(), { scores: ALL, comment: 'Corrida', comment_public_opt_in: true }));
  const id = saved.review.id;
  // A moderação registra a intenção (journal pendente) mas ainda não aplicou...
  const journal = { id: 'review_op_corrida_00000001', actor_id: 'adm', target_id: id, action: 'review_moderate', payload_json: JSON.stringify({ action: 'publish_comment', reason: '' }),
    before_json: JSON.stringify({ comment_status: 'private', review_status: 'active' }), status: 'pending', stage: 'intent', result_json: '', created_at: api.Utils.nowIso(), updated_at: api.Utils.nowIso() };
  api.DB.appendRows('ADMIN_OPERATIONS', [journal]);
  // ...e o cliente retira o consentimento antes da aplicação.
  api.Reviews.withdrawPublic('cli_1', saved.review.appointment_id);
  assert.throws(() => api.Reviews.moderate('t', 'a', 'op_corrida_00000001', id, 'publish_comment', ''), e => e.code === 'FORBIDDEN');
  const stored = row(id);
  assert.equal(stored.comment_status, 'private'); assert.equal(stored.comment_public_opt_in, 'false', 'o consentimento não volta');
  const op = api.DB.readByKey('ADMIN_OPERATIONS', 'id', 'review_op_corrida_00000001');
  assert.equal(op.status, 'failed', 'a operação não fica pendente em laço');
  assert.equal(api.Reviews.reconcilePending_().reconciled, 0);
  assert.equal(page(api).comments.total, 0);
  // Ordem inversa: aprovado primeiro, retirada depois — a retirada vence.
  const second = plain(api.Reviews.save('cli_2', open('pro_1', 'cli_2'), { scores: ALL, comment: 'Outra', comment_public_opt_in: true }));
  api.Reviews.moderate('t', 'a', 'op_ordem_inversa_00001', second.review.id, 'publish_comment', '');
  assert.equal(page(api).comments.total, 1);
  api.Reviews.withdrawPublic('cli_2', second.review.appointment_id);
  assert.equal(page(api).comments.total, 0);
});

test('P14: denúncia só de comentário público consentido; denunciado sai da página pública; o próprio profissional não denuncia', () => {
  const { api, add, pub, row } = setup();
  const ok = add('pro_1', pub({ comment: 'Ofensivo' }));
  const pending = add('pro_1', { comment: 'Pendente', comment_status: 'private', comment_public_opt_in: 'true' });
  const legacy = add('pro_1', { comment: 'Legado', comment_status: 'public', comment_public_opt_in: 'false' });
  assert.throws(() => api.Reviews.report('cli_2', pending.id, 'motivo válido'), e => e.code === 'NOT_FOUND');
  assert.throws(() => api.Reviews.report('cli_2', legacy.id, 'motivo válido'), e => e.code === 'NOT_FOUND');
  assert.throws(() => api.Reviews.report('pro_1', ok.id, 'motivo válido'), e => e.code === 'FORBIDDEN');
  assert.throws(() => api.Reviews.report('cli_2', ok.id, 'x'), e => e.code === 'INVALID_INPUT');
  assert.equal(plain(api.Reviews.report('cli_2', ok.id, 'conteúdo ofensivo')).reported, true);
  assert.equal(row(ok.id).comment_status, 'reported');
  assert.equal(page(api).comments.total, 0);
});

test('P15: painel do profissional — filtros, classificação correta (pendente ≠ privado), removido sem texto, sem dados pessoais', () => {
  const { api, add, pub } = setup();
  add('pro_1', pub({ comment: 'pub' }));
  add('pro_1', { comment: 'pend', comment_status: 'private', comment_public_opt_in: 'true' });
  add('pro_1', { comment: 'priv', comment_status: 'private', comment_public_opt_in: 'false' });
  add('pro_1', { comment: 'legado', comment_status: 'public', comment_public_opt_in: 'false' });
  add('pro_1', { comment: 'rep', comment_status: 'reported', comment_public_opt_in: 'true' });
  add('pro_1', { comment: 'texto removido pela moderação', comment_status: 'hidden', comment_public_opt_in: 'true' });
  add('pro_1', {});
  add('pro_2', { comment: 'de outro profissional', comment_status: 'private' });
  // páginas de 5: percorre todas (has_more) para conferir o conjunto completo
  const every = filter => { let items = [], page = 1, r; do { r = plain(api.Reviews.forProfessional('pro_1', page++, filter)); items = items.concat(r.items); } while (r.has_more); return { ...r, items }; };
  const all = every('all');
  assert.equal(plain(api.Reviews.forProfessional('pro_1', 1, 'all')).items.length, 5, 'primeira página com 5');
  const vis = all.items.map(i => i.visibility).sort();
  assert.deepEqual(vis, ['none', 'pending', 'private', 'private', 'public', 'removed', 'reported']);
  assert.equal(all.items.find(i => i.visibility === 'removed').comment, '', 'comentário removido não é reexibido');
  assert.deepEqual(all.summary.filters, { all: 7, public: 3, private: 2 });
  const onlyPublic = every('public');
  assert.deepEqual(onlyPublic.items.map(i => i.visibility).sort(), ['pending', 'public', 'reported']);
  const onlyPrivate = every('private');
  assert.deepEqual(onlyPrivate.items.map(i => i.comment).sort(), ['legado', 'priv']);
  assert.equal(onlyPrivate.total, 2);
  assert.throws(() => api.Reviews.forProfessional('pro_1', 1, 'tudo'), e => e.code === 'INVALID_INPUT');
  const json = JSON.stringify(all);
  for (const secret of ['Lucas', 'lucas@x.com', '+5584993334444', 'cli_1', 'client_user_id', 'appointment_id', 'de outro profissional']) assert.equal(json.includes(secret), false, secret);
  assert.deepEqual(Object.keys(all.items[0].scores).sort(), [...api.Reviews.FIELDS].sort());
});

test('P16: o profissional não altera notas, comentários nem consentimento: nenhuma rota de escrita aceita o token dele', () => {
  const { api, add, pub, row } = setup();
  const r = add('pro_1', { comment: 'Privado', comment_status: 'private', comment_public_opt_in: 'false' });
  assert.throws(() => api.Reviews.withdrawPublic('pro_1', r.appointment_id), e => e.code === 'FORBIDDEN');
  assert.throws(() => api.Reviews.save('pro_1', r.appointment_id, { scores: ALL }), e => e.code === 'FORBIDDEN');
  assert.throws(() => api.Reviews.moderate('pro_1', 'x', 'op_prof_000000000001', r.id, 'publish_comment', ''), e => e.code === 'FORBIDDEN' || e.code === 'NOT_FOUND' || e.code === 'INVALID_INPUT');
  assert.equal(row(r.id).comment_public_opt_in, 'false');
  assert.equal(row(r.id).comment_status, 'private');
});

test('P17: a mesma reputação em todo lugar; comentário removido/consentimento retirado não mexem na média, invalidar a avaliação sim', () => {
  const { api, add, pub, h } = setup();
  const a = add('pro_1', { ...pub({ comment: 'a' }), technical: '5', expectation: '5', service: '5' });
  const b = add('pro_1', { ...pub({ comment: 'b', client_user_id: 'cli_2' }), technical: '1', expectation: '1', service: '1' });
  const avg = () => ({ pub: page(api).summary.average, pro: plain(api.Reviews.forProfessional('pro_1', 1)).summary.average, rep: plain(api.Reputation.summary('pro_1')).average,
    catalog: plain(api.apiGetPublicReputation('rafael')).data.average });
  assert.deepEqual(avg(), { pub: 3, pro: 3, rep: 3, catalog: 3 });
  api.Reviews.withdrawPublic('cli_2', b.appointment_id);
  assert.deepEqual(avg(), { pub: 3, pro: 3, rep: 3, catalog: 3 }, 'retirar consentimento não altera a média');
  api.Reviews.moderate('t', 'a', 'op_oculta_0000000001', a.id, 'hide_comment', 'ofensivo (teste)');
  assert.deepEqual(avg(), { pub: 3, pro: 3, rep: 3, catalog: 3 }, 'remover comentário não altera a média');
  api.Reviews.moderate('t', 'a', 'op_invalida_000000001', b.id, 'invalidate', 'fraude (teste)');
  assert.deepEqual(avg(), { pub: 5, pro: 5, rep: 5, catalog: 5 }, 'invalidar a avaliação inteira altera a média');
});

test('P18: distribuição pública = regra documentada (média da avaliação arredondada, 1–5); fração não vira 5 estrelas cheias', () => {
  const { api, add } = setup();
  add('pro_1', { technical: '4', expectation: '4', service: '3' }); // 3,67 → 4
  add('pro_1', { technical: '5', expectation: '5', service: '5', client_user_id: 'cli_2' });
  add('pro_1', { technical: '2', expectation: '3', service: '2', client_user_id: 'cli_2' }); // 2,33 → 2
  const s = page(api).summary;
  assert.deepEqual(s.distribution, { 1: 0, 2: 1, 3: 0, 4: 1, 5: 1 });
  assert.equal(Object.values(s.distribution).reduce((a, b) => a + b, 0), s.count);
  assert.equal(s.average, 3.7, 'média geral = média das médias das avaliações');
  assert.deepEqual(Object.keys(s.categories), [...api.Reviews.FIELDS]);
  assert.equal(s.categories.hygiene.average, null);
});

test('P19: o texto do comentário é devolvido literalmente (sem HTML processado) e a fórmula de planilha é neutralizada na gravação', () => {
  const { api, open, h, row } = setup();
  const evil = [open(), open(), open()];
  const payloads = ['<img src=x onerror=alert(1)>', '=HYPERLINK("http://x","clique")', '+cmd|calc'];
  const ids = evil.map((apt, i) => plain(api.Reviews.save('cli_1', apt, { scores: ALL, comment: payloads[i], comment_public_opt_in: true })).review.id);
  // Chega ao navegador sempre como texto: nenhum campo contém HTML gerado pelo servidor.
  assert.ok(page(api).comments.items.map(i => i.text).includes(payloads[0]), 'publicado na gravação e devolvido como texto');
  // Fórmulas: o valor armazenado nunca começa com = + - @ sem o apóstrofo de proteção do Database.
  for (const [i, id] of ids.entries()) {
    const raw = h.sheets.get('REVIEWS').getDataRange().getValues().find(r => r.includes(id));
    assert.ok(raw, 'linha encontrada');
    const cell = raw.find(v => String(v).replace(/^'/, '') === payloads[i]);
    assert.ok(cell !== undefined, 'comentário gravado');
    if (/^[=+@-]/.test(payloads[i])) assert.equal(String(cell).startsWith("'"), true, 'fórmula neutralizada');
  }
});

test('P20: envio duplo (duplo clique/corrida): uma única avaliação, resposta idêntica na repetição, divergente recusada', () => {
  const { api, open, row } = setup();
  const apt = open();
  const first = plain(api.Reviews.save('cli_1', apt, { scores: ALL, comment: 'Uma vez só', comment_public_opt_in: true }));
  const second = plain(api.Reviews.save('cli_1', apt, { scores: ALL, comment: 'Uma vez só', comment_public_opt_in: true }));
  assert.equal(first.replayed, false); assert.equal(second.replayed, true);
  assert.equal(api.DB.readAll('REVIEWS').filter(r => r.appointment_id === apt).length, 1);
  assert.throws(() => api.Reviews.save('cli_1', apt, { scores: ALL, comment: 'Uma vez só', comment_public_opt_in: false }), e => e.code === 'ALREADY_REVIEWED', 'privacidade só muda pelo fluxo próprio');
  assert.throws(() => api.Reviews.save('cli_2', apt, { scores: ALL }), e => e.code === 'NOT_FOUND', 'atendimento de outra conta');
  assert.equal(row(first.review.id).comment_public_opt_in, 'true');
});

test('P21: área do cliente — visibilidade e ação de retirada só quando faz sentido; histórico não expõe dados de terceiros', () => {
  const { api, add, pub } = setup();
  const pubOne = add('pro_1', pub({ comment: 'público' }));
  const privOne = add('pro_1', { comment: 'privado', comment_status: 'private', comment_public_opt_in: 'false' });
  const none = add('pro_1', {});
  const list = plain(api.Reviews.mine('cli_1', 'history', 1));
  const vis = Object.fromEntries(list.items.map(i => [i.appointment_id, i.visibility]));
  assert.deepEqual(vis, { [pubOne.appointment_id]: 'public', [privOne.appointment_id]: 'private', [none.appointment_id]: 'none' });
  assert.equal(plain(api.Reviews.detail('cli_1', pubOne.appointment_id)).review.can_withdraw, true);
  assert.equal(plain(api.Reviews.detail('cli_1', privOne.appointment_id)).review.can_withdraw, false);
  assert.equal(plain(api.Reviews.detail('cli_1', none.appointment_id)).review.can_withdraw, false);
  assert.throws(() => api.Reviews.detail('cli_2', pubOne.appointment_id), e => e.code === 'NOT_FOUND');
  assert.equal(plain(api.Reviews.mine('cli_2', 'history', 1)).items.length, 0, 'outra conta não vê');
});

test('P22: o superadmin vê o estado de consentimento/visibilidade e nenhum dado a mais; legados continuam privados', () => {
  const { api, add, pub } = setup();
  add('pro_1', pub({ comment: 'ok' }));
  add('pro_1', { comment: 'legado', comment_status: 'public', comment_public_opt_in: 'false' });
  const list = plain(api.Reviews.adminList({}));
  assert.deepEqual(list.items.map(i => i.visibility).sort(), ['private', 'public']);
  assert.equal(list.items.every(i => typeof i.comment_public_opt_in === 'boolean'), true);
  assert.equal(JSON.stringify(list).includes('lucas@x.com'), false);
});

test('P23: legado — nenhuma avaliação histórica é alterada ao abrir páginas/painéis (somente leitura)', () => {
  const { api, add, pub } = setup();
  add('pro_1', { comment: 'legado', comment_status: 'public', comment_public_opt_in: 'false' });
  add('pro_1', { comment: 'pendente legado', comment_status: 'private', comment_public_opt_in: 'true' });
  add('pro_1', { comment: 'removido legado', comment_status: 'hidden', comment_public_opt_in: 'false' });
  const snap = JSON.stringify(plain(api.DB.readAll('REVIEWS')));
  page(api); api.Reviews.forProfessional('pro_1', 1); api.Reviews.adminList({}); api.Reviews.mine('cli_1', 'history', 1);
  assert.equal(JSON.stringify(plain(api.DB.readAll('REVIEWS'))), snap);
  assert.equal(api.DB.readAll('REVIEW_CHANGES').length, 0);
  assert.equal(page(api).comments.total, 0, 'nenhum legado ficou público sem consentimento + aprovação');
});

test('P24: desempenho sintético — a resposta da página pública tem tamanho constante (5 itens) com 10/100/1000 avaliações', () => {
  const sizes = {};
  for (const total of [10, 100, 1000]) {
    const { api, add, pub, h } = setup();
    for (let i = 0; i < total; i++) add('pro_1', pub({ comment: 'Comentário número ' + i, client_user_id: i % 2 ? 'cli_1' : 'cli_2' }), { appointment_date: '2026-11-10' });
    api.Reputation.summary('pro_1'); // resumo em cache (caminho comum)
    const t0 = process.hrtime.bigint();
    const res = page(api);
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    sizes[total] = { bytes: JSON.stringify(res).length, items: res.comments.items.length, total: res.comments.total, ms: Math.round(ms) };
    assert.equal(res.comments.items.length, 5);
    assert.equal(res.comments.total, total);
  }
  assert.ok(sizes[1000].bytes < sizes[10].bytes * 2 + 400, 'o tamanho da resposta não cresce com o volume: ' + JSON.stringify(sizes));
  console.log('P24 medição sintética (simulação, não é Apps Script real): ' + JSON.stringify(sizes));
});

test('P25: entrada de cache antiga (v1, com texto de comentário) nunca é servida pela versão nova', () => {
  const { api, add, pub } = setup();
  add('pro_1', pub({ comment: 'Aprovado' }));
  api.AppCache.put('reputation_v1_pro_1', { count: 99, average: 1, comments: [{ id: 'x', text: 'TEXTO_DO_CACHE_ANTIGO' }] }, 300);
  const json = JSON.stringify(plain(api.Reputation.summary('pro_1')));
  assert.equal(json.includes('TEXTO_DO_CACHE_ANTIGO'), false);
  assert.equal(plain(api.Reputation.summary('pro_1')).count, 1, 'recalculado da planilha, não do cache antigo');
});

test('P26: o perfil/catálogo público (toPublicView) leva só agregados de reputação, nunca texto de comentário', () => {
  const { h, api, add, pub } = setup();
  add('pro_1', pub({ comment: 'COMENTARIO_NO_CATALOGO' }));
  h.run('this.UsersApi = Users;');
  const user = api.DB.readByKey('USERS', 'user_id', 'pro_1');
  const view = plain(h.context.UsersApi.toPublicView(user));
  assert.equal(JSON.stringify(view).includes('COMENTARIO_NO_CATALOGO'), false);
  assert.equal('comments' in view.reputation, false);
});

test('P30: política de publicação — cada situação de envio resulta no estado esperado e a reputação reflete na hora', () => {
  const { api, open, row } = setup();
  const save = payload => plain(api.Reviews.save('cli_1', open(), payload));
  const before = plain(api.Reputation.summary('pro_1'));
  const withConsent = save({ scores: ALL, comment: 'Excelente', comment_public_opt_in: true });
  assert.equal(row(withConsent.review.id).comment_status, 'public');
  const noConsent = save({ scores: ALL, comment: 'Reservado' });
  assert.equal(row(noConsent.review.id).comment_status, 'private'); assert.equal(noConsent.review.visibility, 'private');
  const scoreOnly = save({ scores: ALL });
  assert.equal(scoreOnly.review.visibility, 'none'); assert.equal(row(scoreOnly.review.id).comment_status, 'private');
  assert.deepEqual(page(api).comments.items.map(i => i.text), ['Excelente'], 'só o comentário consentido é público');
  assert.equal(plain(api.Reputation.summary('pro_1')).count, before.count + 3, 'as três notas entram na reputação válida');
  // o cliente não escolhe o estado de moderação
  const forged = save({ scores: ALL, comment: 'Forjado', comment_public_opt_in: true, comment_status: 'hidden', review_status: 'invalid' });
  assert.equal(row(forged.review.id).comment_status, 'public'); assert.equal(row(forged.review.id).review_status, 'active');
});

test('P31: denúncia leva à moderação e retira o comentário; consentimento retirado tira na hora; restaurar a nota não republica', () => {
  const { api, open, row } = setup();
  const saved = plain(api.Reviews.save('cli_1', open(), { scores: ALL, comment: 'Vai ser denunciado', comment_public_opt_in: true }));
  assert.equal(page(api).comments.total, 1);
  api.Reviews.report('cli_2', saved.review.id, 'Conteúdo inadequado');
  assert.equal(row(saved.review.id).comment_status, 'reported'); assert.equal(page(api).comments.total, 0);
  const second = plain(api.Reviews.save('cli_1', open(), { scores: ALL, comment: 'Retirado depois', comment_public_opt_in: true }));
  assert.equal(page(api).comments.total, 1);
  api.Reviews.withdrawPublic('cli_1', second.review.appointment_id);
  assert.equal(page(api).comments.total, 0, 'retirada vale na leitura seguinte');
  api.Reviews.moderate('t', 'a', 'op_inval_0000000001', second.review.id, 'invalidate', 'Atendimento contestado');
  api.Reviews.moderate('t', 'a', 'op_restore_00000001', second.review.id, 'restore', '');
  assert.equal(row(second.review.id).review_status, 'active');
  assert.equal(row(second.review.id).comment_status, 'private', 'restaurar a nota não equivale a autorizar a publicação');
  assert.equal(page(api).comments.total, 0);
});

test('P32: reconciliação dos comentários antigos — dry-run não grava, só elegíveis são publicados, ambíguos ficam de fora, idempotente e reversível', () => {
  const { api, add, row, changes } = setup();
  const eligible = add('pro_1', { comment: 'Antigo aguardando', comment_status: 'private', comment_public_opt_in: 'true' });
  const eligible2 = add('pro_1', { comment: 'Outro antigo', comment_status: 'private', comment_public_opt_in: 'true', client_user_id: 'cli_2' });
  const privateOnly = add('pro_1', { comment: 'Privado', comment_status: 'private', comment_public_opt_in: 'false' });
  const hidden = add('pro_1', { comment: 'Ocultado', comment_status: 'hidden', comment_public_opt_in: 'true' });
  const reported = add('pro_1', { comment: 'Denunciado', comment_status: 'reported', comment_public_opt_in: 'true' });
  const invalid = add('pro_1', { comment: 'Inválida', comment_status: 'private', comment_public_opt_in: 'true', review_status: 'invalid' });
  const ambiguous = add('pro_1', { comment: 'Já moderada antes', comment_status: 'private', comment_public_opt_in: 'true' });
  api.DB.appendRows('REVIEW_CHANGES', [{ id: 'rvc_x', review_id: ambiguous.id, actor_id: 'adm', action: 'hide_comment', before_json: '{}', after_json: '{}', reason: 'x', created_at: '2026-01-01T00:00:00' }]);
  const badAppt = add('pro_1', { comment: 'Atendimento não concluído', comment_status: 'private', comment_public_opt_in: 'true' }, { status: 'cancelled' });
  const sem = add('pro_1', { comment: '', comment_status: 'private', comment_public_opt_in: 'false' });

  const dry = plain(api.Reviews.reconcileLegacy());
  assert.equal(dry.dry_run, true); assert.equal(dry.eligible, 2);
  assert.deepEqual(dry.excluded, { sem_consentimento: 1, ocultada_pela_moderacao: 1, denunciada: 1, avaliacao_invalida: 1, historico_ambiguo: 1, atendimento_invalido: 1, sem_comentario: 1 });
  assert.equal(row(eligible.id).comment_status, 'private', 'dry-run não grava nada');
  assert.equal(changes(eligible.id).length, 0);

  const done = plain(api.Reviews.reconcileLegacy({ apply: true, actor_id: 'adm', limit: 1 }));
  assert.equal(done.applied, 1); assert.equal(done.remaining, 1, 'lote de 1');
  const done2 = plain(api.Reviews.reconcileLegacy({ apply: true, actor_id: 'adm', limit: 10 }));
  assert.equal(done2.applied, 1); assert.equal(done2.remaining, 0);
  const again = plain(api.Reviews.reconcileLegacy({ apply: true, actor_id: 'adm' }));
  assert.equal(again.applied, 0, 'idempotente'); assert.equal(again.eligible, 0);
  assert.equal(row(eligible.id).comment_status, 'public'); assert.equal(row(eligible2.id).comment_status, 'public');
  [privateOnly, hidden, reported, invalid, ambiguous, badAppt, sem].forEach(r => assert.notEqual(row(r.id).comment_status === 'public' && r.id !== hidden.id, true, r.id));
  assert.equal(row(hidden.id).comment_status, 'hidden'); assert.equal(row(reported.id).comment_status, 'reported');
  assert.equal(changes(eligible.id).map(c => c.action).join(), 'reconcile_public');
  assert.equal(page(api).comments.total, 2);

  // Reversão: só onde nada mudou depois
  api.Reviews.withdrawPublic('cli_2', eligible2.appointment_id);
  const rb = plain(api.Reviews.rollbackReconciliation());
  assert.equal(rb.dry_run, true); assert.equal(rb.revertable, 1); assert.equal(rb.skipped_changed_later, 1, 'o consentimento retirado depois não é sobrescrito');
  const rb2 = plain(api.Reviews.rollbackReconciliation({ apply: true, actor_id: 'adm' }));
  assert.equal(rb2.reverted, 1); assert.equal(row(eligible.id).comment_status, 'private');
  assert.equal(plain(api.Reviews.rollbackReconciliation({ apply: true })).reverted, 0, 'idempotente');
});

test('P33: lista administrativa por segmento (publicadas/privadas/sinalizadas/ocultadas/inválidas), contadores, ordenação e páginas 20/50', () => {
  const { api, add, pub } = setup();
  add('pro_1', pub({ comment: 'Publicada', comment_status: 'public', comment_public_opt_in: 'true' }));
  add('pro_1', pub({ comment: 'Privada', comment_status: 'private', comment_public_opt_in: 'false' }));
  add('pro_1', pub({ comment: 'Denunciada', comment_status: 'reported', comment_public_opt_in: 'true' }));
  add('pro_1', pub({ comment: 'Oculta', comment_status: 'hidden', comment_public_opt_in: 'true' }));
  add('pro_1', pub({ comment: 'Inválida', comment_status: 'private', comment_public_opt_in: 'false', review_status: 'invalid' }));
  const all = plain(api.Reviews.adminList({}));
  assert.equal(all.total, 5);
  assert.deepEqual(all.counts, { all: 5, published: 1, private: 1, flagged: 1, hidden: 1, invalid: 1 });
  const textOf = seg => plain(api.Reviews.adminList({ segment: seg })).items.map(i => i.comment).join();
  assert.equal(textOf('published'), 'Publicada');
  assert.equal(textOf('private'), 'Privada');
  assert.equal(textOf('flagged'), 'Denunciada');
  assert.equal(textOf('hidden'), 'Oculta');
  assert.equal(textOf('invalid'), 'Inválida');
  assert.equal(plain(api.Reviews.adminList({ segment: 'qualquer' })).segment, 'all', 'segmento desconhecido cai em Todas');
  assert.equal(all.summary.exceptions, 1, 'exceções = sinalizadas, não "pendentes de aprovação"');
  assert.equal(all.summary.awaiting_reconciliation, 0);
  const sorted = plain(api.Reviews.adminList({ sort: 'oldest' }));
  assert.equal(sorted.sort, 'oldest');
  assert.equal(plain(api.Reviews.adminList({ sort: 'x;drop' })).sort, 'newest');
  assert.equal(plain(api.Reviews.adminList({ limit: 50 })).limit, 50);
  assert.equal(plain(api.Reviews.adminList({ limit: 7 })).limit, 20);
});

test('P34: análise de reputação traz denominadores, distribuição e ranking só com 3+ avaliações; é opcional', () => {
  const { api, add, pub } = setup();
  add('pro_1', pub({ comment: 'a', comment_status: 'public', comment_public_opt_in: 'true' }));
  add('pro_1', pub({}));
  add('pro_1', pub({}));
  const plainList = plain(api.Reviews.adminList({}));
  assert.equal(plainList.analytics, undefined, 'só quando pedida');
  const a = plain(api.Reviews.adminList({ analytics: true })).analytics;
  assert.equal(a.denominators.all, 3);
  assert.equal(Object.values(a.distribution).reduce((x, y) => x + y, 0), a.denominators.rated);
  assert.equal(a.comments.public, 1);
  assert.equal(a.minimum_reviews, 3);
  assert.ok(a.categories.every(c => c.count <= a.denominators.valid));
  assert.equal(a.best.every(p => p.count >= 3), true);
});
