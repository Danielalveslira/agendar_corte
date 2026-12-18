'use strict';
/** Painel profissional: Clientes, Lista de espera da agenda, Fidelidade e resgate no recebimento (telas, estados, requisições e contratos). */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const strip = file => read(file).replace(/<\/?script[^>]*>/gi, '');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

/** Carrega a interface do painel + o módulo, com um Api simulado que registra cada chamada. */
function load(handlers = {}) {
  const calls = [];
  const Api = new Proxy({ getToken: () => 'tok' }, { get(target, name) {
    if (name in target) return target[name];
    return (...args) => { calls.push({ name, args }); const handler = handlers[name]; return Promise.resolve().then(() => (typeof handler === 'function' ? handler(...args, calls) : handler)); };
  } });
  const win = { scrollTo() {}, scrollY: 120, __BOOT__: { today: '2026-12-16' } };
  const context = { URL, Intl, Date, BOOT: {}, Api, console, setTimeout, clearTimeout, requestAnimationFrame: fn => fn(), window: win,
    document: { querySelector: () => null, getElementById: () => null, querySelectorAll: () => [], addEventListener() {}, dispatchEvent() {} }, Event: class {} };
  vm.createContext(context);
  vm.runInContext([strip('MarkdownVendor.html'), strip('MarkdownRenderer.html'), strip('Components.html'), strip('ProPanel.html'), strip('ProEngage.html')].join('\n') + '\nthis.ProUI = ProUI; this.UI = UI;', context);
  const state = { user: { user_id: 'pro_1', role: 'professional', name: 'Pro' }, adminTab: 'clients', adminHasData: true, modal: null };
  let renders = 0, expiredCalls = 0;
  const pe = win.AgendaPEFactory({ state, toast() {}, adminSessionExpired() { expiredCalls++; }, rerender() { renders++; }, requestId: () => 'req_' + String(++renders).padStart(20, '0') });
  win.AgendaPE = pe;
  return { context, ProUI: context.ProUI, UI: context.UI, pe, state, calls, win, renders: () => renders, expired: () => expiredCalls };
}
const item = (n, extra = {}) => Object.assign({ client_id: 'c' + n, name: 'Cliente ' + n, completed: n, last_completed: '2026-12-0' + (n % 9 + 1), has_upcoming: false, situation: { key: 'recurring', label: 'Recorrente' }, cancelled: 0, no_show: 0 }, extra);
const listData = (extra = {}) => Object.assign({ counts: { total: 42, new: 3, recurring: 20, lapsed: 7, no_completed: 4, upcoming: 5 }, window_days: 30, windows: [7, 15, 30, 60, 90, 180, 365], items: [item(1), item(2)], page: 1, pages: 3, total: 42, filter: 'all', sort: 'last' }, extra);
const detailData = () => ({ client: { id: 'c1', name: 'Cliente 1', phone: '+5584999990000', linked_since: '2026-01-02' },
  summary: { completed: 5, cancelled: 1, no_show: 0, total: 6, first_completed: '2026-02-01', last_completed: '2026-12-01', flags: {}, situation: { key: 'recurring', label: 'Recorrente' },
    favorite_service: { name: 'Corte', count: 4 }, average_return_days: 30, recorded_value_cents: 20000, recorded_count: 4, contracted_value_cents: 25000, contracted_count: 5, completed_without_receipt: 1 },
  next: { appointment_id: 'a9', appointment_date: '2026-12-20', start_time: '10:00', end_time: '10:40', status: 'scheduled', service_name: 'Corte' }, loyalty: null });

