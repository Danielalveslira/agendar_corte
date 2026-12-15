'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createAnnouncementsWorld } = require('./helpers/announcements-world');

function world(options) {
  const W = createAnnouncementsWorld(options);
  ['pro_a', 'pro_b', 'pro_c'].forEach(id => W.addPro(id));
  W.addClient('cli_1');
  return W;
}
const list = (W, token, filters) => W.ok('apiGetProfessionalAnnouncements', token, filters || {});
const summary = (W, token) => W.plain(W.Announcements.summaryForUser(W.w.Users.findById(token, true)));
const readRows = W => W.rows('ANNOUNCEMENT_READS');

test('C01 a saved draft is invisible to every professional and never recorded as read', () => {
  const W = world();
  const draft = W.save(W.baseDraft());
  assert.equal(draft.state, 'draft');
  assert.deepEqual(summary(W, 'pro_a'), { unreadCount: 0, total: 0, featured: null });
  assert.equal(list(W, 'pro_a').total, 0);
  assert.equal(W.fail('apiGetProfessionalAnnouncement', 'pro_a', draft.id).code, 'NOT_FOUND');
  assert.equal(W.fail('apiMarkAnnouncementRead', 'pro_a', draft.id).code, 'NOT_FOUND');
  const admin = W.ok('apiAdminAnnouncements', W.adminId, W.ADMIN_TOKEN, { filter: 'draft' });
  assert.equal(admin.items.length, 1);
  assert.equal(admin.items[0].reads, null);
  assert.equal(readRows(W).length, 0);
  // drafts are editable and keep their id
  const edited = W.save(W.baseDraft({ id: draft.id, title: 'Título revisado' }));
  assert.equal(edited.id, draft.id);
  assert.equal(edited.title, 'Título revisado');
  assert.equal(W.rows('ANNOUNCEMENTS').length, 1);
});

test('C02 global and targeted publication: only eligible accounts see the content, no per-professional rows for global', () => {
  const W = world();
  const global = W.live(W.baseDraft({ title: 'Para todos' }));
  const targeted = W.live(W.baseDraft({ title: 'Só para A', audience_type: 'selected', target_ids: ['pro_a'] }));
  assert.deepEqual(list(W, 'pro_a').items.map(i => i.title).sort(), ['Para todos', 'Só para A']);
  assert.deepEqual(list(W, 'pro_b').items.map(i => i.title), ['Para todos']);
  assert.deepEqual(list(W, 'pro_c').items.map(i => i.title), ['Para todos']);
  const forged = W.fail('apiGetProfessionalAnnouncement', 'pro_b', targeted.id);
  const missing = W.fail('apiGetProfessionalAnnouncement', 'pro_b', 'ann_does_not_exist_0001');
  assert.equal(forged.code, 'NOT_FOUND');
  assert.equal(forged.message, missing.message, 'same generic answer for forged, targeted-to-someone-else and unknown ids');
  assert.equal(W.fail('apiMarkAnnouncementRead', 'pro_b', targeted.id).code, 'NOT_FOUND');
  assert.equal(W.fail('apiGetProfessionalAnnouncement', 'cli_1', global.id).code, 'FORBIDDEN', 'clients are not professionals');
  assert.equal(W.rows('ANNOUNCEMENT_TARGETS').length, 1, 'only the selected recipient is materialized');
  assert.equal(W.rows('ANNOUNCEMENT_TARGETS').filter(r => r.announcement_id === global.id).length, 0);
  assert.equal(readRows(W).length, 0);
});

