'use strict';
/** Superadmin → Configurações → Notificações por e-mail: renderização, escape, payloads e fluxo de reprocessamento (DOM simulado). */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const TRANSPORT = require('./helpers/transport-src');

const ROOT = path.join(__dirname, '..');
const EXPORTS = 'renderTab,state,handleNotificationSubmit';

function loadClient(responder) {
  const source = fs.readFileSync(path.join(ROOT, 'SuperadminClient.html'), 'utf8')
    .replace(/^<script>\s*/, '').replace(/\s*<\/script>\s*$/, '')
    .replace('return {navigate};', 'return {navigate,' + EXPORTS + '};');
  const calls = [];
  /* Cada chamada ganha o próprio executor: chamadas simultâneas (a tela dispara várias leituras juntas) não pisam nos manipuladores uma da outra. */
  const proxy = { withSuccessHandler(ok) { return perCall({ ok }); }, withFailureHandler(fail) { return perCall({ fail }); } };
  function perCall(state) {
    const runner = { withSuccessHandler(handler) { state.ok = handler; return wrapped; }, withFailureHandler(handler) { state.fail = handler; return wrapped; } };
    const wrapped = new Proxy(runner, { get(target, prop) {
      if (prop in target) return target[prop];
      return (...args) => {
        calls.push({ name: prop, args });
        const reply = responder(prop, args);
        Promise.resolve().then(() => (reply instanceof Error ? state.fail(reply) : state.ok(reply)));
      };
    } });
    return wrapped;
  }
  const leaf = () => ({ className: '', innerHTML: '', textContent: '', hidden: false, dataset: {}, style: {}, classList: { add() {}, remove() {}, toggle() {}, contains: () => false }, setAttribute() {}, removeAttribute() {}, getAttribute: () => null,
    querySelector: () => null, querySelectorAll: () => [], scrollIntoView() {}, focus() {}, closest: () => null, addEventListener() {}, getBoundingClientRect: () => ({ width: 0 }) });
  const shared = leaf();
  shared.querySelector = () => shared; shared.hasChildNodes = () => true;
  const root = Object.assign(leaf(), { querySelector: () => shared });
  const context = {
    document: { getElementById: () => root, addEventListener() {}, dispatchEvent() {}, querySelectorAll: () => [], querySelector: () => null, documentElement: { dataset: {}, style: { setProperty() {} } } },
    window: { google: { script: { run: proxy } }, addEventListener() {}, innerHeight: 800, scrollY: 0, scrollTo() {} }, google: { script: { run: proxy } },
    Event: class {}, FormData: class { constructor(form) { this.values = form.values || {}; } [Symbol.iterator]() { return Object.entries(this.values)[Symbol.iterator](); } },
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} }, localStorage: { getItem: () => null, setItem() {} },
    Intl, Date, Map, Set, URL, JSON, Math, Number, String, Array, Object, Error, Promise, performance: { now: () => 0 },
    crypto: { randomUUID: (() => { let n = 0; return () => '00000000-0000-4000-8000-' + String(++n).padStart(12, '0'); })() },
    requestAnimationFrame() {}, MarkdownRenderer: { render: s => s, safeImageUrl: () => '' }
  };
  vm.createContext(context);
  const people = fs.readFileSync(path.join(ROOT, 'SuperadminPeople.html'), 'utf8').replace(/^<style>[^]*?<\/style>\s*<script>\s*/, '').replace(/\s*<\/script>\s*$/, '');
  vm.runInContext(TRANSPORT + '\n' + source + '\nthis.ui = SuperadminUI;\n' + people, context);
  return { ui: context.ui, calls, people: context.window.SuperadminModules.people, state: context.ui.state, root };
}



const flush = async (n = 6) => { for (let i = 0; i < n; i++) await new Promise(resolve => setTimeout(resolve, 0)); };
const form = (id, elements, extra = {}) => Object.assign({ id, dataset: {}, elements, isConnected: false }, extra);

const summary = (role = 'client') => ({ user: { user_id: 'cli_1', name: 'Cliente Teste', email: 'cl•••@e•••.com', role, account_status: 'active', approval_status: 'approved', financial_status: 'regular', is_superadmin: false, platform_role: '' },
  protected: false, sections: ['summary', 'appointments', 'engagement', 'history'], summary: { appointments: { client: { total: 3 }, professional: { total: 0 } } }, flags: [] });