test('PE01 atalhos: Clientes sempre; Fidelidade e Lista de espera só com o módulo ligado no servidor', () => {
  const { ProUI } = load();
  const more = engFeatures => ProUI.renderContent({ adminTab: 'more', adminHasData: true, user: { name: 'Pro' }, theme: 'light', engFeatures });
  assert.ok(more(undefined).includes('data-tab="clients"')); assert.ok(!more(undefined).includes('data-tab="loyalty"'));
  assert.ok(more({ loyalty: true }).includes('data-tab="loyalty"')); assert.ok(!more({ loyalty: false, waitlist: true }).includes('data-tab="loyalty"'));
  const agenda = engFeatures => ProUI.renderContent({ adminTab: 'agenda', adminHasData: true, agenda: { date: '2026-12-16', appointments: [] }, agendaUi: { filter: 'all' }, dashboard: {}, engFeatures, user: {} });
  assert.ok(agenda({ waitlist: true }).includes('data-tab="waitlist"')); assert.ok(!agenda({ waitlist: false }).includes('data-tab="waitlist"'));
  for (const tab of ['clients', 'loyalty', 'waitlist']) assert.ok(ProUI.isRoute(tab), tab);
  assert.equal(ProUI.parentOf('clients', {}), 'more'); assert.equal(ProUI.parentOf('waitlist', {}), 'agenda'); assert.equal(ProUI.groupOf('waitlist', {}), 'agenda');
});

test('PE02 antes do pacote chegar a tela mostra "Carregando…"; se falhar, mostra erro com nova tentativa', () => {
  const ProUI = (() => { const c = load(); c.win.AgendaPE = null; return c.ProUI; })();
  assert.match(ProUI.renderContent({ adminTab: 'clients', adminHasData: true }), /Carregando/);
  const failed = ProUI.renderContent({ adminTab: 'clients', adminHasData: true, peError: 'Sem conexão' });
  assert.ok(failed.includes('role="alert"') && failed.includes('Sem conexão') && failed.includes('retry-admin'));
});

test('PE03 Clientes: cartões, filtros, texto escapado, paginação e leituras somente com os filtros escolhidos', async () => {
  const { pe, state, calls } = load({ getProClients: () => listData({ items: [item(1, { name: '<img src=x onerror=alert(1)>' }), item(2)] }) });
  pe.enter('clients'); await wait(5);
  assert.equal(calls.filter(c => c.name === 'getProClients').length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(calls[0].args[0])), { query: '', filter: 'all', sort: 'last', window_days: 30, limit: 20, page: 1 });
  const html = pe.render('clients');
  assert.ok(html.includes('>42<') && html.includes('Total de clientes') && html.includes('Recorrentes') && html.includes('Sem retorno recente'));
  assert.ok(!html.includes('<img src') && html.includes('&lt;img')); assert.match(html, /Página 1 de 3/); assert.ok(html.includes('data-action="pe-page-next"'));
  assert.ok(html.includes('aria-pressed="true"'), 'cartão do filtro atual marcado');
  assert.match(html, /não há envio de mensagens nem exportação/);
  assert.ok(!/export|mailto:|whatsapp|wa\.me/i.test(html.replace('nem exportação', '')), 'sem ações de marketing');
  await pe.handle('pe-filter', { dataset: { filter: 'lapsed' } }); await wait(5);
  assert.equal(calls.at(-1).args[0].filter, 'lapsed'); assert.equal(calls.at(-1).args[0].page, 1);
  state.pe.c.f.page = 2; await pe.handle('pe-page-next', {}); await wait(5);
  assert.equal(calls.at(-1).args[0].page, 3);
  await pe.handle('pe-clear', {}); await wait(5);
  assert.equal(calls.at(-1).args[0].filter, 'all');
});

test('PE04 busca com debounce: uma só leitura para várias teclas; resposta antiga nunca sobrepõe a nova', async () => {
  let release;
  const slow = new Promise(resolve => { release = resolve; });
  const { pe, state, calls } = load({ getProClients: (filters) => (filters.query === 'an' ? slow : listData({ items: [item(7)] })) });
  pe.enter('clients'); await wait(5);
  const input = value => ({ target: { value, matches: sel => sel === '[data-pe-search]' } });
  pe.onInput(input('a')); pe.onInput(input('an')); await wait(350);
  assert.equal(calls.filter(c => c.name === 'getProClients').length, 2, 'inicial + uma busca (as teclas intermediárias foram descartadas)');
  assert.equal(state.pe.c.f.query, 'an');
  pe.onInput(input('ana')); await wait(350);
  release(listData({ items: [item(1)], total: 1, pages: 1 })); await wait(5);
  assert.equal(state.pe.c.data.items[0].client_id, 'c7', 'a resposta lenta de "an" foi descartada');
});