test('C03 scheduled start and exclusive end follow the project clock', () => {
  const W = world();
  const item = W.live(W.baseDraft({ title: 'Janela', starts_at: '2026-12-15T08:00', ends_at: '2026-12-15T12:00' }));
  assert.equal(item.state, 'scheduled');
  const at = time => { W.clock.now = '2026-12-15T' + time; return list(W, 'pro_a'); };
  W.clock.now = '2026-12-14T10:00:00';
  assert.equal(list(W, 'pro_a').total, 0, 'scheduled: not visible yet');
  assert.equal(at('07:59:59').total, 0);
  assert.equal(at('08:00:00').total, 1, 'visible exactly at the start');
  assert.equal(at('11:59:59').total, 1);
  assert.equal(at('12:00:00').total, 0, 'end is exclusive');
  assert.equal(W.fail('apiGetProfessionalAnnouncement', 'pro_a', item.id).code, 'NOT_FOUND');
  assert.equal(W.ok('apiAdminAnnouncements', W.adminId, W.ADMIN_TOKEN, { filter: 'closed' }).items[0].state, 'expired');
  // invalid windows are refused
  assert.equal(W.fail('apiAdminSaveAnnouncement', W.adminId, W.ADMIN_TOKEN, W.op(), W.baseDraft({ starts_at: '2026-12-15T10:00', ends_at: '2026-12-15T10:00' })).code, 'INVALID_DATE');
  assert.equal(W.fail('apiAdminSaveAnnouncement', W.adminId, W.ADMIN_TOKEN, W.op(), W.baseDraft({ ends_at: '2026-02-30T10:00' })).code, 'INVALID_DATE');
  assert.equal(W.fail('apiAdminSaveAnnouncement', W.adminId, W.ADMIN_TOKEN, W.op(), W.baseDraft({ starts_at: '2026-12-15T25:00' })).code, 'INVALID_DATE');
  assert.equal(W.fail('apiAdminSaveAnnouncement', W.adminId, W.ADMIN_TOKEN, W.op(), W.baseDraft({ ends_at: '2026-12-20T10:00:00Z' })).code, 'INVALID_DATE');
  // no open-ended announcements and nothing already over
  const noEnd = W.save(W.baseDraft({ ends_at: '' }));
  assert.equal(W.fail('apiAdminPublishAnnouncement', W.adminId, W.ADMIN_TOKEN, W.op(), noEnd.id).code, 'INVALID_DATE');
  W.clock.now = '2026-12-14T10:00:00';
  const past = W.save(W.baseDraft({ starts_at: '2026-12-01T08:00', ends_at: '2026-12-02T08:00' }));
  assert.equal(W.fail('apiAdminPublishAnnouncement', W.adminId, W.ADMIN_TOKEN, W.op(), past.id).code, 'INVALID_DATE');
});

test('C04 closing removes it from the panel but keeps the record, the reads and the audit trail', () => {
  const W = world();
  const item = W.live(W.baseDraft());
  W.ok('apiMarkAnnouncementRead', 'pro_a', item.id);
  assert.equal(list(W, 'pro_b').total, 1);
  const closed = W.close(item.id, 'Informação desatualizada');
  assert.equal(closed.state, 'closed');
  assert.equal(list(W, 'pro_b').total, 0);
  assert.equal(summary(W, 'pro_b').featured, null);
  assert.equal(W.fail('apiGetProfessionalAnnouncement', 'pro_a', item.id).code, 'NOT_FOUND');
  assert.equal(W.fail('apiMarkAnnouncementRead', 'pro_b', item.id).code, 'NOT_FOUND');
  assert.equal(W.rows('ANNOUNCEMENTS').length, 1);
  assert.equal(readRows(W).length, 1);
  const audit = W.rows('ADMIN_AUDIT').filter(r => r.action.startsWith('announcement_')).map(r => r.action);
  assert.deepEqual(audit, ['announcement_save', 'announcement_publish', 'announcement_close']);
  const closeAudit = W.rows('ADMIN_AUDIT').find(r => r.action === 'announcement_close');
  assert.equal(closeAudit.actor_id, W.adminId);
  assert.equal(closeAudit.reason, 'Informação desatualizada');
  assert.ok(closeAudit.created_at);
  assert.ok(!/Mensagem completa/.test(JSON.stringify(W.rows('ADMIN_AUDIT'))), 'the body never enters the audit log');
  // closed announcements can neither be republished nor edited, and drafts cannot be "closed"
  assert.equal(W.fail('apiAdminPublishAnnouncement', W.adminId, W.ADMIN_TOKEN, W.op(), item.id).code, 'INVALID_STATE');
  assert.equal(W.fail('apiAdminSaveAnnouncement', W.adminId, W.ADMIN_TOKEN, W.op(), W.baseDraft({ id: item.id })).code, 'INVALID_STATE');
  const draft = W.save(W.baseDraft({ title: 'Outro' }));
  assert.equal(W.fail('apiAdminCloseAnnouncement', W.adminId, W.ADMIN_TOKEN, W.op(), draft.id, '').code, 'INVALID_STATE');
});