const scope = (extra = {}) => Object.assign({ professional: { id: 'pro_1', name: 'Pedro Barbeiro' }, program: { revision: 2, status: 'active', target: 6, discount_percent: 20, validity_days: 30, services: 'all' },
  rewards: { available: 1, redeemed: 0, expired: 1, revoked: 2 }, needs_review: 1, adjustments: 2, valid_credits: 8, balance: 2, target: 6, cycle: 2, cycle_revision: 1 }, extra);
const detail = (extra = {}) => Object.assign({ role: 'client', scopes: [scope()], selected: 'pro_1', kind: 'credits', generated_at: '2026-12-16T10:00:00',
  table: { items: [
    { appointment_id: 'ap_1', at: '2026-12-10T10:00:00', client: '', cycle: 1, program_revision: 1, status: 'valid', reward_id: '', can_correct: true },
    { appointment_id: 'ap_2', at: '2026-12-09T10:00:00', client: '', cycle: 1, program_revision: 1, status: 'reversed', reward_id: '', can_correct: false },
    { appointment_id: 'ap_3', at: '2026-12-08T10:00:00', client: '', cycle: 1, program_revision: 1, status: 'consumed', reward_id: 'lyr_x', can_correct: true }], page: 1, pages: 3, total: 25 } }, extra);
const preview = (extra = {}) => Object.assign({ appointment: { id: 'ap_3', date: '2026-12-08', time: '10:00', service_name: 'Corte <b>masculino</b>' }, client: { id: 'cli_1', name: 'Cliente Teste' }, professional: { id: 'pro_1', name: 'Pedro Barbeiro' },
  credit: { at: '2026-12-08T10:00:00', cycle: 1, program_revision: 1 }, outcome: 'revoke', already_reversed: false, state_token: 'tok_abcdef0123456789',
  balance: { before: 0, after: 5, target: 6, valid_before: 6, valid_after: 5 }, released_credits: 5, new_rewards: 0, reward: { id: 'lyr_x', status: 'available', discount_percent: 20, expires_at: '2027-01-10T10:00:00', redeemed_at: '', discount_cents: null } }, extra);

/** Envelope do transporte: { ok, data } ou { ok:false, error:{ code, message } } (um Error devolvido pelo teste vira falha). */
function respond(overrides = {}) {
  const wrap = value => (value instanceof Error ? { ok: false, error: { code: value.code || 'ERROR', message: value.message } } : { ok: true, data: value });
  return (name) => {
    if (overrides[name]) return wrap(overrides[name](name));
    if (name === 'apiAdminAccounts') return wrap({ items: [], page: 1, pages: 1, total: 0, counts: {}, summary: {} });
    if (name === 'apiAdminUserSummary') return wrap(summary());
    if (name === 'apiAdminUserSection') return wrap({ features: { waitlist: true, loyalty: true }, waitlist: { as_client: [] }, loyalty: {} });
    if (name === 'apiAdminLoyaltyDetail') return wrap(detail());
    if (name === 'apiAdminLoyaltyPreview') return wrap(preview());
    return wrap({});
  };
}
async function openEngagement(responder) {
  const h = loadClient(responder || respond());
  h.state.token = 'tok'; h.state.admin = 'adm';
  h.people.openFromHash('cli_1'); await flush();
  h.people.action('u-tab', { dataset: { section: 'engagement' } }); await flush(10);
  return h;
}
const html = h => h.people.renderUsers({});