test('PE05 estados: carregando, erro com nova tentativa, vazio com limpar filtros e vazio sem clientes', async () => {
  const failing = load({ getProClients: () => { throw Object.assign(new Error('Falha de rede'), { code: 'ERROR' }); } });
  failing.pe.enter('clients'); await wait(5);
  const err = failing.pe.render('clients'); assert.ok(err.includes('role="alert"') && err.includes('Falha de rede') && err.includes('pe-retry'));
  const empty = load({ getProClients: () => listData({ items: [], total: 0, pages: 1, counts: { total: 0, new: 0, recurring: 0, lapsed: 0, no_completed: 0, upcoming: 0 } }) });
  empty.pe.enter('clients'); await wait(5);
  assert.match(empty.pe.render('clients'), /ainda não tem clientes/);
  empty.state.pe.c.f.filter = 'lapsed'; assert.match(empty.pe.render('clients'), /Nenhum cliente encontrado/); assert.ok(empty.pe.render('clients').includes('pe-clear'));
  const expiredSession = load({ getProClients: () => { throw Object.assign(new Error('x'), { code: 'UNAUTHORIZED' }); } });
  expiredSession.pe.enter('clients'); await wait(5); assert.equal(expiredSession.expired(), 1, 'sessão expirada leva ao fluxo de login');
});

test('PE06 detalhe: resumo rotulado, histórico só sob demanda, voltar preserva filtros e página sem nova leitura', async () => {
  const { pe, state, calls } = load({ getProClients: () => listData(), getProClientDetail: () => detailData(), getProClientHistory: (id, page) => ({ items: [{ appointment_id: 'h1', appointment_date: '2026-12-01', start_time: '09:00', service_name: 'Corte', status: 'completed', contracted_cents: 5000, recorded_cents: 4500 }], page, pages: 2, total: 21 }) });
  pe.enter('clients'); await wait(5);
  state.pe.c.f.filter = 'recurring'; state.pe.c.f.page = 2;
  await pe.handle('pe-client-open', { dataset: { id: 'c1' } }); await wait(5);
  assert.equal(calls.filter(c => c.name === 'getProClientHistory').length, 0, 'histórico não é carregado antes da aba');
  let html = pe.render('clients');
  assert.match(html, /Atendimentos concluídos/); assert.match(html, /Valor registrado \(recebimentos\)/); assert.match(html, /Valor contratado \(preço do serviço\)/);
  assert.match(html, /R\$\s?200,00/); assert.match(html, /R\$\s?250,00/); assert.match(html, /1 atendimento sem recebimento registrado/);
  assert.match(html, /Retorno médio/); assert.ok(!/mailto:|@/.test(html), 'sem e-mail');
  assert.ok(!html.includes('data-t="loyalty"'), 'sem fidelidade ligada, sem aba');
  await pe.handle('pe-dtab', { dataset: { t: 'history' } }); await wait(5);
  html = pe.render('clients'); assert.match(html, /Registrado: R\$\s?45,00/); assert.match(html, /Contratado: R\$\s?50,00/); assert.match(html, /Página 1 de 2/);
  await pe.handle('pe-hist-next', {}); await wait(5);
  assert.equal(calls.filter(c => c.name === 'getProClientHistory').at(-1).args[1], 2);
  await pe.handle('pe-dtab', { dataset: { t: 'next' } }); assert.match(pe.render('clients'), /20\/12\/2026/);
  const before = calls.filter(c => c.name === 'getProClients').length;
  await pe.handle('pe-client-back', {}); await wait(5);
  assert.equal(calls.filter(c => c.name === 'getProClients').length, before, 'voltar não repete a leitura');
  assert.equal(state.pe.c.f.filter, 'recurring'); assert.equal(state.pe.c.f.page, 2); assert.equal(state.pe.c.detail, null);
});

