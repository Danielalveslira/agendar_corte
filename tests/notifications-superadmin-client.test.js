'use strict';
/** Superadmin → Configurações → Notificações por e-mail: renderização, escape, payloads e fluxo de reprocessamento (DOM simulado). */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const TRANSPORT = require('./helpers/transport-src');

const ROOT = path.join(__dirname, '..');
const EXPORTS = 'renderTab,state,renderNotifications,handleNotificationAction,handleNotificationSubmit,loadNotifSub';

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

const overview = (extra = {}) => Object.assign({
  config: { enabled: true, revision: 3, activated_at: '2026-12-14T09:00:00', updated_at: '2026-12-14T09:00:00',
    types: { confirmed: { on: true }, rescheduled: { on: true }, cancelled: { on: true }, review: { on: false } } },
  can_enable: true, enable_blockers: [],
  diagnostics: { state: 'active', enabled: true, paused: false, last_run: { finished_at: '2026-12-14T10:00:00', duration_ms: 420, sent: 3, suppressed: 0, failed: 0, uncertain: 0, retried: 0 },
    minutes_since_last_run: 1, last_ok_at: '2026-12-14T10:00:00', trigger: { status: 'installed' }, quota: { known: true, remaining: 88, at: '2026-12-14T10:00:00', reserve: 30 },
    backlog: { queued: 3, oldest_open_age_minutes: 2 }, link_base_configured: true, environment: { name: 'Produção (padrão)', production: true }, alerts: ['UNCERTAIN_PRESENT'] },
  metrics: { sent_today: 42, queued: 3, failed: 0, uncertain: 2, suppressed: 5 }, quota: { known: true, remaining: 88, at: '2026-12-14T10:00:00', reserve: 30 },
  generated_at: '2026-12-14T10:00:01' }, extra);
const form = (id, elements, extra = {}) => Object.assign({ id, dataset: {}, elements, values: {}, querySelector: () => null, closest: () => null, isConnected: false }, extra);
const flush = () => new Promise(resolve => setTimeout(resolve, 0));

test('NU01 a tela espelha o cartão do protótipo: 4 indicadores, 4 interruptores e 5 ferramentas — sem controle fictício de lembrete', () => {
  const { ui } = loadClient(() => ({ ok: true, data: {} }));
  ui.state.views.notifications.sub = 'home'; ui.state.views.notifications.overview = overview();
  const html = ui.renderTab('settings', {});
  for (const text of ['Notificações por e-mail', 'Monitoramento e configurações de envio', 'Enviados hoje', 'Na fila', 'Com falha', 'Cota restante', 'Notificações automáticas',
    'Confirmação de agendamento', 'Remarcação', 'Cancelamento', 'Solicitação de avaliação', 'Ferramentas', 'Enviar e-mail de teste', 'Histórico de notificações', 'Consultar falhas', 'Diagnóstico do processador'])
    assert.ok(html.includes(text), text);
  assert.doesNotMatch(html, /Lembrete/i); assert.doesNotMatch(html, /Indicadores ilustrativos|Proposta visual/);
  for (const text of ['Boas-vindas ao profissional', 'Cadastro aprovado', 'Condição promocional concedida', 'Período gratuito iniciado', 'Pagamento de assinatura confirmado']) assert.ok(html.includes(text), text);
  assert.equal((html.match(/class="sa-switch"/g) || []).length, 12);         // módulo + 4 tipos de agendamento + 5 e-mails comerciais do profissional + 2 (lista de espera e fidelidade, desligados por padrão)
  assert.match(html, /name="type_review"(?![^>]*checked)/);                    // tipo desligado aparece desligado
  assert.match(html, />42</); assert.match(html, />88</); assert.match(html, /2 envio\(s\) incerto\(s\)/);
  assert.match(html, /role="switch"/); assert.match(html, /Salvar configurações/);
  assert.match(html, /data-action="notif-open" data-sub="history"/);
});

test('NU02 a lista de Configurações oferece a entrada para o módulo', () => {
  const { ui } = loadClient(() => ({ ok: true, data: {} }));
  const html = ui.renderTab('settings', { commercial_active: true, ai_operations: {} });
  assert.match(html, /data-action="notif-open" data-sub="home"/);
});