test('C05 several active announcements: one featured in the documented order, all reachable, correct counts', () => {
  const W = world();
  W.clock.now = '2026-12-12T09:00:00';
  const older = W.live(W.baseDraft({ title: 'Antigo informativo' }));
  W.clock.now = '2026-12-13T09:00:00';
  const important = W.live(W.baseDraft({ title: 'Manutenção', type: 'important' }));
  W.clock.now = '2026-12-14T09:00:00';
  const newest = W.live(W.baseDraft({ title: 'Promoção', type: 'promotion' }));
  W.clock.now = '2026-12-14T10:00:00';
  const first = summary(W, 'pro_a');
  assert.equal(first.total, 3);
  assert.equal(first.unreadCount, 3);
  assert.equal(first.featured.id, important.id, 'important unread wins over newer ones');
  assert.deepEqual(Object.keys(first.featured).sort(), ['id', 'published_at', 'read', 'summary', 'title', 'type']);
  assert.ok(first.featured.summary.length <= 140);
  assert.deepEqual(list(W, 'pro_a').items.map(i => i.id), [important.id, newest.id, older.id]);
  // reading the featured one promotes the newest unread; nothing is discarded
  const marked = W.ok('apiMarkAnnouncementRead', 'pro_a', important.id);
  assert.deepEqual(marked, { id: important.id, read: true, unreadCount: 2 });
  const second = summary(W, 'pro_a');
  assert.equal(second.featured.id, newest.id);
  assert.deepEqual(list(W, 'pro_a').items.map(i => [i.id, i.read]), [[newest.id, false], [older.id, false], [important.id, true]]);
  const unread = list(W, 'pro_a', { filter: 'unread' });
  assert.equal(unread.total, 2);
  assert.equal(unread.unreadCount, 2);
  // another account is unaffected by pro_a's reads
  assert.equal(summary(W, 'pro_b').unreadCount, 3);
});

test('C05 ties on publication time are broken by id and pages hold 10 items', () => {
  const W = world();
  const ids = [];
  for (let i = 0; i < 12; i++) ids.push(W.live(W.baseDraft({ title: 'Comunicado ' + i })).id);
  const page1 = list(W, 'pro_a'), page2 = list(W, 'pro_a', { page: 2 });
  assert.equal(page1.items.length, 10);
  assert.equal(page2.items.length, 2);
  assert.equal(page1.totalPages, 2);
  assert.equal(page1.total, 12);
  const order = page1.items.concat(page2.items).map(i => i.id);
  assert.deepEqual(order, ids.slice().sort(), 'same published_at: ascending id');
  assert.equal(list(W, 'pro_a', { page: 99 }).page, 2, 'out-of-range pages are clamped');
  assert.equal(list(W, 'pro_a', { filter: 'bogus', page: -3 }).page, 1);
});

test('C06 repeated requests and two sessions record one read per professional', () => {
  const W = world();
  const item = W.live(W.baseDraft());
  for (let i = 0; i < 3; i++) assert.equal(W.ok('apiMarkAnnouncementRead', 'pro_a', item.id).unreadCount, 0);
  assert.equal(readRows(W).length, 1);
  assert.equal(readRows(W)[0].user_id, 'pro_a');
  W.ok('apiMarkAnnouncementRead', 'pro_b', item.id);
  assert.equal(readRows(W).length, 2);
  const admin = W.ok('apiAdminAnnouncements', W.adminId, W.ADMIN_TOKEN, {});
  assert.equal(admin.items[0].reads, 2, 'unique professionals');
  // even duplicate rows written by hand are counted once
  W.w.DB.appendRows('ANNOUNCEMENT_READS', [{ id: 'dup', announcement_id: item.id, user_id: 'pro_a', read_at: '2026-12-14T10:00:00' }]);
  assert.equal(W.ok('apiAdminAnnouncements', W.adminId, W.ADMIN_TOKEN, {}).items[0].reads, 2);
  assert.equal(W.ok('apiMarkAnnouncementRead', 'pro_a', item.id).read, true);
  assert.equal(readRows(W).length, 3, 'no new row for an already-read pair');
  assert.equal(W.apis.apiMarkAnnouncementRead.length, 2, 'the browser can only send token and announcement id');
});

test('C07 loading the summary, the list or the detail never records a read', () => {
  const W = world();
  const item = W.live(W.baseDraft());
  summary(W, 'pro_a');
  list(W, 'pro_a');
  list(W, 'pro_a', { filter: 'unread' });
  const detail = W.ok('apiGetProfessionalAnnouncement', 'pro_a', item.id);
  assert.equal(detail.read, false);
  assert.equal(readRows(W).length, 0);
  assert.equal(summary(W, 'pro_a').unreadCount, 1);
  W.ok('apiMarkAnnouncementRead', 'pro_a', item.id);
  assert.equal(W.ok('apiGetProfessionalAnnouncement', 'pro_a', item.id).read, true);
});

