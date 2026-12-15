const test = require('node:test');
const assert = require('node:assert/strict');
const { createHarness, extractScript } = require('./helpers/harness');
const vm = require('node:vm');

const FILES = ['Utils.gs', 'Cache.gs', 'Database.gs', 'Validation.gs', 'Security.gs', 'AdminAudit.gs', 'Reputation.gs',
  'Payments.gs', 'Analytics.gs', 'AnalyticsAI.gs'];

function setup(aiReply) {
  const calls = { ai: 0, prompts: [] };
  const h = createHarness({
    files: FILES,
    globals: {
      AiAssistant: {
        businessMessage: (messages) => { calls.ai++; calls.prompts.push(messages); if (aiReply instanceof Error) throw aiReply; return { content: aiReply }; }
      }
    }
  });
  h.run('this.api = {DB, Utils, Analytics, AnalyticsAI, Auth, Reputation};');
  const { DB, Utils } = h.context.api;
  DB.ensureInitialized(true);
  const today = Utils.todayStr();
  const base = { created_at: Utils.nowIso(), updated_at: Utils.nowIso() };
  DB.appendRows('USERS', [{ user_id: 'pro_1', name: 'Rafael', email: 'r@x.com', role: 'professional', status: 'active', slug: 'rafael', ...base }]);
  const apt = (id, date, status, service, extra) => Object.assign({ appointment_id: id, user_id: 'pro_1', client_user_id: 'cli_' + id, customer_name: 'Cliente ' + id,
    appointment_date: date, start_time: '09:00', end_time: '09:30', status, service_id: service, service_name: 'Serviço ' + service, completed_at: status === 'completed' ? date + 'T10:00:00.000Z' : '', ...base }, extra || {});
  const pay = (id, appointment, amount, date) => ({ id, user_id: 'pro_1', appointment_id: appointment, amount, method: 'pix', date, created_at: base.created_at, recorded_by: 'pro_1' });
  const d = n => Utils.addDays(today, n);
  DB.appendRows('APPOINTMENTS', [
    apt('a1', today, 'completed', 'corte'),
    apt('a2', d(-2), 'completed', 'corte'),
    apt('a3', d(-3), 'completed', 'barba'),
    apt('a4', d(-20), 'completed', 'corte'),              // fora de 7 dias
    apt('a5', d(2), 'scheduled', 'corte'),                // futuro: nunca entra
    apt('a6', d(1), 'completed', 'corte'),                // concluído com data futura: nunca entra
    apt('a7', d(-1), 'cancelled', 'corte')
  ]);
  DB.appendRows('PAYMENTS', [
    pay('p1', 'a1', '50.00', today), pay('p2', 'a2', '40.00', d(-2)), pay('p3', 'a3', '30.00', d(-3)),
    pay('p4', 'a4', '99.00', d(-20)), pay('p6', 'a6', '77.00', d(1))
  ]);
  return { h, api: h.context.api, today, d, calls };
}
const plain = v => JSON.parse(JSON.stringify(v));

test('Só os cinco períodos da tela são aceitos; períodos antigos (ontem, 30 dias, ano) foram removidos', () => {
  const { api } = setup();
  for (const period of ['today', '7d', 'month', 'last_month']) assert.equal(api.Analytics.getForUser({ user_id: 'pro_1' }, { period }).filters.period, period);
  const custom = api.Analytics.getForUser({ user_id: 'pro_1' }, { period: 'custom', start: '2026-12-01', end: '2026-12-10' });
  assert.deepEqual(plain(custom.filters), { period: 'custom', start: '2026-12-01', end: '2026-12-10' });
  for (const period of ['yesterday', '30d', 'year', 'all']) assert.throws(() => api.Analytics.getForUser({ user_id: 'pro_1' }, { period }), err => err.code === 'INVALID_INPUT');
  assert.throws(() => api.Analytics.getForUser({ user_id: 'pro_1' }, { period: 'custom', start: '2026-12-10', end: '2026-12-01' }), err => err.code === 'INVALID_INPUT');
  assert.throws(() => api.Analytics.getForUser({ user_id: 'pro_1' }, { period: 'custom', start: '2024-01-01', end: '2026-12-10' }), err => err.code === 'INVALID_INPUT');
});

