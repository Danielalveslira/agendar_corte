'use strict';
/** Superadmin → Configurações → Notificações por e-mail: renderização, escape, payloads e fluxo de reprocessamento (DOM simulado). */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const TRANSPORT = require('./helpers/transport-src');

const ROOT = path.join(__dirname, '..');
const EXPORTS = 'renderTab,state,renderEngagement,handleEngagementAction,handleNotificationSubmit,loadEngSub';

function loadClient(responder) {
  const source = fs.readFileSync(path.join(ROOT, 'SuperadminClient.html'), 'utf8')
    .replace(/^<script>\s*/, '').replace(/\s*<\/script>\s*$/, '')
    .replace('return {navigate};', 'return {navigate,' + EXPORTS + '};');
  const calls = [];
  const runner = { withSuccessHandler(handler) { this.ok = handler; return this; }, withFailureHandler(handler) { this.fail = handler; return this; } };
  const proxy = new Proxy(runner, { get(target, prop) {
    if (prop in target) return target[prop];
    return (...args) => {
      calls.push({ name: prop, args });
      const reply = responder(prop, args);
      Promise.resolve().then(() => (reply instanceof Error ? target.fail(reply) : target.ok(reply)));
    };
  } });
  const root = { className: '', innerHTML: '', dataset: {}, querySelector: () => null, querySelectorAll: () => [] };
  const context = {
    document: { getElementById: () => root, addEventListener() {}, querySelectorAll: () => [], querySelector: () => null, documentElement: { dataset: {}, style: { setProperty() {} } } },
    window: { google: { script: { run: proxy } }, addEventListener() {}, innerHeight: 800, scrollY: 0, scrollTo() {} }, google: { script: { run: proxy } },
    FormData: class { constructor(form) { this.values = form.values || {}; } [Symbol.iterator]() { return Object.entries(this.values)[Symbol.iterator](); } },
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} }, localStorage: { getItem: () => null, setItem() {} },
    Intl, Date, Map, Set, URL, JSON, Math, Number, String, Array, Object, Error, Promise, performance: { now: () => 0 },
    crypto: { randomUUID: (() => { let n = 0; return () => '00000000-0000-4000-8000-' + String(++n).padStart(12, '0'); })() },
    requestAnimationFrame() {}, MarkdownRenderer: { render: s => s, safeImageUrl: () => '' }
  };
  vm.createContext(context);
  vm.runInContext(TRANSPORT + '\n' + source + '\nthis.ui = SuperadminUI;', context);
  return { ui: context.ui, calls };
}


const form = (id, elements, extra = {}) => Object.assign({ id, dataset: {}, elements, values: {}, querySelector: () => null, closest: () => null, isConnected: false }, extra);
const flush = () => new Promise(resolve => setTimeout(resolve, 0));
const engOverview = (extra = {}) => Object.assign({
  config: { waitlist: { enabled: true, max_active_per_client: 5, horizon_days: 7, batch_per_release: 3, cooldown_minutes: 60, max_notices_per_request: 3 },
    loyalty: { enabled: false }, revision: 4,
    limits: { max_active_per_client: { min: 1, max: 10, def: 5 }, horizon_days: { min: 1, max: 14, def: 7 }, batch_per_release: { min: 1, max: 10, def: 3 }, cooldown_minutes: { min: 15, max: 1440, def: 60 }, max_notices_per_request: { min: 1, max: 10, def: 3 } } },
  period_days: 30, generated_at: '2026-12-14T10:00:01',
  metrics: { waitlist: { requests_created: 12, active: 4, fulfilled: 5, fulfilled_after_notice: 3, cancelled: 1, pending_releases: 0, notices: { generated: 9, sent: 8, failed: 1, suppressed: 0 } },
    loyalty: { programs_total: 3, programs_active: 2, credits: 40, rewards_issued: 6, rewards_redeemed: 4, rewards_available: 2, rewards_expired: 0, discount_cents_registered: 12500 } }
}, extra);
const limitsEls = { limit_max_active_per_client: { value: '5' }, limit_horizon_days: { value: '7' }, limit_batch_per_release: { value: '3' }, limit_cooldown_minutes: { value: '60' }, limit_max_notices_per_request: { value: '3' } };