test('PE07 detalhe de cliente inexistente/alheio mostra erro genérico com nova tentativa e não vaza nada', async () => {
  const { pe, calls } = load({ getProClients: () => listData(), getProClientDetail: () => { throw Object.assign(new Error('Cliente não encontrado.'), { code: 'NOT_FOUND' }); } });
  pe.enter('clients'); await wait(5);
  await pe.handle('pe-client-open', { dataset: { id: 'outro' } }); await wait(5);
  const html = pe.render('clients'); assert.match(html, /Cliente não encontrado/); assert.ok(html.includes('pe-detail-retry') && html.includes('pe-client-back'));
  assert.equal(calls.filter(c => c.name === 'getProClientHistory').length, 0);
});

test('PE08 Lista de espera: resumo, oportunidades, filtro de visão e nenhuma ação que reserve ou contate o cliente', async () => {
  const data = { enabled: true, summary: { active: 4, periods: { morning: 1, afternoon: 2, evening: 0, any: 1 }, opportunities: 1, fulfilled_30d: 3, fulfilled_after_notice_30d: 2, notices: { generated: 5, sent: 4 } },
    items: [{ id: 'w1', client_name: 'Maria <b>', service_name: 'Corte', date_start: '2026-12-18', date_end: '2026-12-18', period: 'morning', period_label: 'Manhã', status: 'active', notices: 1, opportunity: true }], page: 1, pages: 1, total: 1, status: 'active' };
  const { pe, calls } = load({ getProWaitlist: () => data });
  pe.enter('waitlist'); await wait(5);
  const html = pe.render('waitlist');
  assert.match(html, /Com horário livre agora/); assert.match(html, /Há horário livre/); assert.ok(html.includes('Maria &lt;b&gt;')); assert.match(html, /nada é reservado automaticamente/);
  assert.ok(!/data-action="(?!pe-w-|admin-back)[a-z-]+"/.test(html.replace(/data-action="admin-back"/g, '')), 'nenhuma ação de escrita na tela');
  pe.onChange({ target: { value: 'fulfilled', dataset: { peSelect: 'wstatus' }, matches: () => false } }); await wait(5);
  assert.equal(calls.filter(c => c.name === 'getProWaitlist').at(-1).args[0].status, 'fulfilled');
  const off = load({ getProWaitlist: () => ({ enabled: false, summary: data.summary, items: [], page: 1, pages: 1, total: 0, status: 'active' }) });
  off.pe.enter('waitlist'); await wait(5); assert.match(off.pe.render('waitlist'), /não está ativa na plataforma/);
});