test('Indicadores seguem as fórmulas exibidas: recebido confirmado, concluídos no período, ticket = recebido ÷ recebimentos', () => {
  const { api } = setup();
  const r = api.Analytics.getForUser({ user_id: 'pro_1' }, { period: '7d' });
  assert.equal(r.metrics.received.value, 12000, 'R$ 50 + 40 + 30; ignora fora do período e recebimento futuro');
  assert.equal(r.metrics.received.count, 3);
  assert.equal(r.metrics.completed, 3, 'a4 (fora do período), a5 (agendado) e a6 (data futura) não contam');
  assert.equal(r.metrics.ticket, 4000);
  assert.equal(r.metrics.occupancy, undefined);
  const wd = (s) => (new Date(s + 'T00:00:00Z').getUTCDay() + 6) % 7;
  assert.equal(r.metrics.weekday.reduce((sum, w) => sum + w.count, 0), 3);
  assert.equal(r.metrics.weekday[wd(r.today)].count >= 1, true);
});

test('Sem recebimentos o ticket é nulo e nunca zero; sem avaliações a nota é nula e nunca zero', () => {
  const { api } = setup();
  const r = api.Analytics.getForUser({ user_id: 'pro_1' }, { period: 'custom', start: '2020-01-01', end: '2020-01-31' });
  assert.equal(r.metrics.ticket, null);
  assert.equal(r.metrics.received.value, 0);
  assert.equal(r.reputation.average, null);
  assert.equal(r.reputation.count, 0);
  assert.deepEqual(plain(r.deltas), {}, 'sem histórico anterior não há variação inventada');
  assert.equal(r.comparison, null);
});

test('Resposta ao navegador não carrega dados que nenhuma tela usa', () => {
  const { api } = setup();
  const r = api.Analytics.getForUser({ user_id: 'pro_1' }, { period: '7d' });
  assert.deepEqual(Object.keys(r.reputation).sort(), ['average', 'count']);
  assert.equal('previous' in r, false);
  assert.deepEqual(Object.keys(r.metrics).sort(), ['completed', 'received', 'ticket', 'weekday']);
  for (const point of r.series) assert.deepEqual(Object.keys(point).sort(), ['future', 'label', 'received']);
  assert.ok(r.services.length <= 8);
  assert.deepEqual(plain(r.services.map(s => [s.name, s.count])), [['Serviço corte', 2], ['Serviço barba', 1]]);
  assert.equal(r.services.every(s => s.count > 0), true, 'serviços do catálogo sem atendimento não são calculados');
  assert.equal(Object.keys(api.Analytics).sort().join(), 'get,getForUser');
});

test('O cálculo não lê o catálogo de serviços nem a aba de pagamentos mais de uma vez', () => {
  const { h, api } = setup();
  const reads = [];
  h.run(`(function(){const orig=DB.readColumns;DB.readColumns=function(sheet,cols){__reads.push(sheet);return orig.apply(this,arguments);};})()`.replace('__reads', 'globalThis.__reads'));
  h.context.__reads = reads;
  api.Analytics.getForUser({ user_id: 'pro_1' }, { period: '7d' });
  assert.equal(reads.includes('SERVICES'), false);
  assert.equal(reads.filter(s => s === 'PAYMENTS').length, 1);
});

test('Série de recebimentos não mistura previsto com recebido: dias futuros ficam vazios', () => {
  const { api, today, d } = setup();
  const r = api.Analytics.getForUser({ user_id: 'pro_1' }, { period: 'month' });
  const future = r.series.filter(p => p.label > today);
  assert.equal(future.every(p => p.future === true && p.received === 0), true);
  assert.equal(r.series.filter(p => p.label === d(1)).every(p => p.received === 0), true, 'recebimento datado de amanhã não entra');
});

const GOOD = '### Resumo do período\nVocê recebeu R$ 120,00.\n\n### Principal oportunidade de melhoria\nTerça tem pouco movimento.\n\n### Recomendações práticas\n- Ação 1\n- Ação 2\n- Ação 3\n- Ação 4\n- Ação 5\n\n### Extra\nTexto fora do formato.';