test('NU03 sem dados: estado de carregamento; erro: mensagem com tentar novamente; cota desconhecida é exibida como tal', () => {
  const { ui } = loadClient(() => ({ ok: true, data: {} }));
  ui.state.views.notifications.sub = 'home';
  assert.match(ui.renderNotifications(), /Carregando indicadores/);
  ui.state.views.notifications.error = 'Falha de comunicação.';
  assert.match(ui.renderNotifications(), /role="alert"[^>]*>Falha de comunicação\./); assert.match(ui.renderNotifications(), /notif-refresh/);
  ui.state.views.notifications.error = '';
  ui.state.views.notifications.overview = overview({ quota: { known: false }, diagnostics: Object.assign(overview().diagnostics, { quota: { known: false, reserve: 30 } }) });
  assert.match(ui.renderNotifications(), /Desconhecida/);
});

test('NU04 desativado e com pré-requisito pendente: interruptor do módulo bloqueado e motivo claro', () => {
  const { ui } = loadClient(() => ({ ok: true, data: {} }));
  ui.state.views.notifications.sub = 'home';
  ui.state.views.notifications.overview = overview({ can_enable: false, enable_blockers: ['WORKER_NOT_VERIFIED', 'LINK_BASE_MISSING'],
    config: Object.assign(overview().config, { enabled: false }) });
  const html = ui.renderNotifications();
  assert.match(html, /name="enabled"[^>]* disabled/); assert.match(html, /prepararNotificacoesEmail/); assert.match(html, /NOTIFICATIONS_BASE_URL/);
});

test('NU05 histórico e falhas: conteúdo do servidor é escapado, destinatário mascarado, ações só onde cabem', () => {
  const { ui } = loadClient(() => ({ ok: true, data: {} }));
  const evil = '<img src=x onerror=alert(1)>';
  const items = [{ id: 'ntf_' + 'a'.repeat(24), type_label: evil, status: 'uncertain', attempts: 1, created_at: '2026-12-14T09:00:00', reason: evil, can_reprocess: true, needs_decision: true,
      recipient: { name: evil, email_masked: 'cl•••@e•••.test' } },
    { id: 'ntf_' + 'b'.repeat(24), type_label: 'Confirmação', status: 'sent', attempts: 1, created_at: '2026-12-14T09:00:00', reason: '', can_reprocess: false, recipient: null }];
  const v = ui.state.views.notifications; v.sub = 'issues'; v.issues = { items, page: 1, pages: 2, total: 2 };
  const html = ui.renderNotifications();
  assert.ok(!html.includes('<img'), 'sem tag crua'); assert.match(html, /cl•••@e•••\.test/);
  assert.equal((html.match(/data-action="notif-reprocess"/g) || []).length, 1); assert.match(html, /data-uncertain="1"/);
  assert.match(html, /Página 1 de 2/); assert.match(html, /pode já ter chegado ao cliente/);
});

test('NU06 pré-visualização usa iframe sandbox sem permissões e escapa o srcdoc', () => {
  const { ui } = loadClient(() => ({ ok: true, data: {} }));
  const v = ui.state.views.notifications; v.sub = 'preview';
  v.preview.data = { subject: 'Assunto', html: '<html><body><script>alert(1)</script>"x"</body></html>', text: 'texto <b>' };
  const html = ui.renderNotifications();
  assert.match(html, /<iframe[^>]+sandbox=""/); assert.match(html, /referrerpolicy="no-referrer"/);
  assert.ok(!html.includes('<script>alert(1)')); assert.ok(html.includes('&lt;script&gt;'));
  assert.ok(!/allow-scripts|allow-same-origin/.test(html));
});