test('PE09 Fidelidade: regras com limites, resumo em texto, confirmação ao mudar regras e operação estável no reenvio', async () => {
  const program = { enabled_module: true, program: { revision: 2, status: 'active', target: 5, discount_percent: 10, validity_days: 30, services: 'all' }, revision: 2, services: [{ id: 's1', name: 'Corte' }],
    bounds: { target: { min: 2, max: 30 }, discount_percent: { min: 1, max: 100 }, validity_days: { min: 1, max: 365 } }, stats: { participants: 8, in_progress: 3, rewards: { available: 1, redeemed: 2, expired: 0, revoked: 0 }, expiring_soon: 1 } };
  let attempts = 0;
  const c9 = load({ getLoyaltyProgram: () => program, getLoyaltyClients: () => ({ items: [{ client_id: 'c1', name: 'Ana', progress: 2, target: 5, cycle: 1, rewards_available: 1, rewards_redeemed: 0, last_credit_at: '2026-12-10T10:00:00' }], page: 1, pages: 1, total: 1 }),
    saveLoyaltyProgram: () => { attempts++; if (attempts === 1) throw Object.assign(new Error('3 cliente(s) têm cartão em andamento.'), { code: 'CONFIRMATION_REQUIRED' }); return { program: {}, replayed: false }; } });
  const { pe, calls } = c9;
  pe.enter('loyalty'); await wait(10);
  let html = pe.render('loyalty');
  assert.match(html, /Regras do programa/); assert.match(html, /A cada 5 atendimentos concluídos, o cliente ganha 10% de desconto/); assert.match(html, /não é automático/); assert.match(html, /Não há pontos retroativos/);
  assert.match(html, /Participantes/); assert.match(html, /Ana/); assert.match(html, /1 recompensa disponível/);
  // o formulário real é lido do DOM no momento de salvar: simulamos os campos preenchidos
  const fields = { 'pe-l-enabled': { checked: true }, 'pe-l-target': { value: '6' }, 'pe-l-discount': { value: '15' }, 'pe-l-validity': { value: '30' } };
  c9.context.document.getElementById = id => fields[id] || null; c9.context.document.querySelector = sel => (sel === 'input[name="pe-l-svc"]:checked' ? { value: 'all' } : null);
  await pe.handle('pe-l-save', {}); await wait(5);
  const first = calls.find(c => c.name === 'saveLoyaltyProgram').args[0];
  assert.equal(first.expected_revision, 2); assert.equal(first.confirm_in_progress, false); assert.equal(first.target, 6);
  html = pe.render('loyalty'); assert.match(html, /têm cartão em andamento/); assert.match(html, /Confirmar e salvar/);
  await pe.handle('pe-l-save', {}); await wait(10);
  const second = calls.filter(c => c.name === 'saveLoyaltyProgram')[1].args[0];
  assert.equal(second.confirm_in_progress, true);
  assert.notEqual(second.request_id, first.request_id, 'a confirmação é outra intenção: nova operação');
  const off = load({ getLoyaltyProgram: () => Object.assign({}, program, { enabled_module: false }) });
  off.pe.enter('loyalty'); await wait(5); assert.match(off.pe.render('loyalty'), /ainda não está disponível/);
});

test('PE10 resgate no recebimento: lista, valor final exigido, resgate idempotente antes do recebimento e benefício já aplicado', async () => {
  const rewards = { enabled: true, completed: false, payment_recorded: false, price_cents: 5000, benefit: null, rewards: [{ id: 'lyr_1', discount_percent: 10, expires_at: '2027-01-10T00:00:00', preview: { original_cents: 5000, discount_cents: 500, final_cents: 4500 } }] };
  const redeemed = [];
  const c = load({ getLoyaltyRewardsForAppointment: () => rewards, redeemLoyaltyReward: payload => { redeemed.push(payload); return { reward: { discount_percent: 10, original_cents: 5000, discount_cents: 500, final_cents: 4500 }, replayed: false }; } });
  c.state.engFeatures = { loyalty: true };
  const modal = { type: 'pro', kind: 'complete', id: 'apt_1' }; c.state.modal = modal;
  await c.pe.prepareComplete(modal);
  let html = c.pe.rewardBlock(modal);
  assert.match(html, /Recompensa de fidelidade disponível/); assert.match(html, /10% de desconto/); assert.match(html, /receber R\$\s?45,00/); assert.match(html, /preço do serviço não muda/);
  assert.equal(c.pe.checkAmount(modal, '50.00', false), '', 'sem escolha, o valor segue o preço');
  modal.loy.selected = 'lyr_1';
  assert.match(c.pe.checkAmount(modal, '50.00', false), /deve ser R\$\s?45,00/); assert.equal(c.pe.checkAmount(modal, '45.00', false), ''); assert.equal(c.pe.checkAmount(modal, '50.00', true), '', 'sem recebimento não há conferência');
  await c.pe.redeemSelected(modal); await c.pe.redeemSelected(modal);
  assert.equal(redeemed.length, 1, 'não resgata duas vezes'); assert.equal(redeemed[0].appointment_id, 'apt_1'); assert.equal(redeemed[0].reward_id, 'lyr_1'); assert.match(redeemed[0].request_id, /^req_/);
  html = c.pe.rewardBlock(modal); assert.match(html, /Benefício de fidelidade aplicado/); assert.match(html, /valor a receber R\$\s?45,00/);
  assert.match(c.pe.checkAmount(modal, '50.00', false), /deve ser R\$\s?45,00/, 'com benefício aplicado, o valor também é exigido');
  const off = load({ getLoyaltyRewardsForAppointment: () => rewards }); const m2 = { type: 'pro', kind: 'complete', id: 'apt_2' }; off.state.modal = m2;
  await off.pe.prepareComplete(m2); assert.equal(m2.loy, null); assert.equal(off.calls.length, 0, 'módulo desligado: nenhuma consulta');
  const none = load({ getLoyaltyRewardsForAppointment: () => ({ enabled: true, rewards: [], benefit: null, price_cents: 5000 }) }); none.state.engFeatures = { loyalty: true };
  const m3 = { type: 'pro', kind: 'complete', id: 'apt_3' }; none.state.modal = m3; await none.pe.prepareComplete(m3); assert.equal(m3.loy, null); assert.equal(none.pe.rewardBlock(m3), '');
});