test('C08 switching users with a warm cache leaks neither content nor reads; forged ids fail', () => {
  const W = world();
  const secret = W.live(W.baseDraft({ title: 'Segredo do A', body: 'Conteúdo restrito', audience_type: 'selected', target_ids: ['pro_a'] }));
  const open = W.live(W.baseDraft({ title: 'Aberto', body: 'Resumo inicial. '.repeat(15) + 'FIM-DO-CORPO' }));
  assert.equal(summary(W, 'pro_a').total, 2);              // warms the shared cache with pro_a first
  assert.equal(summary(W, 'pro_b').total, 1);
  assert.equal(summary(W, 'pro_b').featured.id, open.id);
  W.ok('apiMarkAnnouncementRead', 'pro_a', open.id);
  assert.equal(summary(W, 'pro_b').unreadCount, 1, "pro_a's read is not pro_b's read");
  assert.equal(W.fail('apiGetProfessionalAnnouncement', 'pro_b', secret.id).code, 'NOT_FOUND');
  assert.equal(W.fail('apiMarkAnnouncementRead', 'pro_b', secret.id).code, 'NOT_FOUND');
  assert.equal(readRows(W).filter(r => r.user_id === 'pro_b').length, 0);
  const cached = [...W.cacheStore.entries()].filter(([key]) => key.startsWith('ann_')).map(([k, v]) => k + '=' + v).join('\n');
  assert.ok(cached.length > 0, 'the shareable index is cached');
  for (const forbidden of ['Segredo do A', 'Conteúdo restrito', 'pro_a', 'pro_b', secret.id]) assert.ok(!cached.includes(forbidden), 'cache must not contain ' + forbidden);
  assert.ok(!cached.includes('FIM-DO-CORPO'), 'full bodies are never cached (only the 140-character summary)');
  // targeted content stays reachable only through the sheet, with fresh eligibility checks
  assert.equal(W.ok('apiGetProfessionalAnnouncement', 'pro_a', secret.id).body, 'Conteúdo restrito');
  // a tampered/forged shape is rejected as not found
  for (const bad of [null, undefined, {}, ['x'], '', 'x', 'ann_', '../ann_xxxxxxxx', 12345]) {
    assert.equal(W.fail('apiGetProfessionalAnnouncement', 'pro_a', bad).code, 'NOT_FOUND');
  }
});

test('cache is invalidated on publish and close, and drafts do not change the visible feed', () => {
  const W = world();
  assert.equal(summary(W, 'pro_a').total, 0);                  // warms an empty index
  const item = W.live(W.baseDraft());
  assert.equal(summary(W, 'pro_a').total, 1, 'publish bumps the version');
  W.save(W.baseDraft({ title: 'Rascunho novo' }));
  assert.equal(summary(W, 'pro_a').total, 1);
  W.close(item.id, '');
  assert.equal(summary(W, 'pro_a').total, 0, 'close bumps the version');
});

test('C09 clients and professionals are rejected by every administrative announcement endpoint', () => {
  const W = world();
  const item = W.live(W.baseDraft());
  const before = JSON.stringify([W.rows('ANNOUNCEMENTS'), W.rows('ADMIN_AUDIT').length, W.rows('ADMIN_OPERATIONS').length]);
  for (const token of ['pro_a', 'cli_1']) {
    const calls = [
      ['apiAdminAnnouncements', token, W.ADMIN_TOKEN, {}],
      ['apiAdminAnnouncement', token, W.ADMIN_TOKEN, item.id],
      ['apiAdminAnnouncementRecipients', token, W.ADMIN_TOKEN, {}],
      ['apiAdminSaveAnnouncement', token, W.ADMIN_TOKEN, W.op(), W.baseDraft()],
      ['apiAdminPublishAnnouncement', token, W.ADMIN_TOKEN, W.op(), item.id],
      ['apiAdminCloseAnnouncement', token, W.ADMIN_TOKEN, W.op(), item.id, ''],
      ['apiAdminMutate', token, W.ADMIN_TOKEN, W.op(), 'announcement_close', item.id, {}]
    ];
    for (const args of calls) assert.equal(W.fail(...args).code, 'ADMIN_ACCESS_REVOKED', args[0] + ' with ' + token);
  }
  assert.equal(JSON.stringify([W.rows('ANNOUNCEMENTS'), W.rows('ADMIN_AUDIT').length, W.rows('ADMIN_OPERATIONS').length]), before, 'nothing changed');
  // the administrator without a valid administrative session or with a wrong secret is also refused
  assert.equal(W.fail('apiAdminAnnouncements', W.adminId, 'wrong-admin-token', {}).code, 'ADMIN_SESSION_EXPIRED');
  W.openAdminSession({ stepup: false });
  assert.equal(W.fail('apiAdminSaveAnnouncement', W.adminId, W.ADMIN_TOKEN, W.op(), W.baseDraft()).code, 'ADMIN_REAUTH_REQUIRED');
  assert.equal(W.ok('apiAdminAnnouncements', W.adminId, W.ADMIN_TOKEN, {}).total, 1, 'reads do not need step-up');
  // professional endpoints reject administrators' client-less tokens as non professionals
  assert.equal(W.fail('apiGetProfessionalAnnouncements', 'no_such_user', {}).code, 'UNAUTHORIZED');
});

