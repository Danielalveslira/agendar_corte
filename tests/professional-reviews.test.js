const test = require('node:test');
const assert = require('node:assert/strict');
const { createHarness } = require('./helpers/harness');

const FILES = ['Utils.gs', 'Cache.gs', 'Database.gs', 'Validation.gs', 'Security.gs', 'AdminAudit.gs', 'Reputation.gs', 'Reviews.gs', 'Code.gs'];
const plain = v => JSON.parse(JSON.stringify(v));

function setup() {
  const h = createHarness({ files: FILES });
  h.run('this.api = {DB, Utils, Reputation, Reviews, apiGetProfessionalReviews};');
  const api = h.context.api;
  api.DB.ensureInitialized(true);
  const now = api.Utils.nowIso();
  api.DB.appendRows('USERS', [
    { user_id: 'pro_1', name: 'Rafael', email: 'r@x.com', role: 'professional', status: 'active', slug: 'rafael', created_at: now, updated_at: now },
    { user_id: 'pro_2', name: 'Outro', email: 'o@x.com', role: 'professional', status: 'active', slug: 'outro', created_at: now, updated_at: now },
    { user_id: 'cli_1', name: 'Lucas Cliente Silva', email: 'lucas@x.com', phone: '+5584993334444', role: 'client', status: 'active', created_at: now, updated_at: now }
  ]);
  let n = 0;
  const add = (pro, extra = {}, apptExtra = {}) => {
    n++;
    const appointment_id = 'apt' + n;
    api.DB.appendRows('APPOINTMENTS', [{ appointment_id, user_id: pro, client_user_id: 'cli_1', customer_name: 'Lucas Cliente Silva', customer_phone: '+5584993334444',
      appointment_date: '2026-11-' + String(10 + (n % 15)).padStart(2, '0'), start_time: '09:00', end_time: '09:30', status: 'completed', service_id: 's1',
      service_name: 'Corte', created_at: now, updated_at: now, ...apptExtra }]);
    api.DB.appendRows('REVIEWS', [{ id: 'rev' + n, appointment_id, user_id: pro, client_user_id: 'cli_1', technical: '5', expectation: '5', service: '4', environment: '', hygiene: '',
      punctuality: '', value: '', comment: '', comment_status: 'private', review_status: 'active', created_at: '2026-12-' + String(n % 28 + 1).padStart(2, '0') + 'T10:00:00',
      updated_at: now, comment_public_opt_in: 'false', ...extra }]);
    return 'rev' + n;
  };
  return { h, api, add };
}

test('R-rev: o profissional vê só as próprias avaliações, com a mesma nota do perfil público e sem dados pessoais', () => {
  const { api, add } = setup();
  add('pro_1'); add('pro_1', { technical: '3', expectation: '3', service: '3' }); add('pro_2', { technical: '1', expectation: '1', service: '1' });
  const res = plain(api.Reviews.forProfessional('pro_1', 1));
  assert.equal(res.total, 2);
  assert.equal(res.summary.count, 2);
  const pub = plain(api.Reputation.summary('pro_1'));
  assert.equal(res.summary.average, pub.average, 'mesma regra do perfil público e da IA');
  assert.deepEqual(res.summary.distribution, pub.distribution);
  assert.equal(res.summary.categories.technical.average, pub.categories.technical.average);
  const json = JSON.stringify(res);
  for (const secret of ['lucas@x.com', '+5584993334444', 'Lucas', 'cli_1', 'client_user_id', 'pro_2', 'appointment_id', 'rev3']) assert.equal(json.includes(secret), false, 'expõe ' + secret);
  // Contrato de privacidade (reformulação das avaliações): sem nome do serviço; com notas por categoria e estado de visibilidade.
  assert.deepEqual(Object.keys(res.items[0]).sort(), ['average', 'comment', 'date', 'id', 'scores', 'visibility']);
});