test('NU07 salvar envia tipos, revisão esperada e operationId estável; erro de revisão recarrega', async () => {
  const { ui, calls } = loadClient((name) => name === 'apiAdminNotificationsOverview' ? { ok: true, data: overview() } : { ok: true, data: { config: {}, suppressed: 2 } });
  const v = ui.state.views.notifications; v.sub = 'home'; v.overview = overview();
  const elements = { enabled: { checked: true }, type_confirmed: { checked: true }, type_rescheduled: { checked: false }, type_cancelled: { checked: true }, type_review: { checked: false } };
  const f = form('sa-notif-config', elements);
  await ui.handleNotificationSubmit(f);
  const save = calls.find(c => c.name === 'apiAdminNotificationsSave');
  assert.ok(save, 'chamou o endpoint'); const [, , opId, payload] = save.args;
  assert.match(opId, /^[A-Za-z0-9_-]{16,80}$/);
  assert.deepEqual(JSON.parse(JSON.stringify(payload)), { enabled: true, types: { confirmed: true, rescheduled: false, cancelled: true, review: false,
    pro_welcome: false, pro_approved: false, promo_granted: false, trial_started: false, payment_confirmed: false, waitlist_slot: false, loyalty_reward: false }, expected_revision: 3 });
  await ui.handleNotificationSubmit(form('sa-notif-config', elements, { dataset: f.dataset }));   // reenvio idêntico reutiliza a operação
  const second = calls.filter(c => c.name === 'apiAdminNotificationsSave')[1];
  assert.equal(second.args[2], opId);
  const stale = loadClient((name) => name === 'apiAdminNotificationsOverview' ? { ok: true, data: overview() } : { ok: false, error: { code: 'STALE_CONFIG', message: 'As configurações foram alteradas por outra sessão.' } });
  stale.ui.state.views.notifications.sub = 'home'; stale.ui.state.views.notifications.overview = overview();
  await stale.ui.handleNotificationSubmit(form('sa-notif-config', elements)); await flush();
  assert.ok(stale.calls.some(c => c.name === 'apiAdminNotificationsOverview'), 'recarregou após revisão antiga');
});

test('NU08 navegação abre o subitem, carrega os dados corretos e volta', async () => {
  const { ui, calls } = loadClient(name => ({ ok: true, data: name === 'apiAdminNotificationsOverview' ? overview() : { items: [], page: 1, pages: 1, total: 0 } }));
  const btn = (action, data) => ({ dataset: Object.assign({ action }, data), disabled: false, textContent: '', getBoundingClientRect: () => ({ width: 0 }), setAttribute() {}, removeAttribute() {}, classList: { add() {}, remove() {} }, style: {} });
  await ui.handleNotificationAction(btn('notif-open', { sub: 'history' }), 'notif-open'); await flush();
  assert.equal(ui.state.views.notifications.sub, 'history');
  assert.ok(calls.some(c => c.name === 'apiAdminNotificationsHistory' && c.args[2].page === 1));
  await ui.handleNotificationAction(btn('notif-open', { sub: 'issues' }), 'notif-open'); await flush();
  assert.ok(calls.some(c => c.name === 'apiAdminNotificationsIssues'));
  await ui.handleNotificationAction(btn('notif-back'), 'notif-back'); assert.equal(ui.state.views.notifications.sub, 'home');
  await ui.handleNotificationAction(btn('notif-back'), 'notif-back'); assert.equal(ui.state.views.notifications.sub, '');
  await ui.handleNotificationAction(btn('notif-open', { sub: 'preview' }), 'notif-open'); await flush();
  assert.ok(calls.some(c => c.name === 'apiAdminNotificationsPreview' && c.args[2] === 'confirmed'));
});

test('NU09 e-mail de teste: só envia o tipo (sem campo de destinatário) e informa o resultado', async () => {
  const { ui, calls } = loadClient(() => ({ ok: true, data: { mode: 'dry_run', note: 'Ambiente sem envio real autorizado: nada foi enviado (simulação).' } }));
  const v = ui.state.views.notifications; v.sub = 'test';
  const html = ui.renderNotifications();
  assert.doesNotMatch(html, /name="(to|email|recipient|destinatario)"/i); assert.match(html, /somente para a caixa verificada da sua própria conta/);
  await ui.handleNotificationSubmit(form('sa-notif-test', { type: { value: 'cancelled' } }));
  const call = calls.find(c => c.name === 'apiAdminNotificationsTest');
  assert.equal(call.args.length, 4); assert.equal(call.args[3], 'cancelled');
  assert.equal(v.test.ok, true); assert.match(v.test.message, /simulação/);
});