test('EU01 a tela mostra módulos desligados por padrão, limites, indicadores sem dados pessoais e a explicação dos cálculos', () => {
  const { ui } = loadClient(() => ({ ok: true, data: {} }));
  const v = ui.state.views.engagement; v.sub = 'home'; v.overview = engOverview();
  const html = ui.renderTab('settings', {});
  for (const text of ['Lista de espera e fidelidade', 'Lista de espera inteligente', 'Programa de fidelidade', 'Salvar configurações', 'Solicitações criadas', 'Atendidas após aviso',
    'Recompensas emitidas', 'Desconto registrado', 'Como cada número é calculado', 'Executar diagnóstico', 'Limites da lista de espera']) assert.ok(html.includes(text), text);
  assert.equal((html.match(/class="sa-switch"/g) || []).length, 2);
  assert.match(html, /name="waitlist_enabled"[^>]*checked/); assert.doesNotMatch(html, /name="loyalty_enabled"[^>]*checked/);
  assert.match(html, /name="limit_horizon_days"[^>]*max="14"/);
  assert.doesNotMatch(html, /undefined|NaN|\[object/);
});

test('EU02 estado de carregamento e de erro oferecem nova tentativa sem quebrar', () => {
  const { ui } = loadClient(() => ({ ok: true, data: {} }));
  const v = ui.state.views.engagement; v.sub = 'home'; v.overview = null;
  assert.match(ui.renderEngagement(), /Carregando/);
  v.error = 'Falha de teste <b>';
  const html = ui.renderEngagement();
  assert.match(html, /role="alert"/); assert.ok(html.includes('Falha de teste &lt;b&gt;')); assert.match(html, /Tentar novamente/);
});

test('EU03 salvar envia módulos, limites inteiros, revisão esperada e operationId estável; reenvio idêntico reutiliza a operação', async () => {
  const { ui, calls } = loadClient((name) => name === 'apiAdminEngagementOverview' ? { ok: true, data: engOverview() } : { ok: true, data: {} });
  const v = ui.state.views.engagement; v.sub = 'home'; v.overview = engOverview();
  const els = Object.assign({ waitlist_enabled: { checked: true }, loyalty_enabled: { checked: true } }, limitsEls);
  const f = form('sa-eng-config', els);
  await ui.handleNotificationSubmit(f);
  const save = calls.find(c => c.name === 'apiAdminEngagementSave');
  assert.ok(save, 'chamou o endpoint'); const [, , opId, payload] = save.args;
  assert.match(opId, /^[A-Za-z0-9_-]{16,80}$/);
  assert.deepEqual(JSON.parse(JSON.stringify(payload)), { waitlist_enabled: true, loyalty_enabled: true,
    limits: { max_active_per_client: 5, horizon_days: 7, batch_per_release: 3, cooldown_minutes: 60, max_notices_per_request: 3 }, expected_revision: 4 });
  v.overview = engOverview();
  await ui.handleNotificationSubmit(form('sa-eng-config', els, { dataset: f.dataset }));
  assert.equal(calls.filter(c => c.name === 'apiAdminEngagementSave')[1].args[2], opId);
});

test('EU04 limites não inteiros bloqueiam o envio no cliente', async () => {
  const { ui, calls } = loadClient(() => ({ ok: true, data: engOverview() }));
  const v = ui.state.views.engagement; v.sub = 'home'; v.overview = engOverview();
  const els = Object.assign({ waitlist_enabled: { checked: true }, loyalty_enabled: { checked: false } }, limitsEls, { limit_horizon_days: { value: '2.5' } });
  await ui.handleNotificationSubmit(form('sa-eng-config', els));
  assert.ok(!calls.some(c => c.name === 'apiAdminEngagementSave'));
  const empty = Object.assign({ waitlist_enabled: { checked: true }, loyalty_enabled: { checked: false } }, limitsEls, { limit_cooldown_minutes: { value: '' } });
  await ui.handleNotificationSubmit(form('sa-eng-config', empty));
  assert.ok(!calls.some(c => c.name === 'apiAdminEngagementSave'));
});

test('EU05 revisão desatualizada recarrega a configuração em vez de sobrescrever', async () => {
  const stale = loadClient((name) => name === 'apiAdminEngagementOverview' ? { ok: true, data: engOverview({ config: Object.assign(engOverview().config, { revision: 9 }) }) }
    : { ok: false, error: { code: 'STALE_ACTION', message: 'As configurações foram alteradas por outra sessão.' } });
  const v = stale.ui.state.views.engagement; v.sub = 'home'; v.overview = engOverview();
  const els = Object.assign({ waitlist_enabled: { checked: true }, loyalty_enabled: { checked: false } }, limitsEls);
  await stale.ui.handleNotificationSubmit(form('sa-eng-config', els)); await flush(); await flush();
  assert.ok(stale.calls.some(c => c.name === 'apiAdminEngagementOverview'), 'recarregou os dados atuais');
  assert.equal(v.overview?.config?.revision, 9);
});

test('EU06 abrir, trocar período e diagnosticar usam apenas leituras de administração', async () => {
  const { ui, calls } = loadClient((name) => name === 'apiAdminEngagementOverview' ? { ok: true, data: engOverview() }
    : { ok: true, data: { waitlist: { pending_releases: 1, active: 2 }, loyalty: { missing_credits: 0, missing_rewards: 0, missing_redeem_events: 0 }, notification_failures: { waitlist_slot: 1, loyalty_reward: 0 } } });
  const btn = (days) => ({ dataset: { days: String(days) }, disabled: false });
  await ui.handleEngagementAction(btn(), 'eng-open'); await flush(); await flush();
  assert.equal(ui.state.views.engagement.sub, 'home');
  await ui.handleEngagementAction(btn(90), 'eng-days'); await flush(); await flush();
  assert.equal(ui.state.views.engagement.days, 90);
  await ui.handleEngagementAction(btn(5), 'eng-days'); await flush(); await flush();
  assert.equal(ui.state.views.engagement.days, 30, 'período inválido volta ao padrão');
  await ui.handleEngagementAction(btn(), 'eng-diagnose');
  assert.ok(ui.state.views.engagement.diag);
  assert.match(ui.renderEngagement(), /Avisos com falha/);
  assert.ok(!calls.some(c => c.name === 'apiAdminEngagementSave'), 'nenhuma escrita');
});