test('R-rev: o dono vem da sessão — cliente e visitante são recusados e nenhum id do pedido é aceito', () => {
  const { api, add } = setup();
  add('pro_1');
  assert.throws(() => api.Reviews.forProfessional('cli_1', 1), e => e.code === 'FORBIDDEN');
  assert.throws(() => api.Reviews.forProfessional('desconhecido', 1), e => e.code === 'UNAUTHORIZED');
  assert.equal(api.Reviews.forProfessional.length, 4, 'assinatura: token, página, filtro e ordenação (nenhum id de profissional/cliente)');
  const other = plain(api.Reviews.forProfessional('pro_2', 1));
  assert.equal(other.total, 0); assert.equal(other.items.length, 0);
  const viaApi = plain(api.apiGetProfessionalReviews('pro_1', 1));
  assert.equal(viaApi.ok, true); assert.equal(viaApi.data.total, 1);
  assert.equal(plain(api.apiGetProfessionalReviews('cli_1', 1)).ok, false);
});

test('R-rev: o profissional vê o comentário privado dos próprios clientes (rotulado), nunca o de outro; inválidas, não concluídas e duplicadas não contam', () => {
  const { api, add } = setup();
  add('pro_1', { comment: 'Excelente atendimento.', comment_status: 'public', comment_public_opt_in: 'true' });
  add('pro_1', { comment: 'Segredo do cliente', comment_status: 'private' });
  add('pro_1', { comment: 'Denunciado', comment_status: 'reported', comment_public_opt_in: 'true' });
  add('pro_2', { comment: 'Segredo de outro profissional', comment_status: 'private' });
  add('pro_1', { review_status: 'invalid' });
  add('pro_1', {}, { status: 'cancelled' });
  add('pro_1', { technical: '', expectation: '', service: '' });
  // Segunda linha para o mesmo atendimento (não deve contar duas vezes).
  api.DB.appendRows('REVIEWS', [{ ...api.DB.readAll('REVIEWS')[0], id: 'dup1' }]);
  const res = plain(api.Reviews.forProfessional('pro_1', 1));
  assert.equal(res.total, 3);
  assert.equal(res.total, 3);
  assert.deepEqual(res.items.map(i => i.comment).sort(), ['Denunciado', 'Excelente atendimento.', 'Segredo do cliente']);
  assert.deepEqual(res.items.map(i => i.visibility).sort(), ['private', 'public', 'reported']);
  assert.equal(JSON.stringify(res).includes('de outro profissional'), false);
  assert.equal(res.summary.count, 3, 'contagem do resumo = lista (mesma regra de elegibilidade)');
});

test('R-rev: paginação de 5 em 5, ordem da mais recente, sem repetir itens, página inválida limitada', () => {
  const { api, add } = setup();
  for (let i = 0; i < 23; i++) add('pro_1');
  const pages = [1, 2, 3, 4, 5].map(n => plain(api.Reviews.forProfessional('pro_1', n)));
  assert.deepEqual(pages.map(p => p.items.length), [5, 5, 5, 5, 3]);
  assert.deepEqual(pages.map(p => p.has_more), [true, true, true, true, false]);
  const all = pages.flatMap(p => p.items);
  assert.equal(new Set(all.map(i => i.id)).size, 23);
  const dates = all.map(i => i.date);
  assert.deepEqual(dates, [...dates].sort().reverse());
  assert.equal(plain(api.Reviews.forProfessional('pro_1', -5)).page, 1);
  assert.equal(plain(api.Reviews.forProfessional('pro_1', 'x')).page, 1);
});

test('R-rev: sem avaliações não há média (nunca zero) e uma nova avaliação aparece após a invalidação do cache', () => {
  const { api, add } = setup();
  const empty = plain(api.Reviews.forProfessional('pro_1', 1));
  assert.equal(empty.summary.count, 0); assert.equal(empty.summary.average, null); assert.equal(empty.total, 0); assert.equal(empty.has_more, false);
  assert.equal(plain(api.Reviews.forProfessional('pro_1', 1)).summary.average, null, 'resumo vazio fica em cache');
  add('pro_1');
  api.Reputation.invalidate('pro_1'); // o mesmo que Reviews.save faz ao gravar
  const after = plain(api.Reviews.forProfessional('pro_1', 1));
  assert.equal(after.summary.count, 1); assert.equal(after.total, 1); assert.ok(after.summary.average > 0);
});