test('LU01 a seção mostra profissional, programa e versão, créditos válidos, progresso, recompensas por situação e tabela compacta paginada', async () => {
  const h = await openEngagement();
  const out = html(h);
  for (const text of ['Fidelidade', 'Pedro Barbeiro', 'Versão 2', '20% de desconto', 'Créditos válidos', 'Progresso atual', '2 de 6', 'regras da versão 1', 'Disponíveis 1', 'Vencidas 1', 'Revogadas 2', '1 em análise',
    'Ajustes administrativos', 'Créditos', 'Recompensas', 'Página 1 de 3', '25 registro(s)', 'Estornado', 'Em recompensa', 'Válido']) assert.ok(out.includes(text), text);
  assert.equal((out.match(/data-action="loy-correct"/g) || []).length, 2, 'só créditos não estornados têm ação de corrigir');
  assert.doesNotMatch(out, /undefined|NaN|\[object/);
  const call = h.calls.find(c => c.name === 'apiAdminLoyaltyDetail');
  assert.deepEqual(JSON.parse(JSON.stringify(call.args.slice(2))), ['cli_1', { professional_id: '', kind: 'credits', page: 1 }]);
});

test('LU02 abas e paginação consultam o servidor (nada é filtrado no navegador) e voltam à página 1 ao trocar de tabela', async () => {
  const h = await openEngagement();
  h.people.action('loy-page', { dataset: { page: '2' } }); await flush();
  h.people.action('loy-kind', { dataset: { kind: 'adjustments' } }); await flush();
  h.people.action('loy-kind', { dataset: { kind: 'invalida' } }); await flush();
  const args = h.calls.filter(c => c.name === 'apiAdminLoyaltyDetail').map(c => JSON.parse(JSON.stringify(c.args[3])));
  assert.deepEqual(args, [{ professional_id: '', kind: 'credits', page: 1 }, { professional_id: 'pro_1', kind: 'credits', page: 2 }, { professional_id: 'pro_1', kind: 'adjustments', page: 1 }, { professional_id: 'pro_1', kind: 'credits', page: 1 }]);
});

test('LU03 cliente com mais de um profissional escolhe o escopo; profissional vê participantes e a coluna de cliente', async () => {
  const two = detail({ scopes: [scope(), scope({ professional: { id: 'pro_2', name: 'Segundo Pro' } })] });
  const h = await openEngagement(respond({ apiAdminLoyaltyDetail: () => two }));
  assert.match(html(h), /data-action="loy-scope" data-id="pro_2"/);
  h.people.action('loy-scope', { dataset: { id: 'pro_2' } }); await flush();
  assert.equal(JSON.parse(JSON.stringify(h.calls.filter(c => c.name === 'apiAdminLoyaltyDetail').pop().args[3])).professional_id, 'pro_2');
  const pro = await openEngagement(respond({ apiAdminUserSummary: () => summary('professional'),
    apiAdminLoyaltyDetail: () => detail({ role: 'professional', scopes: [scope({ participants: 12, in_progress: 4, balance: undefined, target: undefined, cycle: undefined })], table: { items: [{ appointment_id: 'ap_9', at: '2026-12-10T10:00:00', client: 'Ana Cliente', cycle: 1, program_revision: 1, status: 'valid', reward_id: '', can_correct: true }], page: 1, pages: 1, total: 1 } }) }));
  const out = html(pro);
  assert.ok(out.includes('Participantes') && out.includes('12') && out.includes('Ana Cliente') && out.includes('<th scope="col">Cliente</th>'));
  assert.doesNotMatch(out, /undefined|NaN/);
});

test('LU04 prévia de impacto: atendimento, crédito original, situação, impacto em linguagem clara, motivo obrigatório e confirmação explícita; texto do servidor é escapado', async () => {
  const h = await openEngagement();
  h.people.action('loy-correct', { dataset: { appointment: 'ap_3' } }); await flush();
  const out = html(h);
  for (const text of ['Corrigir crédito de fidelidade', 'Crédito original', 'Situação atual', 'Recompensa disponível', 'Impacto', 'será revogada', '5 crédito(s) válido(s) dela voltam ao saldo', 'Saldo: 0 → 5 de 6',
    'Motivo (obrigatório', 'Entendo o impacto acima e confirmo o estorno.', 'Confirmar estorno', 'Atualizar prévia', 'Cancelar']) assert.ok(out.includes(text), text);
  assert.ok(out.includes('Corte &lt;b&gt;masculino&lt;/b&gt;') && !out.includes('<b>masculino'));
  assert.equal(JSON.parse(JSON.stringify(h.calls.find(c => c.name === 'apiAdminLoyaltyPreview').args.slice(2))).join(), 'ap_3');
  assert.ok(!h.calls.some(c => c.name === 'apiAdminLoyaltyCorrect'), 'a prévia não grava');
});

test('LU05 cada desfecho tem texto próprio: resgatada é preservada sem cobrança; vencida permanece; já estornado não oferece formulário', async () => {
  const cases = { needs_review: [/resgatada\. O resgate é preservado/, /Nada é cobrado/], expired_unchanged: [/já venceu e permanece no histórico/], in_balance: [/Nenhuma recompensa depende dele/], already_reversed: [/já foi estornado/] };
  for (const [outcome, patterns] of Object.entries(cases)) {
    const h = await openEngagement(respond({ apiAdminLoyaltyPreview: () => preview({ outcome, already_reversed: outcome === 'already_reversed', reward: outcome === 'in_balance' || outcome === 'already_reversed' ? null : preview().reward }) }));
    h.people.action('loy-correct', { dataset: { appointment: 'ap_3' } }); await flush();
    const out = html(h);
    patterns.forEach(pattern => assert.match(out, pattern, outcome));
    assert.equal(out.includes('id="sa-loy-correct"'), outcome !== 'already_reversed', outcome);
  }
});

test('LU06 confirmar exige motivo e confirmação; envia operationId estável, o state_token da prévia e recarrega os dados afetados', async () => {
  const h = await openEngagement(respond({ apiAdminLoyaltyCorrect: () => ({ replayed: false, outcome: 'revoke', valid_credits: 5, balance: 5, new_rewards: 0 }) }));
  h.people.action('loy-correct', { dataset: { appointment: 'ap_3' } }); await flush();
  const send = async (values, extra = {}) => { const f = form('sa-loy-correct', { reason: { value: values.reason }, confirm: { checked: values.confirm } }, extra); h.people.submit(f); await flush(); return f; };
  await send({ reason: 'abc', confirm: true });
  assert.match(html(h), /Informe o motivo da correção/); assert.ok(!h.calls.some(c => c.name === 'apiAdminLoyaltyCorrect'));
  await send({ reason: 'Atendimento lançado por engano', confirm: false });
  assert.match(html(h), /Marque a confirmação/); assert.ok(!h.calls.some(c => c.name === 'apiAdminLoyaltyCorrect'));
  const before = h.calls.filter(c => c.name === 'apiAdminLoyaltyDetail').length;
  await send({ reason: 'Atendimento lançado por engano', confirm: true });
  const call = h.calls.find(c => c.name === 'apiAdminLoyaltyCorrect');
  assert.ok(call, 'chamou a correção');
  const [opId, appointment, reason, token] = call.args.slice(2);
  assert.match(opId, /^[A-Za-z0-9_-]{16,80}$/); assert.equal(appointment, 'ap_3'); assert.equal(reason, 'Atendimento lançado por engano'); assert.equal(token, 'tok_abcdef0123456789');
  await flush(10);
  assert.ok(h.calls.filter(c => c.name === 'apiAdminLoyaltyDetail').length > before, 'recarregou o detalhe de fidelidade');
  assert.ok(h.calls.some(c => c.name === 'apiAdminUserSummary' && h.calls.indexOf(c) > h.calls.indexOf(call)), 'recarregou o resumo do usuário');
  assert.ok(!html(h).includes('id="sa-loy-correct"'), 'painel fechado depois de confirmar');
});

test('LU07 estado alterado desde a prévia (STALE_ACTION): nada é aplicado, a prévia é recarregada e a pessoa precisa confirmar de novo', async () => {
  let previews = 0;
  const h = await openEngagement(respond({
    apiAdminLoyaltyPreview: () => preview({ state_token: 'tok_' + (++previews) + 'aaaaaaaaaaaaaa' }),
    apiAdminLoyaltyCorrect: () => Object.assign(new Error('O estado da fidelidade mudou desde a prévia. Atualize a prévia e confirme novamente.'), { code: 'STALE_ACTION' }) }));
  h.people.action('loy-correct', { dataset: { appointment: 'ap_3' } }); await flush();
  h.people.submit(form('sa-loy-correct', { reason: { value: 'Atendimento lançado por engano' }, confirm: { checked: true } })); await flush(10);
  assert.equal(previews, 2, 'a prévia foi recarregada');
  const out = html(h);
  assert.match(out, /mudou desde a prévia/); assert.ok(out.includes('Atendimento lançado por engano'), 'o motivo digitado é preservado');
  assert.doesNotMatch(out, /name="confirm"[^>]*checked/, 'a confirmação precisa ser dada de novo');
});

test('LU08 erro ao carregar o detalhe oferece nova tentativa; cancelar fecha o painel sem chamar o servidor', async () => {
  let fail = true;
  const h = await openEngagement(respond({ apiAdminLoyaltyDetail: () => { if (fail) return new Error('Falha de teste'); return detail(); } }));
  assert.match(html(h), /role="alert"/); assert.match(html(h), /Falha de teste/);
  fail = false; h.people.action('loy-retry', { dataset: {} }); await flush(10);
  assert.match(html(h), /Pedro Barbeiro/);
  h.people.action('loy-correct', { dataset: { appointment: 'ap_3' } }); await flush();
  h.people.action('loy-cancel', { dataset: {} });
  assert.ok(!html(h).includes('id="sa-loy-panel"')); assert.ok(!h.calls.some(c => c.name === 'apiAdminLoyaltyCorrect'));
});