test('Análise por IA só roda sob demanda e devolve Resumo, Oportunidade e no máximo 3 recomendações', () => {
  const { api, calls } = setup(GOOD);
  api.Analytics.getForUser({ user_id: 'pro_1' }, { period: '7d' });
  assert.equal(calls.ai, 0, 'abrir o Analytics não chama IA');
  const res = api.AnalyticsAI.ask('pro_1', { filters: { period: '7d' } });
  assert.equal(calls.ai, 1);
  assert.match(res.reply, /### Resumo do período/);
  assert.match(res.reply, /### Principal oportunidade de melhoria/);
  assert.match(res.reply, /### Recomendações práticas/);
  assert.equal((res.reply.match(/^- /gm) || []).length, 3);
  assert.equal(res.reply.includes('Extra'), false);
  // o modelo recebe só agregados verificados
  const user = calls.prompts[0].find(m => m.role === 'user').content;
  for (const forbidden of ['Cliente a1', 'cli_a1', 'pro_1', 'r@x.com']) assert.equal(user.includes(forbidden), false, 'a IA recebeu ' + forbidden);
});

test('Resposta da IA fora do formato é rejeitada com mensagem segura (indicadores seguem disponíveis)', () => {
  const { api } = setup('Aqui vai um texto solto sem seções.');
  assert.throws(() => api.AnalyticsAI.ask('pro_1', { filters: { period: '7d' } }), err => err.code === 'AI_UNAVAILABLE' && /indicadores continuam/.test(err.message));
});

test('Período sem dados não chama a IA e orienta o profissional', () => {
  const { api, calls } = setup(GOOD);
  const res = api.AnalyticsAI.ask('pro_1', { filters: { period: 'custom', start: '2020-01-01', end: '2020-01-31' } });
  assert.equal(calls.ai, 0);
  assert.match(res.reply, /Principal oportunidade/);
});

test('Tela: total recebido, 2 indicadores, gráficos, filtros (3 rápidos + mais filtros), período explícito, fórmulas e estados vazios', () => {
  const context = { MarkdownRenderer: { render: s => '<p>' + s + '</p>' }, window: { __BOOT__: { today: '2026-12-11' } }, document: {}, Number, Math, Array, Object, String };
  vm.createContext(context);
  vm.runInContext(extractScript('Analytic.html') + '\nthis.UI = AnalyticsUI;', context);
  const state = (analytics, extra) => Object.assign({ adminHasData: true, analyticsFilters: { period: '7d' }, analytics }, extra || {});
  const data = {
    filters: { period: '7d', start: '2026-12-05', end: '2026-12-11' }, comparison: { start: '2026-11-28', end: '2026-12-04' },
    deltas: { received: 10, completed: -5, ticket: null }, metrics: { completed: 3, received: { value: 12000, count: 3 }, ticket: 4000, weekday: [{ day: 0, count: 2 }, { day: 1, count: 1 }] },
    series: [{ label: '2026-12-05', received: 5000, future: false }, { label: '2026-12-06', received: 0, future: false }, { label: '2026-12-07', received: 7000, future: false }], servicesTotal: 3,
    previousSeries: [], services: [{ name: 'Corte', count: 2 }, { name: 'Barba', count: 1 }], reputation: { count: 0, average: null }
  };
  const html = context.UI.render(state(data));
  assert.equal((html.match(/class="analytics-kpi"/g) || []).length, 2);
  assert.match(html, /Total recebido/);
  assert.match(html, /<summary>Mais filtros<\/summary>/);
  assert.match(html, /67%/, 'serviços em % sobre o total de concluídos');
  for (const title of ['Evolução dos recebimentos', 'Serviços mais realizados', 'Dias de maior movimento']) assert.match(html, new RegExp(title));
  assert.equal((html.match(/data-action="analytics-period"/g) || []).length, 5);
  for (const label of ['Hoje', '7 dias', 'Este mês', 'Mês anterior', 'Personalizado']) assert.ok(html.includes(label), label);
  assert.match(html, /05\/12\/2026 a 11\/12\/2026 · comparado a 28\/11\/2026 a 04\/12\/2026/);
  assert.match(html, /Como calculamos/);
  assert.match(html, /nunca zero/);
  assert.match(html, /Sem avaliações no período/);
  assert.equal(/0[,.]0\s*(\/|estrelas|★)/.test(html), false, 'avaliação ausente nunca aparece como nota zero');
  assert.equal(html.includes('★ 0'), false);
  assert.match(html, /R\$\s?50/, 'rótulos de valor no gráfico de linha');
  assert.match(html, /2 atendimentos/);
  assert.equal(html.includes('analytics-heat'), false);
  const empty = context.UI.render(state(Object.assign({}, data, { series: [], services: [], metrics: { completed: 0, received: { value: 0, count: 0 }, ticket: null, weekday: [] } })));
  assert.match(empty, /Nenhum recebimento registrado neste período/);
  assert.match(empty, /Nenhum atendimento concluído neste período/);
  assert.match(empty, /Sem atendimentos concluídos para comparar/);
  assert.match(empty, /Sem recebimentos no período/);
});