test('R-rev: categorias sem nota ficam nulas e nenhuma estrutura nova de avaliações foi criada', () => {
  const { api, add } = setup();
  add('pro_1');
  const res = plain(api.Reviews.forProfessional('pro_1', 1));
  assert.equal(res.summary.categories.technical.count, 1);
  assert.equal(res.summary.categories.hygiene.average, null);
  assert.equal(res.summary.categories.hygiene.count, 0);
  assert.deepEqual(Object.keys(plain(api.DB.SCHEMA || {})).filter(k => /REVIEW/.test(k)).sort(), ['REVIEWS', 'REVIEW_CHANGES'], 'sem tabela nova de avaliações');
});

/* ---------- Minhas avaliações: ordenação, contrato das notas por categoria e compatibilidade com avaliações antigas ---------- */
test('R-sort: a ordenação vale para TODAS as avaliações elegíveis antes de paginar (maior nota, menor nota, mais recentes); empate → mais recente', () => {
  const { api, add } = setup();
  // 12 avaliações: médias 1..5 repetidas, datas distintas
  const marks = [5, 1, 3, 4, 2, 5, 3, 1, 4, 2, 5, 3];
  marks.forEach(m => add('pro_1', { technical: String(m), expectation: String(m), service: String(m) }));
  const pages = (sort) => { const out = []; let p = 1, r; do { r = plain(api.Reviews.forProfessional('pro_1', p++, 'all', sort)); assert.equal(r.sort, sort); out.push(...r.items); } while (r.has_more); return out; };
  const high = pages('high'), low = pages('low'), recent = pages('recent');
  assert.equal(high.length, 12); assert.equal(low.length, 12); assert.equal(recent.length, 12);
  assert.deepEqual(high.map(i => i.average), [...marks].sort((a, b) => b - a), 'maior nota primeiro, atravessando as páginas');
  assert.deepEqual(low.map(i => i.average), [...marks].sort((a, b) => a - b), 'menor nota primeiro, atravessando as páginas');
  // a melhor nota de TODO o conjunto já está na 1ª página (não só entre os 5 mais recentes)
  assert.equal(plain(api.Reviews.forProfessional('pro_1', 1, 'all', 'high')).items[0].average, 5);
  assert.equal(plain(api.Reviews.forProfessional('pro_1', 1, 'all', 'low')).items[0].average, 1);
  // empate: dentro da mesma nota, o mais recente primeiro
  const fives = high.filter(i => i.average === 5).map(i => i.date); assert.deepEqual(fives, [...fives].sort().reverse());
  // sem repetição entre páginas e mesmo conjunto
  assert.equal(new Set(high.map(i => i.id)).size, 12); assert.deepEqual(high.map(i => i.id).sort(), recent.map(i => i.id).sort());
  // padrão e valores inválidos
  assert.equal(plain(api.Reviews.forProfessional('pro_1', 1)).sort, 'recent'); assert.equal(plain(api.Reviews.forProfessional('pro_1', 1, 'all', '')).sort, 'recent');
  for (const bad of ['highest', 'asc', 'DROP', 1]) assert.throws(() => api.Reviews.forProfessional('pro_1', 1, 'all', bad), e => e.code === 'INVALID_INPUT', String(bad));
  // a ordenação combina com o filtro
  const { api: a2, add: add2 } = setup();
  add2('pro_1', { technical: '2', expectation: '2', service: '2', comment: 'p1', comment_status: 'public', comment_public_opt_in: 'true' });
  add2('pro_1', { technical: '5', expectation: '5', service: '5', comment: 'p2', comment_status: 'public', comment_public_opt_in: 'true' });
  add2('pro_1', { technical: '4', expectation: '4', service: '4', comment: 'v1', comment_status: 'private', comment_public_opt_in: 'false' });
  assert.deepEqual(plain(a2.Reviews.forProfessional('pro_1', 1, 'public', 'high')).items.map(i => i.average), [5, 2]);
  assert.deepEqual(plain(a2.Reviews.forProfessional('pro_1', 1, 'private', 'low')).items.map(i => i.average), [4]);
});

