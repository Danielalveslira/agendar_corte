'use strict';
/* Central de Usuários (backend): diretório paginado no servidor, resumo e seções da Central Individual, histórico unificado.
 * Dados 100% sintéticos; nada de planilha real. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createAnnouncementsWorld } = require('./helpers/announcements-world');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

function world() {
  const W = createAnnouncementsWorld();
  // O mundo base troca Reviews por um stub; aqui carregamos os módulos reais de avaliação/reputação.
  vm.runInContext(read('Reputation.gs') + '\n' + read('Reviews.gs') + '\nthis.RealRR = { Reviews, Reputation };', W.ctx);
  vm.runInContext('this.Reviews = this.RealRR.Reviews; this.Reputation = this.RealRR.Reputation;', W.ctx);
  return W;
}
const PA = W => W.w.PlatformAdmin;
const people = (W, f) => W.plain(PA(W).people(Object.assign({ queue_counts: false }, f || {})));
const addClient = (W, id, extra) => W.w.DB.appendRows('USERS', [Object.assign({ user_id: id, name: 'Cliente ' + id, email: id + '@example.test', role: 'client',
  status: 'active', created_at: '2026-10-01T00:00:00' }, extra || {})]);

test('U01 diretório: busca sem acento, segmentos, contadores e total confiável', () => {
  const W = world();
  W.addPro('pro_a', { name: 'José Álvares', city: 'João Pessoa', state: 'PB' });
  W.addPro('pro_b', { name: 'Maria Souza', status: 'blocked' });
  addClient(W, 'cli_1', { name: 'Ana Lúcia' });
  addClient(W, 'cli_2', { name: 'Bruno Costa', status: 'blocked' });
  const all = people(W);
  assert.equal(all.counts.professionals, 2);
  assert.equal(all.counts.clients >= 2, true);
  assert.equal(all.counts.blocked, 2);
  assert.equal(people(W, { query: 'jose alvares' }).items.map(u => u.user_id).join(), 'pro_a', 'sem acento e sem caixa');
  assert.equal(people(W, { query: 'joao pessoa' }).total, 1, 'cidade também entra na busca');
  assert.equal(people(W, { query: 'ANA LUCIA' }).items[0].user_id, 'cli_1');
  assert.deepEqual(people(W, { segment: 'blocked' }).items.map(u => u.user_id).sort(), ['cli_2', 'pro_b']);
  assert.deepEqual(people(W, { segment: 'professionals' }).items.map(u => u.user_id).sort(), ['pro_a', 'pro_b']);
  assert.equal(people(W, { segment: 'clients' }).items.every(u => u.role === 'client'), true);
  assert.equal(people(W, { query: 'nao-existe' }).total, 0);
  assert.equal(people(W, { query: 'nao-existe' }).pages, 1);
});

test('U02 diretório: ordenação validada, estável e paginada 20/50 sem repetir nem perder itens', () => {
  const W = world();
  for (let i = 0; i < 55; i++) addClient(W, 'cli_' + String(i).padStart(3, '0'), { name: i % 2 ? 'Zé ' + i : 'Ana ' + i, created_at: '2026-10-01T00:00:00' });
  const seen = [];
  for (let page = 1; page <= 3; page++) {
    const r = people(W, { segment: 'clients', sort: 'name', page, limit: 20 });
    assert.equal(r.limit, 20);
    seen.push(...r.items.map(u => u.user_id));
  }
  assert.equal(new Set(seen).size, seen.length, 'sem repetição entre páginas');
  const total = people(W, { segment: 'clients' }).total;
  assert.equal(seen.length, Math.min(60, total));
  const big = people(W, { segment: 'clients', limit: 50 });
  assert.equal(big.items.length, 50);
  assert.equal(big.pages, Math.ceil(big.total / 50));
  const invalid = people(W, { segment: 'clients', sort: 'senha; DROP', limit: 9999, page: -4 });
  assert.equal(invalid.sort, 'newest', 'ordenação desconhecida cai no padrão');
  assert.equal(invalid.limit, 50, 'limite limitado a 50');
  assert.equal(invalid.page, 1);
  const names = people(W, { segment: 'clients', sort: 'name', limit: 50 }).items.map(u => u.name);
  assert.deepEqual(names, [...names].sort((a, b) => a.localeCompare(b, 'pt-BR')));
  assert.equal(people(W, { segment: 'clients', sort: 'name' }).items[0].user_id, people(W, { segment: 'clients', sort: 'name' }).items[0].user_id, 'estável');
});

test('U03 diretório: itens decorados só na página e sem campos sensíveis', () => {
  const W = world();
  W.addPro('pro_a');
  const out = JSON.stringify(W.plain(PA(W).people({ limit: 20 })));
  for (const forbidden of ['password', 'hash', 'salt', 'totp', 'recovery', 'token_hash', 'secret']) {
    assert.equal(out.toLowerCase().includes(forbidden), false, forbidden);
  }
});

test('U04 resumo individual: cabeçalho, contadores, indicadores e seções por papel', () => {
  const W = world();
  W.addPro('pro_a', { email_verified: 'false' });
  addClient(W, 'cli_1');
  W.w.DB.appendRows('APPOINTMENTS', [
    { appointment_id: 'a1', user_id: 'pro_a', client_user_id: 'cli_1', appointment_date: '2026-12-01', status: 'completed', created_at: '2026-11-30T10:00:00' },
    { appointment_id: 'a2', user_id: 'pro_a', client_user_id: 'cli_1', appointment_date: '2026-12-30', status: 'scheduled', created_at: '2026-12-01T10:00:00' },
    { appointment_id: 'a3', user_id: 'pro_a', client_user_id: 'cli_1', appointment_date: '2026-12-02', status: 'cancelled', created_at: '2026-11-30T10:00:00' }]);
  const pro = W.plain(PA(W).userSummary('pro_a'));
  assert.equal(pro.user.user_id, 'pro_a');
  assert.equal(pro.summary.appointments.professional.total, 3);
  assert.equal(pro.summary.appointments.professional.future, 1);
  assert.equal(pro.summary.appointments.professional.cancelled, 1);
  assert.equal(pro.summary.email_verified, false);
  assert.ok(pro.flags.some(f => f.code === 'email_unverified'));
  assert.ok(pro.sections.includes('finance') && pro.sections.includes('advertising'));
  const cli = W.plain(PA(W).userSummary('cli_1'));
  assert.equal(cli.summary.appointments.client.total, 3);
  assert.equal(cli.summary.subscription, null);
  assert.equal(cli.sections.includes('finance'), false, 'cliente não tem financeiro');
});

test('U05 resumo/seções: ID inválido, conta inexistente e seção desconhecida são recusados', () => {
  const W = world();
  W.addPro('pro_a');
  for (const bad of ['', null, 'x'.repeat(200), 'nao_existe']) {
    assert.throws(() => PA(W).userSummary(bad), /Conta não encontrada/);
    assert.throws(() => PA(W).userSection(bad, 'registration'), /Conta não encontrada/);
  }
  assert.throws(() => PA(W).userSection('pro_a', 'senha'), /Seção inválida/);
  assert.throws(() => PA(W).userSection('pro_a', 'appointments', { start: 'ontem' }));
});

test('U06 endpoints exigem sessão administrativa real (sem token administrativo válido, nada é devolvido)', () => {
  const W = world();
  W.addPro('pro_a');
  assert.equal(W.fail('apiAdminUserSummary', W.adminId, 'token-invalido', 'pro_a').code !== undefined, true);
  assert.equal(W.fail('apiAdminUserSection', W.adminId, 'token-invalido', 'pro_a', 'history', {}).code !== undefined, true);
  const ok = W.ok('apiAdminUserSummary', W.adminId, W.ADMIN_TOKEN, 'pro_a');
  assert.equal(ok.user.user_id, 'pro_a');
  assert.equal(W.ok('apiAdminUserSection', W.adminId, W.ADMIN_TOKEN, 'pro_a', 'registration', {}).registration.email, 'pro_a@example.test');
});

test('U07 conta do superadministrador é marcada como protegida e nunca expõe segredos', () => {
  const W = world();
  const s = W.plain(PA(W).userSummary(W.adminId));
  assert.equal(s.protected, true);
  const dump = JSON.stringify([s, PA(W).userSection(W.adminId, 'security'), PA(W).userSection(W.adminId, 'registration')]).toLowerCase();
  for (const forbidden of ['password', 'hash', 'totp', 'recovery', 'secret', 'token']) assert.equal(dump.includes(forbidden), false, forbidden);
});

test('U08 agendamentos: abas, papel, paginação estável e só o primeiro nome do cliente', () => {
  const W = world();
  W.addPro('pro_a');
  addClient(W, 'cli_1', { name: 'Maria Aparecida Silva' });
  const rows = [];
  for (let i = 1; i <= 45; i++) rows.push({ appointment_id: 'ap' + String(i).padStart(3, '0'), user_id: 'pro_a', client_user_id: 'cli_1', customer_name: 'Maria Aparecida Silva',
    appointment_date: '2026-11-' + String((i % 28) + 1).padStart(2, '0'), start_time: '10:00', end_time: '10:30', status: 'completed', service_name: 'Corte', service_price: '45',
    created_at: '2026-10-01T00:00:00' });
  W.w.DB.appendRows('APPOINTMENTS', rows);
  const p1 = W.plain(PA(W).userSection('pro_a', 'appointments', { tab: 'completed', as: 'professional', page: 1 }));
  const p2 = W.plain(PA(W).userSection('pro_a', 'appointments', { tab: 'completed', as: 'professional', page: 2 }));
  const p3 = W.plain(PA(W).userSection('pro_a', 'appointments', { tab: 'completed', as: 'professional', page: 3 }));
  assert.equal(p1.total, 45);
  assert.equal(p1.items.length + p2.items.length + p3.items.length, 45);
  const ids = [...p1.items, ...p2.items, ...p3.items].map(i => i.appointment_id);
  assert.equal(new Set(ids).size, 45);
  assert.equal(p1.items[0].counterpart, 'Maria', 'apenas o primeiro nome');
  assert.equal(W.plain(PA(W).userSection('pro_a', 'appointments', { tab: 'future' })).total, 0);
  assert.equal(W.plain(PA(W).userSection('cli_1', 'appointments', { tab: 'completed' })).total, 45, 'visão do cliente');
});

test('U09 histórico unificado: auditoria + registros de avaliação sem duplicar, ordem estável e paginado', () => {
  const W = world();
  W.addPro('pro_a');
  addClient(W, 'cli_1');
  const audit = [];
  for (let i = 0; i < 25; i++) audit.push({ id: 'aud_' + String(i).padStart(3, '0'), operation_id: 'op_' + i, actor_id: W.adminId, target_id: 'pro_a', action: i % 2 ? 'approve' : 'review_hide_comment',
    before_state: '', after_state: '', reason: 'motivo ' + i, result: 'success', created_at: '2026-12-01T10:' + String(i).padStart(2, '0') + ':00' });
  W.w.DB.appendRows('ADMIN_AUDIT', audit);
  W.w.DB.appendRows('REVIEWS', [{ id: 'rev_1', appointment_id: 'a1', user_id: 'pro_a', client_user_id: 'cli_1', comment: 'ok', comment_status: 'reported', review_status: 'valid',
    created_at: '2026-11-01T10:00:00', updated_at: '2026-11-01T10:00:00' }]);
  W.w.DB.appendRows('REVIEW_CHANGES', [
    { id: 'rvc_op_3', review_id: 'rev_1', actor_id: W.adminId, action: 'hide_comment', reason: 'duplicado na auditoria', created_at: '2026-12-01T10:03:00' },
    { id: 'rvc_solo', review_id: 'rev_1', actor_id: 'cli_1', action: 'report', reason: '', created_at: '2026-11-15T09:00:00' }]);
  const first = W.plain(PA(W).userSection('pro_a', 'history', { page: 1, limit: 20 }));
  const second = W.plain(PA(W).userSection('pro_a', 'history', { page: 2, limit: 20 }));
  const everything = [...first.items, ...second.items];
  assert.equal(first.total, 25 + 1 + 1, '25 auditorias + 1 registro de avaliação sem par + criação da conta (rvc_op_3 duplicado some)');
  assert.equal(new Set(everything.map(e => e.id)).size, everything.length);
  assert.equal(everything.some(e => e.id === 'rvc_op_3'), false);
  const dates = everything.map(e => e.created_at);
  assert.deepEqual(dates, [...dates].sort().reverse(), 'mais recente primeiro');
  const onlyReviews = W.plain(PA(W).userSection('pro_a', 'history', { type: 'review' }));
  assert.ok(onlyReviews.items.every(e => e.category === 'review'));
  assert.equal(JSON.stringify(first).includes('before_state'), false, 'estado anterior/posterior não vai para a tela');
});

test('U10 avaliações do usuário: recebidas/feitas, trecho limitado e visibilidade derivada no servidor', () => {
  const W = world();
  W.addPro('pro_a');
  addClient(W, 'cli_1');
  W.w.DB.appendRows('REVIEWS', [{ id: 'rev_1', appointment_id: 'a1', user_id: 'pro_a', client_user_id: 'cli_1', comment: 'x'.repeat(400), comment_status: 'public',
    comment_public_opt_in: 'true', review_status: 'valid', created_at: '2026-11-01T10:00:00', updated_at: '2026-11-01T10:00:00' }]);
  const received = W.plain(PA(W).userSection('pro_a', 'reviews', { kind: 'received' }));
  assert.equal(received.total, 1);
  assert.equal(received.items[0].visibility, 'public');
  assert.equal(received.items[0].excerpt.length, 140);
  const made = W.plain(PA(W).userSection('cli_1', 'reviews', {}));
  assert.equal(made.kind, 'made');
  assert.equal(made.items[0].professional_name.length > 0, true);
});

test('U11 escala: leituras de planilha constantes por chamada e payload limitado (1k/10k/50k)', () => {
  for (const n of process.env.MEASURE ? [1000, 10000, 50000, 100000] : [1000, 10000, 50000]) {
    const W = world();
    const rows = [];
    for (let i = 0; i < n; i++) rows.push({ user_id: 'u_' + String(i).padStart(6, '0'), name: 'Pessoa ' + i, email: 'p' + i + '@example.test', role: i % 5 ? 'client' : 'professional',
      status: 'active', approval_status: i % 5 ? '' : 'approved', created_at: '2026-10-01T00:00:00', city: 'Natal', state: 'RN', slug: 's' + i });
    W.w.DB.appendRows('USERS', rows);
    W.w.DB.resetReadCount && W.w.DB.resetReadCount();
    const before = W.w.DB.readCount ? W.w.DB.readCount() : 0;
    const t0 = Date.now();
    const res = W.plain(PA(W).people({ query: 'pessoa 99', limit: 20, queue_counts: false }));
    const ms = Date.now() - t0;
    const reads = (W.w.DB.readCount ? W.w.DB.readCount() : 0) - before;
    assert.ok(res.items.length <= 20);
    assert.ok(JSON.stringify(res).length < 40000, 'payload ~ 20 itens, nunca a base inteira (n=' + n + ')');
    assert.ok(reads <= 3, 'leituras constantes (n=' + n + ', leituras=' + reads + ')');
    if (process.env.MEASURE) console.log('users n=' + n + ' ms=' + ms + ' reads=' + reads + ' bytes=' + JSON.stringify(res).length);
  }
});

test('U12 escala das avaliações: lista administrativa com leituras constantes e payload de uma página (1k/10k/50k)', () => {
  for (const n of [1000, 10000, 50000]) {
    const W = world();
    W.addPro('pro_a');
    const rows = [];
    for (let i = 0; i < n; i++) rows.push({ id: 'rev_' + i, appointment_id: 'ap_' + i, user_id: 'pro_a', client_user_id: 'c_' + (i % 500), technical: '5', service: '4', comment: i % 3 ? 'texto ' + i : '',
      comment_status: i % 7 ? 'public' : 'private', comment_public_opt_in: 'true', review_status: 'active', created_at: '2026-11-' + String(1 + (i % 28)).padStart(2, '0') + 'T10:00:00' });
    W.w.DB.appendRows('REVIEWS', rows);
    const before = W.w.DB.readCount();
    const t0 = Date.now();
    const res = W.plain(W.ctx.Reviews.adminList({ segment: 'invalid', limit: 20, analytics: true }));
    const ms = Date.now() - t0, reads = W.w.DB.readCount() - before;
    assert.ok(res.items.length <= 20);
    assert.ok(JSON.stringify(res).length < 30000, 'payload de uma página, não da base (n=' + n + ')');
    assert.ok(reads <= 4, 'leituras constantes (n=' + n + ', leituras=' + reads + ')');
    if (process.env.MEASURE) console.log('reviews n=' + n + ' ms=' + ms + ' reads=' + reads + ' bytes=' + JSON.stringify(res).length);
  }
});