test('PE11 sem preço registrado a recompensa não oferece cálculo; trocar de conta descarta todo o estado', async () => {
  const c = load({ getLoyaltyRewardsForAppointment: () => ({ enabled: true, price_cents: null, benefit: null, rewards: [{ id: 'r', discount_percent: 10, expires_at: '2027-01-10T00:00:00' }] }), getProClients: () => listData() });
  c.state.engFeatures = { loyalty: true }; const m = { type: 'pro', kind: 'complete', id: 'apt_9' }; c.state.modal = m;
  await c.pe.prepareComplete(m); assert.match(c.pe.rewardBlock(m), /não tem valor registrado/);
  c.pe.enter('clients'); await wait(5); assert.ok(c.state.pe.c.data);
  c.state.user = { user_id: 'pro_2', role: 'professional' };
  assert.match(c.pe.render('clients'), /Total de clientes/); assert.equal(c.state.pe.c.data, null, 'estado de outra conta nunca é reaproveitado'); assert.equal(c.state.pe.owner, 'pro_2');
});

test('PE12 contratos: todas as ações emitidas pelo módulo estão ligadas ao roteador; pacote sob demanda registrado no build e no índice', () => {
  const emitted = new Set([...read('ProEngage.html').matchAll(/data-action="(pe-[a-z-]+)"/g)].map(m => m[1]));
  const handled = new Set([...read('ProEngage.html').matchAll(/case '(pe-[a-z-]+)'/g)].map(m => m[1]));
  const missing = [...emitted].filter(a => !handled.has(a)); assert.deepEqual(missing, [], 'sem tratamento: ' + missing.join(', '));
  assert.match(read('scripts/build.mjs'), /proeng: \['StylesProEngage', 'ProEngage'\]/);
  const index = read('Index.html'); assert.ok(index.includes("include_('StylesProEngage')") && index.includes("include_('ProEngage')"));
  assert.match(read('Scripts.html'), /action\.startsWith\('pe-'\)/); assert.match(read('Scripts.html'), /LOCAL_ROUTES=\[[^\]]*'clients','loyalty','waitlist'\]/);
  for (const method of ['getProClients', 'getProClientDetail', 'getProClientHistory', 'getProWaitlist', 'getLoyaltyProgram', 'saveLoyaltyProgram', 'getLoyaltyClients', 'getLoyaltyRewardsForAppointment', 'redeemLoyaltyReward']) assert.ok(read('ClientServices.html').includes(method + ':'), method);
  assert.ok(!/ProEngage/.test(read('ProPanel.html').replace(/AgendaPE/g, '')), 'o painel base não importa o módulo diretamente');
});