test('R-scores: notas por categoria vêm da própria avaliação — inteiro 1..5 ou null (nunca zero, NaN, média geral ou texto)', () => {
  const { api, add } = setup();
  // 1) avaliação completa  2) só 3 categorias (antiga)  3) células sujas (lixo, 0, 9, decimal, espaço)
  add('pro_1', { technical: '5', expectation: '5', service: '4', environment: '4', hygiene: '5', punctuality: '5', value: '5' });
  add('pro_1', {});
  add('pro_1', { technical: '4', expectation: 'abc', service: '0', environment: '9', hygiene: '3.5', punctuality: ' ', value: '2' });
  const items = plain(api.Reviews.forProfessional('pro_1', 1, 'all', 'recent')).items;
  const byId = Object.fromEntries(items.map(i => [i.id, i.scores]));
  assert.deepEqual(byId.rev1, { technical: 5, expectation: 5, service: 4, environment: 4, hygiene: 5, punctuality: 5, value: 5 });
  assert.deepEqual(byId.rev2, { technical: 5, expectation: 5, service: 4, environment: null, hygiene: null, punctuality: null, value: null }, 'categoria não avaliada = null (não se aplica), nunca 0');
  assert.deepEqual(byId.rev3, { technical: 4, expectation: null, service: null, environment: null, hygiene: null, punctuality: null, value: 2 }, 'valor inválido nunca vira número inventado');
  for (const i of items) for (const v of Object.values(i.scores)) assert.ok(v === null || (Number.isInteger(v) && v >= 1 && v <= 5), 'nota ' + v);
  assert.equal(JSON.stringify(items).includes('NaN'), false);
  // nada foi reescrito na planilha
  assert.equal(api.DB.readAll('REVIEWS').find(r => r.id === 'rev3').expectation, 'abc');
  // células numéricas (como o Sheets devolve) e texto dão a mesma nota
  api.DB.updateRowByKey('REVIEWS', 'id', 'rev1', { technical: 3, service: 2 });
  const again = plain(api.Reviews.forProfessional('pro_1', 1, 'all', 'recent')).items.find(i => i.id === 'rev1').scores;
  assert.equal(again.technical, 3); assert.equal(again.service, 2);
});

test('R-scores: o contrato lista as sete categorias em TODA avaliação (o front distingue "não se aplica" de "indisponível")', () => {
  const { api, add } = setup();
  add('pro_1');
  const [item] = plain(api.Reviews.forProfessional('pro_1', 1)).items;
  assert.deepEqual(Object.keys(item.scores).sort(), [...api.Reviews.FIELDS].sort());
  assert.equal(typeof item.average, 'number');
});

test('R-sort: isolamento — ordenar/filtrar nunca traz avaliações de outro profissional nem dados pessoais', () => {
  const { api, add } = setup();
  add('pro_1', { technical: '1', expectation: '1', service: '1' });
  add('pro_2', { technical: '5', expectation: '5', service: '5', comment: 'segredo do outro', comment_status: 'private' });
  for (const sort of ['recent', 'high', 'low']) for (const filter of ['all', 'public', 'private']) {
    const res = plain(api.Reviews.forProfessional('pro_1', 1, filter, sort)), json = JSON.stringify(res);
    assert.equal(json.includes('segredo do outro'), false); assert.equal(json.includes('rev2'), false);
    assert.ok(res.items.every(i => i.average === 1), sort + '/' + filter);
    for (const secret of ['lucas@x.com', 'cli_1', 'client_user_id', 'appointment_id']) assert.equal(json.includes(secret), false, secret);
  }
});