test('C10 hostile text and links are rejected or neutralized', () => {
  const W = world();
  const rejects = (patch, code) => {
    const error = W.fail('apiAdminSaveAnnouncement', W.adminId, W.ADMIN_TOKEN, W.op(), W.baseDraft(patch));
    assert.ok(error.code === (code || 'INVALID_INPUT'), JSON.stringify(patch) + ' -> ' + error.code + ' ' + error.message);
  };
  rejects({ title: '<script>alert(1)</script>' });
  rejects({ body: 'Olá <img src=x onerror=alert(1)>' });
  rejects({ body: '<iframe src="https://evil.test"></iframe>' });
  rejects({ title: 'x'.repeat(101) });
  rejects({ body: 'x'.repeat(4001) });
  rejects({ title: '' });
  rejects({ title: 42 });
  rejects({ type: 'sponsored' });
  rejects({ audience_type: 'everyone' });
  rejects({ cta_label: 'Ver', cta_url: '' });
  rejects({ cta_label: '', cta_url: 'https://example.com/a' });
  rejects({ cta_label: 'x'.repeat(61), cta_url: 'https://example.com' });
  rejects({ cta_label: '<b>Ver</b>', cta_url: 'https://example.com' });
  const badUrls = ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'data:text/html,<script>1</script>', 'http://example.com/a', '//example.com/a',
    'https://user:pass@example.com/a', 'https://user@example.com', 'https://example.com@evil.test/', 'https://localhost/a', 'https://127.0.0.1/a',
    'https://[::1]/a', 'https://example.com:8443/a', 'ftp://example.com/a', 'https://example.com/a b', 'https://example.com/<x>',
    'https://example.com/%zz', 'https://example.com/../admin', 'https://example.com/a?next=https://evil.test', 'https://example.com/a?u=javascript:alert(1)',
    'https://script.google.com/macros/s/AKfycb/exec?page=superadmin', 'https://script.google.com/macros/s/AKfycb/exec/superadmin',
    'https://example.com/superadmin', 'https://example.com/a?page=superadmin', 'https://script.google.com/macros/s/AKfycb/exec?admin=1',
    'https://' + 'a'.repeat(500) + '.com', ' javascript:1', 'https:/example.com', 'https://', 'https://-bad.example.com'];
  for (const url of badUrls) rejects({ cta_label: 'Ver', cta_url: url });
  assert.equal(W.rows('ANNOUNCEMENTS').length, 0, 'nothing was stored');
  // a clean https link is accepted and normalized
  const good = W.save(W.baseDraft({ cta_label: 'Ver novidade', cta_url: 'https://Example.com:443/novidades?ref=painel#topo' }));
  assert.equal(W.rows('ANNOUNCEMENTS')[0].cta_url, 'https://example.com/novidades?ref=painel#topo');
  // the public booking page of the app itself is allowed; its admin routes are not
  W.save(W.baseDraft({ cta_label: 'Agenda', cta_url: 'https://script.google.com/macros/s/AKfycb/exec?p=meu-salao' }));
  // formulas are stored as inert text and read back exactly
  const formula = '=HYPERLINK("https://evil.test","clique")';
  const risky = W.save(W.baseDraft({ title: '+SUM(A1)', body: formula + '\n-1+1' }));
  const stored = W.rows('ANNOUNCEMENTS').find(r => r.id === risky.id);
  assert.match(stored.title, /^'\+SUM/);
  assert.match(stored.body, /^'=HYPERLINK/);
  assert.equal(W.ok('apiAdminAnnouncement', W.adminId, W.ADMIN_TOKEN, risky.id).body, formula + '\n-1+1');
  assert.equal(W.ok('apiAdminAnnouncement', W.adminId, W.ADMIN_TOKEN, risky.id).title, '+SUM(A1)');
  W.publish(risky.id);
  const detail = W.ok('apiGetProfessionalAnnouncement', 'pro_a', risky.id);
  assert.equal(detail.title, '+SUM(A1)');
  assert.equal(detail.body, formula + '\n-1+1');
  // quotes/ampersands/unicode are kept literally (escaping is the renderer's job)
  const text = W.save(W.baseDraft({ title: 'Promoção "relâmpago" & mais', body: "Linha 1 — 'aspas' & café\r\n\r\n\r\n\r\nLinha 2" }));
  assert.equal(W.ok('apiAdminAnnouncement', W.adminId, W.ADMIN_TOKEN, text.id).body, "Linha 1 — 'aspas' & café\n\nLinha 2");
  // a link tampered directly in the sheet is dropped on the professional side
  const tampered = W.live(W.baseDraft({ title: 'Com botão', cta_label: 'Abrir', cta_url: 'https://example.com/ok' }));
  W.w.DB.updateRowByKey('ANNOUNCEMENTS', 'id', tampered.id, { cta_url: 'javascript:alert(1)' });
  const view = W.ok('apiGetProfessionalAnnouncement', 'pro_a', tampered.id);
  assert.equal(view.cta_url, '');
  assert.equal(view.cta_label, '');
  assert.ok(good.id);
});

test('C11 duplicated publish/close are idempotent and audited consistently', () => {
  const W = world();
  const draft = W.save(W.baseDraft());
  const pubOp = W.op('pub');
  const first = W.publish(draft.id, pubOp);
  const publishedAt = first.published_at;
  W.clock.now = '2026-12-14T11:00:00';
  const replay = W.publish(draft.id, pubOp);
  assert.deepEqual(replay, first, 'same operation id: stored result is replayed');
  const again = W.publish(draft.id, W.op('pub'));
  assert.equal(again.unchanged, true, 'a new operation on an already published announcement changes nothing');
  assert.equal(again.published_at, publishedAt);
  assert.equal(W.rows('ADMIN_AUDIT').filter(r => r.operation_id === pubOp).length, 1, 'one audit row per operation id');
  const closeOp = W.op('close');
  const closed = W.close(draft.id, 'fim', closeOp);
  assert.deepEqual(W.close(draft.id, 'fim', closeOp), closed);
  const closedAgain = W.close(draft.id, 'fim', W.op('close'));
  assert.equal(closedAgain.unchanged, true);
  assert.equal(W.rows('ANNOUNCEMENTS')[0].closed_at, '2026-12-14T11:00:00', 'closed_at is kept from the first closing');
  assert.equal(W.rows('ADMIN_AUDIT').filter(r => r.operation_id === closeOp).length, 1);
  // reusing an operation id with different content is refused
  assert.equal(W.fail('apiAdminSaveAnnouncement', W.adminId, W.ADMIN_TOKEN, pubOp, W.baseDraft({ title: 'Outro' })).code, 'REQUEST_USED');
  // double-saving a draft with the same operation id creates one row
  const saveOp = W.op('save');
  W.save(W.baseDraft({ title: 'Único' }), saveOp);
  W.save(W.baseDraft({ title: 'Único' }), saveOp);
  assert.equal(W.rows('ANNOUNCEMENTS').filter(r => r.title === 'Único').length, 1);
  assert.equal(W.ok('apiAdminGetOperation', W.adminId, W.ADMIN_TOKEN, closeOp).announcement.state, 'closed');
});

test('C13 a failed read registration reports the error, writes nothing and can be retried safely', () => {
  const W = world();
  const item = W.live(W.baseDraft());
  W.hooks.failWrite = name => name === 'ANNOUNCEMENT_READS';
  const error = W.fail('apiMarkAnnouncementRead', 'pro_a', item.id);
  assert.equal(error.code, 'INTERNAL_ERROR');
  assert.equal(readRows(W).length, 0);
  assert.equal(summary(W, 'pro_a').unreadCount, 1, 'still unread: no false success');
  W.hooks.failWrite = null;
  assert.deepEqual(W.ok('apiMarkAnnouncementRead', 'pro_a', item.id), { id: item.id, read: true, unreadCount: 0 });
  assert.equal(readRows(W).length, 1);
  assert.equal(summary(W, 'pro_a').unreadCount, 0);
});

test('markRead revalidates inside the lock: closing between detail and read blocks the read', () => {
  const W = world();
  const item = W.live(W.baseDraft());
  W.ok('apiGetProfessionalAnnouncement', 'pro_a', item.id);
  W.close(item.id, '');
  assert.equal(W.fail('apiMarkAnnouncementRead', 'pro_a', item.id).code, 'NOT_FOUND');
  assert.equal(readRows(W).length, 0);
});

test('targets: explicit server limit, professionals only, required for selected, frozen after publishing', () => {
  const W = world();
  const many = Array.from({ length: 201 }, (_, i) => 'pro_x' + i);
  assert.equal(W.fail('apiAdminSaveAnnouncement', W.adminId, W.ADMIN_TOKEN, W.op(), W.baseDraft({ audience_type: 'selected', target_ids: many })).code, 'LIMIT');
  assert.equal(W.fail('apiAdminSaveAnnouncement', W.adminId, W.ADMIN_TOKEN, W.op(), W.baseDraft({ audience_type: 'selected', target_ids: ['cli_1'] })).code, 'INVALID_INPUT');
  assert.equal(W.fail('apiAdminSaveAnnouncement', W.adminId, W.ADMIN_TOKEN, W.op(), W.baseDraft({ audience_type: 'selected', target_ids: ['ghost_user'] })).code, 'INVALID_INPUT');
  assert.equal(W.fail('apiAdminSaveAnnouncement', W.adminId, W.ADMIN_TOKEN, W.op(), W.baseDraft({ audience_type: 'selected', target_ids: ['pro a'] })).code, 'INVALID_INPUT');
  assert.equal(W.fail('apiAdminSaveAnnouncement', W.adminId, W.ADMIN_TOKEN, W.op(), W.baseDraft({ audience_type: 'selected', target_ids: 'pro_a' })).code, 'INVALID_INPUT');
  const none = W.save(W.baseDraft({ audience_type: 'selected', target_ids: [] }));
  assert.equal(W.fail('apiAdminPublishAnnouncement', W.adminId, W.ADMIN_TOKEN, W.op(), none.id).code, 'INVALID_INPUT');
  const draft = W.save(W.baseDraft({ audience_type: 'selected', target_ids: ['pro_b', 'pro_a', 'pro_a'] }));
  assert.equal(draft.target_count, 2);
  assert.deepEqual(W.rows('ANNOUNCEMENT_TARGETS').filter(r => r.announcement_id === draft.id).map(r => r.user_id), ['pro_a', 'pro_b']);
  W.save(W.baseDraft({ id: draft.id, audience_type: 'selected', target_ids: ['pro_c'] }));
  assert.deepEqual(W.rows('ANNOUNCEMENT_TARGETS').filter(r => r.announcement_id === draft.id).map(r => r.user_id), ['pro_c'], 'draft recipients are replaced');
  W.save(W.baseDraft({ id: draft.id, audience_type: 'all' }));
  assert.equal(W.rows('ANNOUNCEMENT_TARGETS').filter(r => r.announcement_id === draft.id).length, 0, 'switching to all clears recipients');
  W.save(W.baseDraft({ id: draft.id, audience_type: 'selected', target_ids: ['pro_a'] }));
  W.publish(draft.id);
  assert.equal(W.fail('apiAdminSaveAnnouncement', W.adminId, W.ADMIN_TOKEN, W.op(), W.baseDraft({ id: draft.id, title: 'Alterado em silêncio' })).code, 'INVALID_STATE');
  assert.equal(W.ok('apiAdminAnnouncement', W.adminId, W.ADMIN_TOKEN, draft.id).targets.map(t => t.user_id).join(), 'pro_a');
  assert.equal(W.ok('apiAdminAnnouncement', W.adminId, W.ADMIN_TOKEN, draft.id).editable, false);
});

test('after publishing, a new version supersedes the old one explicitly and audits both', () => {
  const W = world();
  const v1 = W.live(W.baseDraft({ title: 'Versão 1' }));
  W.ok('apiMarkAnnouncementRead', 'pro_a', v1.id);
  const draft = W.save(W.baseDraft({ title: 'Versão 2', supersedes_id: v1.id }));
  assert.equal(draft.supersedes_id, v1.id);
  assert.equal(list(W, 'pro_a').items.map(i => i.title).join(), 'Versão 1', 'the draft is invisible while the old one stays up');
  const v2 = W.publish(draft.id);
  assert.deepEqual(list(W, 'pro_a').items.map(i => [i.title, i.read]), [['Versão 2', false]], 'unread again: a new id has its own reads');
  assert.equal(W.ok('apiAdminAnnouncement', W.adminId, W.ADMIN_TOKEN, v1.id).state, 'closed');
  assert.equal(W.rows('ANNOUNCEMENTS').find(r => r.id === v1.id).title, 'Versão 1', 'history is preserved unchanged');
  const closes = W.rows('ADMIN_AUDIT').filter(r => r.action === 'announcement_close');
  assert.equal(closes.length, 1);
  assert.match(closes[0].reason, new RegExp(v2.id));
  assert.equal(W.fail('apiAdminSaveAnnouncement', W.adminId, W.ADMIN_TOKEN, W.op(), W.baseDraft({ supersedes_id: 'ann_missing_000001' })).code, 'INVALID_INPUT');
});

test('admin list: filters, counts, pagination and recipient picker (professionals only, paginated, searchable)', () => {
  const W = world();
  W.save(W.baseDraft({ title: 'Rascunho' }));
  W.live(W.baseDraft({ title: 'Ativo' }));
  W.live(W.baseDraft({ title: 'Futuro', starts_at: '2026-12-16T08:00' }));
  const gone = W.live(W.baseDraft({ title: 'Fechado' }));
  W.close(gone.id, '');
  const all = W.ok('apiAdminAnnouncements', W.adminId, W.ADMIN_TOKEN, {});
  assert.deepEqual(all.counts, { all: 4, draft: 1, scheduled: 1, active: 1, closed: 1 });
  for (const [filter, title] of [['draft', 'Rascunho'], ['scheduled', 'Futuro'], ['active', 'Ativo'], ['closed', 'Fechado']]) {
    assert.deepEqual(W.ok('apiAdminAnnouncements', W.adminId, W.ADMIN_TOKEN, { filter }).items.map(i => i.title), [title]);
  }
  assert.equal(W.ok('apiAdminAnnouncements', W.adminId, W.ADMIN_TOKEN, { filter: 'active' }).items[0].reads, 0);
  assert.equal(W.ok('apiAdminAnnouncements', W.adminId, W.ADMIN_TOKEN, { filter: 'scheduled' }).items[0].reads, null);
  for (let i = 0; i < 12; i++) W.addPro('pro_extra_' + i);
  const page1 = W.ok('apiAdminAnnouncementRecipients', W.adminId, W.ADMIN_TOKEN, { page: 1 });
  assert.equal(page1.items.length, 10);
  assert.ok(page1.pages >= 2);
  assert.ok(page1.items.every(item => item.user_id.startsWith('pro_')), 'professionals only');
  assert.ok(!page1.items.some(item => 'email' in item || 'phone' in item), 'picker exposes no contact data');
  assert.equal(W.ok('apiAdminAnnouncementRecipients', W.adminId, W.ADMIN_TOKEN, { query: 'pro_extra_7' }).items.length, 1);
  assert.equal(W.ok('apiAdminAnnouncementRecipients', W.adminId, W.ADMIN_TOKEN, { query: 'cli_1' }).items.length, 0);
});

test('the professional boot summary is derived from the session user, tolerates failures and reads nothing twice', () => {
  const W = world();
  W.live(W.baseDraft({ title: 'Importante', type: 'important' }));
  const user = W.w.Users.findById('pro_a', true);
  assert.equal(W.plain(W.Announcements.summaryForUser(user)).featured.title, 'Importante');
  assert.deepEqual(W.plain(W.Announcements.summaryForUser(null)), { unreadCount: 0, total: 0, featured: null });
  assert.deepEqual(W.plain(W.Announcements.summaryForUser(W.w.Users.findById('cli_1', true))), { unreadCount: 0, total: 0, featured: null });
  W.w.DB.readColumns = () => { throw new Error('sheet down'); };
  assert.deepEqual(W.plain(W.Announcements.summaryForUser(user)), { unreadCount: 0, total: 0, featured: null }, 'announcements never break the boot');
});
