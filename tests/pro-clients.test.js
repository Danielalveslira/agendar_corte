'use strict';
/** Gestão de clientes do profissional — isolamento de escopo, métricas, filtros, paginação e privacidade. Somente leitura. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { createEngagementWorld } = require('./helpers/engagement-world');

const code = fn => { try { fn(); } catch (error) { return error.code || error.message; } return null; };

/** Carteira de teste: A recorrente (3 concluídos + 1 cancelado), B novo (1 concluído), C só reserva futura, D só falta, E sem retorno (100 dias). */
function seed(options) {
  const w = createEngagementWorld(options);
  ['cli_a', 'cli_b', 'cli_c', 'cli_d', 'cli_e'].forEach((id, index) => w.client(id, { name: ['Ana Álvares', 'Bruno Costa', 'Carla Dias', 'Daniel Évora', 'Elisa Fontes'][index] }));
  const row = (id, client, offset, status, extra) => w.appointment(id, Object.assign({ client_user_id: client, customer_name: 'Nome ' + client, customer_phone: client === 'cli_a' ? '+5584999991111' : '+5584988880000',
    appointment_date: w.day(offset), status, service_price: '50.00' }, extra || {}));
  row('a1', 'cli_a', -40, 'completed'); row('a2', 'cli_a', -20, 'completed', { service_name: 'Barba', service_id: 'svc_b', service_price: '30.00' }); row('a3', 'cli_a', -5, 'completed'); row('a4', 'cli_a', -2, 'cancelled');
  row('b1', 'cli_b', -3, 'completed');
  row('c1', 'cli_c', 4, 'scheduled');
  row('d1', 'cli_d', -10, 'no_show');
  row('e1', 'cli_e', -100, 'completed');
  w.DB.appendRows('PAYMENTS', [{ id: 'pay_a1', user_id: 'pro_1', appointment_id: 'a1', amount: '50.00', method: 'pix', date: w.day(-40), created_at: w.Utils.nowIso(), recorded_by: 'pro_1' }]);
  return w;
}
const list = (w, token, filters) => w.api.ProClients.list(token || 'pro_1', filters || {});

test('C01 isolamento: outro profissional não vê a carteira nem consulta cliente por id; inexistente e alheio respondem igual', () => {
  const w = seed(); w.pro2();
  assert.equal(list(w, 'pro_2').total, 0);
  const foreign = code(() => w.api.ProClients.detail('pro_2', 'cli_a')), unknown = code(() => w.api.ProClients.detail('pro_2', 'cli_inexistente'));
  assert.equal(foreign, 'NOT_FOUND'); assert.equal(unknown, 'NOT_FOUND');
  assert.equal(code(() => w.api.ProClients.history('pro_2', 'cli_a', 1)), 'NOT_FOUND');
  assert.equal(code(() => w.api.ProClients.list('cli_a', {})), 'FORBIDDEN', 'cliente não acessa');
  assert.equal(code(() => w.api.ProClients.list('ninguem', {})), 'UNAUTHORIZED');
  assert.equal(code(() => w.api.ProClients.detail('pro_1', 'x'.repeat(200))), 'NOT_FOUND');
});

test('C02 lista de espera ou conta no catálogo NÃO concede vínculo', () => {
  const w = seed(); w.engage({ waitlist: true }); w.client('cli_w');
  w.fillDay(w.day(2)); w.api.Waitlist.create('cli_w', { request_id: w.req(), slug: 'pedro', service_id: 'svc_pro_1', date_start: w.day(2), period: 'any' });
  assert.equal(list(w).items.some(item => item.client_id === 'cli_w'), false);
  assert.equal(code(() => w.api.ProClients.detail('pro_1', 'cli_w')), 'NOT_FOUND');
});

test('C03 métricas: categorias se sobrepõem e reserva futura, cancelamento e falta não contam como concluído', () => {
  const w = seed();
  const out = list(w);
  assert.deepEqual(w.actual(out.counts), { total: 5, new: 1, recurring: 1, lapsed: 1, no_completed: 2, upcoming: 1 });
  const by = id => out.items.find(item => item.client_id === id);
  assert.equal(by('cli_a').completed, 3); assert.equal(by('cli_a').situation.key, 'recurring');
  assert.equal(by('cli_b').situation.key, 'new'); assert.equal(by('cli_e').situation.key, 'lapsed');
  assert.equal(by('cli_c').completed, 0); assert.equal(by('cli_c').situation.label, 'Reserva futura'); assert.equal(by('cli_c').has_upcoming, true);
  assert.equal(by('cli_d').completed, 0); assert.equal(by('cli_d').no_show, 1); assert.equal(by('cli_d').situation.label, 'Sem atendimento concluído');
});

