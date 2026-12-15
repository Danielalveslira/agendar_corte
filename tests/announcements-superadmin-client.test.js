'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const TRANSPORT = require('./helpers/transport-src');

const EXPORTS = 'renderTab,state,renderAnnouncements,renderAnnouncementEditor,renderAnnouncementPreview,newAnnouncementEditor,announcementPayload,' +
  'saveAnnouncement,runAnnouncementConfirm,announcementActions,invalidateSession,annSummaryText,handleAnnouncementAction';

function loadClient(responder) {
  const source = fs.readFileSync(path.join(__dirname, '..', 'SuperadminClient.html'), 'utf8')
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
    window: { google: { script: { run: proxy } }, addEventListener() {}, innerHeight: 800, scrollY: 0, scrollTo() {} },
    google: { script: { run: proxy } },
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
const form = (values, extra = {}) => Object.assign({ values, dataset: {}, querySelector: () => null, closest: () => null, isConnected: false, elements: [] }, extra);
const item = (extra = {}) => Object.assign({ id: 'ann_abc12345', title: 'Novidades', type: 'informative', audience_type: 'all', status: 'published', state: 'active',
  target_count: null, starts_at: '2026-12-14T09:00:00', ends_at: '2026-12-20T23:59:00', published_at: '2026-12-14T09:00:00', closed_at: '', reads: 18 }, extra);

test('the Comunicados module is part of the existing navigation and renders with empty and real data', () => {
  const { ui } = loadClient(() => ({ ok: true, data: {} }));
  const empty = ui.renderTab('announcements', {});
  assert.match(empty, /Nenhum comunicado ainda/);
  assert.match(empty, /data-action="ann-new"/);
  const none = ui.renderTab('announcements', undefined);
  assert.ok(none.length > 20);
  const html = ui.renderTab('announcements', { items: [item(), item({ id: 'ann_draft0001', title: 'Rascunho', state: 'draft', status: 'draft', reads: null }),
    item({ id: 'ann_future001', title: 'Manutenção', type: 'maintenance', state: 'scheduled', reads: null })], page: 1, pages: 1, total: 3,
    counts: { all: 3, draft: 1, scheduled: 1, active: 1, closed: 0 } });
  for (const tab of ['Todos (3)', 'Rascunhos (1)', 'Programados (1)', 'Ativos (1)', 'Encerrados (0)']) assert.ok(html.includes(tab), tab);
  assert.match(html, /Informativo/);
  assert.match(html, /Manutenção/);
  assert.match(html, /Programado/);
  assert.match(html, /<td data-label="Leituras">18<\/td>/);
  assert.match(html, /<td data-label="Leituras">—<\/td>/);
});

test('row actions only offer what the state allows', () => {
  const { ui } = loadClient(() => ({ ok: true, data: {} }));
  const keys = state => Array.from(ui.announcementActions({ state })).map(pair => pair[0]);
  assert.deepEqual(keys('draft'), ['ann-detail', 'ann-edit', 'ann-publish']);
  assert.deepEqual(keys('scheduled'), ['ann-detail', 'ann-new-version', 'ann-close']);
  assert.deepEqual(keys('active'), ['ann-detail', 'ann-new-version', 'ann-close']);
  assert.deepEqual(keys('closed'), ['ann-detail', 'ann-new-version']);
  assert.deepEqual(keys('expired'), ['ann-detail', 'ann-new-version']);
});

test('everything coming from announcements is escaped in the list, editor, picker and preview', () => {
  const { ui } = loadClient(() => ({ ok: true, data: {} }));
  const evil = '<img src=x onerror=alert(1)>"\'&';
  const list = ui.renderTab('announcements', { items: [item({ title: evil })], page: 1, pages: 1, counts: {} });
  assert.ok(!list.includes('<img'), 'list title escaped');
  ui.state.views.announcements.editor = ui.newAnnouncementEditor({ values: { title: evil, body: '<script>alert(1)</script>', audience_type: 'selected',
    cta_label: evil, cta_url: 'https://example.com/?a="x"' }, targets: [{ user_id: 'pro_1', name: evil }] });
  const editor = ui.state.views.announcements.editor;
  editor.recipients.items = [{ user_id: 'pro_2', name: evil, specialty: evil, city: '<b>', state: 'RN' }];
  editor.preview = true;
  const html = ui.renderAnnouncementEditor();
  assert.ok(!html.includes('<img'), 'no raw tag from names/titles');
  assert.ok(!html.includes('<script'), 'no raw script from the body');
  assert.ok(!html.includes('<b>'));
  assert.ok(html.includes('&lt;img src=x'), 'content is shown escaped');
  assert.match(html, /Contas selecionadas \(1 de 200\)/);
  assert.match(html, /data-action="ann-add-target" data-id="pro_2"/);
  // the picker is only rendered for "selected"
  editor.values.audience_type = 'all';
  assert.ok(!ui.renderAnnouncementEditor().includes('sa-ann-picker'));
});

test('the preview mirrors the professional card and detail: type, 140-character summary, full body, CTA only for https', () => {
  const { ui } = loadClient(() => ({ ok: true, data: {} }));
  const long = 'Palavra '.repeat(40) + 'FIM';
  const html = ui.renderAnnouncementPreview({ title: 'Manutenção', body: long, type: 'important', starts_at: '2026-12-14T09:00', cta_label: 'Ver', cta_url: 'https://example.com/x' });
  assert.match(html, /<strong>Importante<\/strong> — Manutenção/);
  assert.match(html, /Ler comunicado/);
  assert.match(html, /Não lido/);
  assert.match(html, /Importante · 14\/12\/2026|Importante<\/strong>/);
  const summary = ui.annSummaryText(long);
  assert.equal(summary.length, 140);
  assert.ok(summary.endsWith('…'));
  assert.ok(!html.includes('FIM</p>') && html.includes('FIM</div>'), 'summary is cut, the detail shows the whole message');
  assert.match(html, /class="sa-ann-cta" aria-disabled="true">Ver</);
  const unsafe = ui.renderAnnouncementPreview({ title: 't', body: 'b', cta_label: 'Ver', cta_url: 'javascript:alert(1)' });
  assert.ok(!unsafe.includes('sa-ann-cta" aria-disabled'), 'no CTA for non-https links');
  assert.ok(!unsafe.includes('javascript:'));
});

test('payload sent to the server: ids sorted and never the typed names; audience all sends no recipients', () => {
  const { ui } = loadClient(() => ({ ok: true, data: {} }));
  const editor = ui.newAnnouncementEditor({ id: 'ann_abc12345', supersedes: 'ann_old000001', values: { title: ' Título ', body: 'Corpo', type: 'promotion',
    audience_type: 'selected', starts_at: '2026-12-14T09:00', ends_at: '2026-12-20T10:00', cta_label: '', cta_url: '' },
  targets: [{ user_id: 'pro_b', name: 'B' }, { user_id: 'pro_a', name: 'A' }] });
  const payload = JSON.parse(JSON.stringify(ui.announcementPayload(editor)));
  assert.deepEqual(payload.target_ids, ['pro_a', 'pro_b']);
  assert.equal(payload.title, 'Título');
  assert.equal(payload.supersedes_id, 'ann_old000001');
  assert.equal(payload.id, 'ann_abc12345');
  assert.ok(!JSON.stringify(payload).includes('"name"'));
  editor.values.audience_type = 'all';
  assert.deepEqual(JSON.parse(JSON.stringify(ui.announcementPayload(editor).target_ids)), []);
});

test('saving reuses the operation id for an identical retry and mints a new one when the content changes', async () => {
  let mode = 'uncertain';
  const { ui, calls } = loadClient((name, args) => {
    if (name === 'apiAdminSaveAnnouncement') return mode === 'uncertain' ? { ok: false, error: { code: 'INTERNAL_ERROR', message: 'x' } }
      : { ok: true, data: { id: 'ann_' + args[2], title: args[3].title } };
    if (name === 'apiAdminGetOperation') return { ok: true, data: { status: 'missing' } };
    return { ok: true, data: {} };
  });
  ui.state.token = 't'; ui.state.admin = 'a';
  const editor = ui.newAnnouncementEditor({ values: { title: 'Um', body: 'Corpo', ends_at: '2026-12-20T10:00' } });
  ui.state.views.announcements.editor = editor;
  assert.equal(await ui.saveAnnouncement(), null);
  const first = calls.filter(c => c.name === 'apiAdminSaveAnnouncement')[0].args[2];
  assert.equal(await ui.saveAnnouncement(), null);
  assert.equal(calls.filter(c => c.name === 'apiAdminSaveAnnouncement')[1].args[2], first, 'identical retry keeps the same operation id');
  editor.values.title = 'Dois';
  await ui.saveAnnouncement();
  assert.notEqual(calls.filter(c => c.name === 'apiAdminSaveAnnouncement')[2].args[2], first, 'changed content, new operation');
  mode = 'ok';
  const saved = await ui.saveAnnouncement();
  assert.ok(saved.id.startsWith('ann_'));
  assert.equal(editor.id, saved.id, 'the draft id is kept for the next save');
  await ui.saveAnnouncement();
  const last = calls.filter(c => c.name === 'apiAdminSaveAnnouncement').pop();
  assert.equal(last.args[3].id, saved.id, 'subsequent saves update the same draft');
  assert.ok(!('user_id' in last.args[3]));
});

test('publish and close confirmations are idempotent on retry and never claim success on an uncertain result', async () => {
  let mode = 'network';
  const { ui, calls } = loadClient((name, args) => {
    if (name === 'apiAdminPublishAnnouncement') return mode === 'network' ? new Error('offline') : { ok: true, data: { id: args[3] } };
    if (name === 'apiAdminCloseAnnouncement') return { ok: true, data: { id: args[3] } };
    if (name === 'apiAdminGetOperation') return { ok: true, data: { status: 'pending' } };
    return { ok: true, data: {} };
  });
  ui.state.token = 't'; ui.state.admin = 'a';
  const messages = [];
  const node = { hidden: true, className: '', set textContent(v) { messages.push(v); } };
  const confirm = () => form({}, { querySelector: selector => (selector === '.sa-operation-status' ? node : null) });
  ui.state.views.announcements.confirm = { kind: 'publish', id: 'ann_abc12345', operationId: '', fingerprint: '' };
  await ui.runAnnouncementConfirm(confirm());
  await ui.runAnnouncementConfirm(confirm());
  const publishes = calls.filter(c => c.name === 'apiAdminPublishAnnouncement');
  assert.equal(publishes.length, 2);
  assert.equal(publishes[0].args[2], publishes[1].args[2], 'same operation id on retry');
  assert.equal(publishes[0].args[3], 'ann_abc12345');
  assert.ok(messages.every(text => /processamento|incerto/i.test(text)), 'uncertain outcome is reported, not confirmed: ' + messages.join('|'));
  assert.notEqual(ui.state.views.announcements.confirm, null, 'dialog stays open for a safe retry');
  mode = 'ok';
  await ui.runAnnouncementConfirm(confirm());
  assert.equal(ui.state.views.announcements.editor, null);
  ui.state.views.announcements.confirm = { kind: 'close', id: 'ann_abc12345', operationId: '', fingerprint: '' };
  await ui.runAnnouncementConfirm(form({ reason: 'Obsoleto' }, { querySelector: selector => (selector === '.sa-operation-status' ? node : null) }));
  const closed = calls.filter(c => c.name === 'apiAdminCloseAnnouncement').pop();
  assert.deepEqual(closed.args.slice(3), ['ann_abc12345', 'Obsoleto']);
});

test('logging out discards the editor, detail and pending confirmation', () => {
  const { ui } = loadClient(() => ({ ok: true, data: {} }));
  const view = ui.state.views.announcements;
  view.editor = ui.newAnnouncementEditor({ values: { title: 'Rascunho privado' } });
  view.detail = { id: 'ann_abc12345', body: 'privado' };
  view.confirm = { kind: 'publish', id: 'ann_abc12345' };
  ui.invalidateSession('Encerrada');
  assert.equal(view.editor, null);
  assert.equal(view.detail, null);
  assert.equal(view.confirm, null);
});