test('C04 filtros, busca sem acento e por telefone (só do próprio escopo), ordenações estáveis', () => {
  const w = seed();
  assert.deepEqual(Array.from(list(w, 'pro_1', { filter: 'recurring' }).items.map(item => item.client_id)), ['cli_a']);
  assert.deepEqual(Array.from(list(w, 'pro_1', { filter: 'lapsed' }).items.map(item => item.client_id)), ['cli_e']);
  assert.deepEqual(Array.from(list(w, 'pro_1', { filter: 'no_completed' }).items.map(item => item.client_id).sort()), ['cli_c', 'cli_d']);
  assert.deepEqual(Array.from(list(w, 'pro_1', { query: 'alvares' }).items.map(item => item.client_id)), ['cli_a'], 'sem acento');
  assert.deepEqual(Array.from(list(w, 'pro_1', { query: 'EVORA' }).items.map(item => item.client_id)), ['cli_d']);
  assert.deepEqual(Array.from(list(w, 'pro_1', { query: '99991111' }).items.map(item => item.client_id)), ['cli_a'], 'telefone');
  assert.equal(list(w, 'pro_1', { query: 'zzzz' }).total, 0);
  assert.deepEqual(Array.from(list(w, 'pro_1', { sort: 'name' }).items.map(item => item.client_id)), ['cli_a', 'cli_b', 'cli_c', 'cli_d', 'cli_e']);
  assert.deepEqual(list(w, 'pro_1', { sort: 'frequency' }).items[0].client_id, 'cli_a');
  assert.equal(list(w, 'pro_1', { sort: 'last' }).items[0].client_id, 'cli_b', 'último concluído mais recente');
  assert.equal(list(w, 'pro_1', { filter: 'invalido', sort: 'invalido', limit: 7, window_days: 9 }).total, 5, 'valores inválidos caem no padrão');
});

test('C05 janela de "sem retorno recente" é configurável e muda as classificações', () => {
  const w = seed();
  assert.equal(list(w, 'pro_1', { window_days: 365 }).counts.lapsed, 0, 'janela de um ano: ninguém ficou sem retornar');
  assert.equal(list(w, 'pro_1', { window_days: 365 }).counts.new, 3, 'primeiro atendimento dentro de um ano: A, B e E');
  assert.equal(list(w, 'pro_1', { window_days: 30 }).counts.lapsed, 1);
});

test('C06 detalhe: frequência só com ≥2 intervalos, serviço preferido, valores rotulados e próximo atendimento', () => {
  const w = seed();
  const a = w.api.ProClients.detail('pro_1', 'cli_a');
  assert.equal(a.summary.completed, 3); assert.equal(a.summary.cancelled, 1);
  assert.equal(a.summary.average_return_days, 18, '(20 + 15) / 2 arredondado');
  assert.equal(a.summary.favorite_service.name, 'Corte masculino'); assert.equal(a.summary.favorite_service.count, 2);
  assert.equal(a.summary.recorded_value_cents, 5000); assert.equal(a.summary.recorded_count, 1); assert.equal(a.summary.completed_without_receipt, 2, 'ausência de recebimento não vira receita zero');
  assert.equal(a.summary.contracted_value_cents, 13000);
  assert.equal(a.next, null);
  const b = w.api.ProClients.detail('pro_1', 'cli_b');
  assert.equal(b.summary.average_return_days, null, 'poucos atendimentos: sem estimativa'); assert.equal(b.summary.recorded_value_cents, null);
  assert.equal(w.api.ProClients.detail('pro_1', 'cli_c').next.appointment_id, 'c1');
  assert.equal(a.loyalty, null, 'fidelidade só aparece com o módulo ligado');
});

test('C07 detalhe sem dados privados: sem e-mail, endereço, nascimento ou tokens', () => {
  const w = seed();
  const text = JSON.stringify(w.api.ProClients.detail('pro_1', 'cli_a')) + JSON.stringify(list(w)) + JSON.stringify(w.api.ProClients.history('pro_1', 'cli_a', 1));
  assert.equal(text.includes('@'), false); assert.equal(/token|password|birth|address/i.test(text), false);
});

test('C08 histórico paginado de forma independente, mais recente primeiro, com valor registrado separado do contratado', () => {
  const w = seed(); w.clients(0);
  for (let i = 0; i < 25; i++) w.appointment('h' + i, { client_user_id: 'cli_b', appointment_date: w.day(-60 - i), status: 'completed' });
  const first = w.api.ProClients.history('pro_1', 'cli_b', 1), second = w.api.ProClients.history('pro_1', 'cli_b', 2, 20);
  assert.equal(first.items.length, 20); assert.equal(first.total, 26); assert.equal(first.pages, 2); assert.equal(second.items.length, 6);
  assert.equal(first.items[0].appointment_id, 'b1');
  assert.equal(first.items[0].recorded_cents, null); assert.equal(first.items[0].contracted_cents, 5000);
  assert.equal(w.api.ProClients.history('pro_1', 'cli_b', 99).page, 2, 'página fora do intervalo é limitada');
  const a = w.api.ProClients.history('pro_1', 'cli_a', 1); assert.equal(a.items.find(item => item.appointment_id === 'a1').recorded_cents, 5000);
});

test('C09 paginação no servidor: 20 por padrão, no máximo 50, ordem estável com desempate por id', () => {
  const w = createEngagementWorld(); const ids = w.clients(130, 'pg');
  ids.forEach((id, i) => w.appointment('p' + i, { client_user_id: id, appointment_date: w.day(-10), status: 'completed' }));   // todos empatados no último atendimento
  const a = list(w), b = list(w, 'pro_1', { limit: 50 }), c = list(w, 'pro_1', { limit: 50, page: 3 });
  assert.equal(a.items.length, 20); assert.equal(a.total, 130); assert.equal(b.items.length, 50); assert.equal(c.items.length, 30); assert.equal(list(w, 'pro_1', { limit: 500 }).items.length, 20);
  const walk = []; for (let page = 1; page <= 7; page++) walk.push(...list(w, 'pro_1', { page }).items.map(item => item.client_id));
  assert.equal(new Set(walk).size, 130, 'sem repetir nem perder registros entre páginas');
  const fifty = [1, 2, 3].flatMap(page => list(w, 'pro_1', { limit: 50, page }).items.map(item => item.client_id));
  assert.deepEqual(Array.from(walk), Array.from(fifty), 'a ordem global é a mesma em qualquer tamanho de página');
});

test('C10 leituras em lote (sem N+1): o número de leituras da planilha não cresce com a carteira', () => {
  const small = seed(); const big = createEngagementWorld(); const ids = big.clients(300, 'nb');
  ids.forEach((id, i) => big.appointment('n' + i, { client_user_id: id, appointment_date: big.day(-3 - (i % 20)), status: 'completed' }));
  const reads = world => { const before = world.DB.readCount(); world.api.DB.withReadMemo(() => list(world)); return world.DB.readCount() - before; };
  assert.ok(reads(big) <= reads(small) + 1, 'leituras da carteira de 300 clientes ≈ as de 5 clientes');
  const detailReads = world => { const before = world.DB.readCount(); world.api.DB.withReadMemo(() => world.api.ProClients.detail('pro_1', 'cli_a')); return world.DB.readCount() - before; };
  assert.ok(detailReads(small) <= 6);
});

test('C11 conta removida/arquivada usa o nome do atendimento como substituto seguro e preserva o histórico', () => {
  const w = seed(); w.DB.deleteRowByKey('USERS', 'user_id', 'cli_b');
  const item = list(w).items.find(entry => entry.client_id === 'cli_b');
  assert.equal(item.name, 'Nome cli_b'); assert.equal(w.api.ProClients.detail('pro_1', 'cli_b').summary.completed, 1);
});

test('C12 atendimentos legados sem client_user_id não viram clientes (sem inventar vínculo)', () => {
  const w = seed(); w.appointment('legacy1', { client_user_id: '', customer_name: 'Sem Conta', status: 'completed' });
  assert.equal(list(w).total, 5);
});

test('C13 com fidelidade ligada o detalhe traz o cartão do próprio escopo', () => {
  const w = seed(); w.engage({ loyalty: true }); w.program({ target: 3 });
  const card = w.api.ProClients.detail('pro_1', 'cli_a').loyalty;
  assert.equal(card.enabled, true); assert.equal(card.progress.target, 3); assert.equal(card.progress.count, 0, 'sem crédito retroativo');
});

test('C14 escala sintética: 10 mil atendimentos, resposta limitada à página', { timeout: 120000 }, () => {
  const w = createEngagementWorld(); const total = process.env.MEASURE ? 50000 : 10000, clients = Math.floor(total / 5);
  const rows = []; for (let i = 0; i < total; i++) rows.push({ appointment_id: 's' + i, user_id: 'pro_1', client_user_id: 'sc' + (i % clients), customer_name: 'C' + (i % clients), appointment_date: w.day(-(i % 90) - 1), start_time: '09:00', end_time: '09:40', status: 'completed', service_id: 'svc_pro_1', service_name: 'Corte masculino', service_price: '50.00', created_at: w.Utils.nowIso(), updated_at: w.Utils.nowIso() });
  w.DB.appendRows('APPOINTMENTS', rows);
  const started = Date.now(); const out = list(w, 'pro_1', { limit: 50 }); const ms = Date.now() - started;
  assert.equal(out.items.length, 50); assert.equal(out.total, clients); assert.ok(JSON.stringify(out).length < 30000, 'payload da página (' + JSON.stringify(out).length + ' bytes)');
  if (process.env.MEASURE) console.log('MEASURE clientes', total, 'atendimentos ->', clients, 'clientes;', ms, 'ms;', JSON.stringify(out).length, 'bytes');
});
