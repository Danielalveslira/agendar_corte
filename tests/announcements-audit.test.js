'use strict';
/**
 * Auditoria do módulo de comunicados: só cobre lacunas que announcements-backend / -schema / -superadmin-client não cobrem.
 * Tudo roda em simulação Node (planilhas em memória); nenhum teste aqui prova o comportamento do Google Sheets real.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createAnnouncementsWorld } = require('./helpers/announcements-world');
const { createBackendWorld } = require('./helpers/backend-world');

const ROOT = path.join(__dirname, '..');
const NEW_SHEETS = ['ANNOUNCEMENTS', 'ANNOUNCEMENT_TARGETS', 'ANNOUNCEMENT_READS'];

function world(options) {
  const W = createAnnouncementsWorld(options);
  ['pro_a', 'pro_b', 'pro_c'].forEach(id => W.addPro(id));
  W.addClient('cli_1');
  return W;
}
const list = (W, token, filters) => W.ok('apiGetProfessionalAnnouncements', token, filters || {});
const summary = (W, token) => W.plain(W.Announcements.summaryForUser(W.w.Users.findById(token, true)));
const readRows = W => W.rows('ANNOUNCEMENT_READS');
const strip = error => { const copy = Object.assign({}, error); delete copy.correlation_id; return copy; };
const setClock = (W, value) => { W.clock.now = value; };
const annVersion = W => W.cacheStore.get('ann_ver_v1');

/* ---------------------------------------------------------------- 1. eligibility on direct access */

test('A01 detail and read are refused with ONE generic answer for every non-eligible state and every forged id', () => {
  const W = world();
  const active = W.live(W.baseDraft({ title: 'Ativo' }));
  const scheduled = W.live(W.baseDraft({ title: 'Futuro', starts_at: '2026-12-16T08:00', ends_at: '2026-12-18T08:00' }));
  const expired = W.live(W.baseDraft({ title: 'Expira', starts_at: '2026-12-14T09:00', ends_at: '2026-12-14T11:00' }));
  const closed = W.live(W.baseDraft({ title: 'Fechado' }));
  W.close(closed.id, 'x');
  const targetedOther = W.live(W.baseDraft({ title: 'Para B', audience_type: 'selected', target_ids: ['pro_b'] }));
  const draft = W.save(W.baseDraft({ title: 'Rascunho' }));
  setClock(W, '2026-12-14T11:00:00'); // exactly the (exclusive) end of "Expira"
  assert.equal(W.ok('apiGetProfessionalAnnouncement', 'pro_a', active.id).title, 'Ativo');
  const reference = strip(W.fail('apiGetProfessionalAnnouncement', 'pro_a', 'ann_never_existed_0001'));
  assert.equal(reference.code, 'NOT_FOUND');
  const forged = [scheduled.id, expired.id, closed.id, targetedOther.id, draft.id, 'ann_never_existed_0001',
    'ann_', 'ANN_AAAAAAAA', "ann_'; DROP--", 'ann_' + 'x'.repeat(200), '__proto__', 'constructor', 'ann_constructor', null, undefined, 7, {}, []];
  for (const id of forged) {
    assert.deepEqual(strip(W.fail('apiGetProfessionalAnnouncement', 'pro_a', id)), reference, 'detail ' + JSON.stringify(id));
    assert.deepEqual(strip(W.fail('apiMarkAnnouncementRead', 'pro_a', id)), reference, 'markRead ' + JSON.stringify(id));
  }
  assert.equal(readRows(W).length, 0, 'no read recorded for any of them');
  // the admin view of the same expired item stays intact (history is not lost)
  assert.equal(W.ok('apiAdminAnnouncement', W.adminId, W.ADMIN_TOKEN, expired.id).state, 'expired');
});

test('A02 account state: blocked, archived, removed and ex-professional accounts lose access; approval "suspended" keeps panel access', () => {
  const W = world();
  const global = W.live(W.baseDraft({ title: 'Geral' }));
  const targeted = W.live(W.baseDraft({ title: 'Dirigido', audience_type: 'selected', target_ids: ['pro_a', 'pro_b', 'pro_c'] }));
  assert.equal(list(W, 'pro_a').total, 2);
  for (const [id, patch] of [['pro_a', { status: 'blocked' }], ['pro_b', { status: 'archived' }]]) W.w.DB.updateRowByKey('USERS', 'user_id', id, patch);
  W.addPro('pro_gone');
  W.w.DB.deleteRowByKey('USERS', 'user_id', 'pro_gone'); // a removed account has no USERS row at all
  for (const token of ['pro_a', 'pro_b', 'pro_gone', 'nobody', '']) {
    for (const call of [['apiGetProfessionalAnnouncements', {}], ['apiGetProfessionalAnnouncement', targeted.id], ['apiMarkAnnouncementRead', global.id]]) {
      assert.equal(W.fail(call[0], token, call[1]).code, 'UNAUTHORIZED', call[0] + ' with ' + token);
    }
  }
  assert.equal(readRows(W).length, 0);
  assert.deepEqual(summary(W, 'pro_c').total, 2, 'other recipients are unaffected');
  // approval status "suspended" is a commercial/publishing state: the professional still signs in and still reads platform notices
  W.w.DB.updateRowByKey('USERS', 'user_id', 'pro_c', { approval_status: 'suspended' });
  assert.equal(W.ok('apiGetProfessionalAnnouncement', 'pro_c', targeted.id).title, 'Dirigido');
  assert.equal(W.ok('apiMarkAnnouncementRead', 'pro_c', targeted.id).read, true);
  // a recipient that was removed after publishing is shown as "Conta removida" to the superadmin, never crashes the view
  W.w.DB.deleteRowByKey('USERS', 'user_id', 'pro_c');
  const detail = W.ok('apiAdminAnnouncement', W.adminId, W.ADMIN_TOKEN, targeted.id);
  assert.ok(detail.targets.some(t => t.user_id === 'pro_c' && t.name === 'Conta removida'));
  assert.equal(W.fail('apiMarkAnnouncementRead', 'pro_c', targeted.id).code, 'UNAUTHORIZED');
  // a recipient whose role changed to client is no longer a professional
  W.w.DB.updateRowByKey('USERS', 'user_id', 'pro_b', { status: 'active', role: 'client' });
  assert.equal(W.fail('apiGetProfessionalAnnouncement', 'pro_b', targeted.id).code, 'FORBIDDEN');
});

test('A03 recipients are frozen after publishing; losing the target row (or the account) removes access immediately, with a warm cache', () => {
  const W = world();
  const item = W.live(W.baseDraft({ title: 'Só A', audience_type: 'selected', target_ids: ['pro_a'] }));
  assert.equal(summary(W, 'pro_a').total, 1);
  assert.equal(W.fail('apiAdminSaveAnnouncement', W.adminId, W.ADMIN_TOKEN, W.op(), W.baseDraft({ id: item.id, audience_type: 'selected', target_ids: ['pro_a', 'pro_b'] })).code, 'INVALID_STATE');
  assert.equal(W.fail('apiAdminSaveAnnouncement', W.adminId, W.ADMIN_TOKEN, W.op(), W.baseDraft({ id: item.id, audience_type: 'all' })).code, 'INVALID_STATE');
  assert.deepEqual(W.rows('ANNOUNCEMENT_TARGETS').map(r => r.user_id), ['pro_a']);
  assert.equal(summary(W, 'pro_b').total, 0);
  // an operator edits the sheet by hand: the change is honoured on the very next request
  W.w.DB.deleteRowsWhere('ANNOUNCEMENT_TARGETS', 'announcement_id', item.id);
  assert.equal(summary(W, 'pro_a').total, 0);
  assert.equal(W.fail('apiGetProfessionalAnnouncement', 'pro_a', item.id).code, 'NOT_FOUND');
  assert.equal(W.fail('apiMarkAnnouncementRead', 'pro_a', item.id).code, 'NOT_FOUND');
  W.w.DB.appendRows('ANNOUNCEMENT_TARGETS', [{ id: item.id + '__pro_b', announcement_id: item.id, user_id: 'pro_b', created_at: '2026-12-14T10:00:00' }]);
  assert.equal(summary(W, 'pro_b').total, 1);
  // publishing is refused when a selected account is not an active professional any more
  const draft = W.save(W.baseDraft({ audience_type: 'selected', target_ids: ['pro_c'] }));
  W.w.DB.updateRowByKey('USERS', 'user_id', 'pro_c', { status: 'blocked' });
  assert.equal(W.fail('apiAdminPublishAnnouncement', W.adminId, W.ADMIN_TOKEN, W.op(), draft.id).code, 'INVALID_INPUT');
  assert.equal(W.rows('ANNOUNCEMENTS').find(r => r.id === draft.id).status, 'draft');
});

test('A04 exactly 200 recipients are accepted, a duplicate-padded 201st is not counted, 201 distinct are refused', () => {
  const W = world();
  const ids = Array.from({ length: 200 }, (_, i) => 'pro_bulk_' + String(i).padStart(3, '0'));
  ids.forEach(id => W.addPro(id));
  const draft = W.save(W.baseDraft({ audience_type: 'selected', target_ids: ids.concat(ids.slice(0, 5)) }));
  assert.equal(draft.target_count, 200);
  const published = W.publish(draft.id);
  assert.equal(published.state, 'active');
  assert.equal(W.rows('ANNOUNCEMENT_TARGETS').length, 200);
  assert.equal(W.ok('apiGetProfessionalAnnouncements', 'pro_bulk_199', {}).total, 1);
  assert.equal(W.ok('apiGetProfessionalAnnouncements', 'pro_a', {}).total, 0);
  assert.equal(W.fail('apiAdminSaveAnnouncement', W.adminId, W.ADMIN_TOKEN, W.op(), W.baseDraft({ audience_type: 'selected', target_ids: ids.concat(['pro_a']) })).code, 'LIMIT');
  assert.equal(W.ok('apiAdminAnnouncementRecipients', W.adminId, W.ADMIN_TOKEN, {}).max_targets, 200);
  // hostile identifiers in the recipient list
  for (const bad of [['__proto__'], ['constructor'], ['<b>x</b>'], ['pro_a;pro_b'], [{}], [null], ['ab']]) {
    const code = W.fail('apiAdminSaveAnnouncement', W.adminId, W.ADMIN_TOKEN, W.op(), W.baseDraft({ audience_type: 'selected', target_ids: bad })).code;
    assert.equal(code, 'INVALID_INPUT', JSON.stringify(bad));
  }
});

test('A05 eligibility uses the project clock in local ISO strings, independent of the host/UTC time', () => {
  const W = world();
  const { ctx } = W;
  const item = W.live(W.baseDraft({ title: 'Janela noturna', starts_at: '2026-12-14T23:00', ends_at: '2026-12-14T23:45' }));
  // use the REAL Utils.nowIso with a time-zone aware formatter and a pinned instant: 2026-12-15T02:30:00Z
  vm.runInContext(read('Utils.gs').replace('const Utils =', 'const UtilsReal ='), ctx, { filename: 'Utils.gs(real)' });
  const instant = Date.parse('2026-12-15T02:30:00Z');
  ctx.Date = class extends Date { constructor(...args) { if (args.length) super(...args); else super(instant); } static now() { return instant; } };
  ctx.Utilities.formatDate = (date, timeZone) => {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(new Date(date.getTime())).map(p => [p.type, p.value]));
    return parts.year + '-' + parts.month + '-' + parts.day + 'T' + parts.hour + ':' + parts.minute + ':' + parts.second;
  };
  W.w.Utils.nowIso = vm.runInContext('UtilsReal.nowIso', ctx);
  W.cacheStore.clear();
  assert.equal(W.w.Utils.nowIso(), '2026-12-14T23:30:00', 'America/Sao_Paulo wall clock, not the UTC date');
  assert.equal(list(W, 'pro_a').total, 1, 'still active in the project time zone (a UTC comparison would call it expired)');
  assert.equal(W.ok('apiMarkAnnouncementRead', 'pro_a', item.id).read, true);
  // the project time zone setting moves the window: 11:30 of the 15th in Tokyo is long after the end
  W.w.DB.updateRowByKey('SETTINGS', 'key', 'timezone', { value: 'Asia/Tokyo' });
  W.cacheStore.clear();
  assert.equal(W.w.Utils.nowIso(), '2026-12-15T11:30:00');
  assert.equal(list(W, 'pro_a').total, 0);
  assert.equal(W.fail('apiGetProfessionalAnnouncement', 'pro_a', item.id).code, 'NOT_FOUND');
});

test('A06 timestamps converted by Sheets into Date cells are normalized back to local ISO strings before comparing', () => {
  const W = world();
  const item = W.live(W.baseDraft({ starts_at: '2026-12-14T09:00', ends_at: '2026-12-14T12:00' }));
  const sheet = W.sheets.ANNOUNCEMENTS, header = sheet._data[0];
  const row = sheet._data.find(r => r[0] === item.id);
  row[header.indexOf('ends_at')] = new Date('2026-12-14T13:00:00Z'); // 10:00 local (UTC-3): already over at "now" = 10:00:00
  setClock(W, '2026-12-14T09:59:59');
  assert.equal(list(W, 'pro_a').total, 1);
  setClock(W, '2026-12-14T10:00:00');
  assert.equal(list(W, 'pro_a').total, 0, 'end is exclusive: a Date cell is compared as its local wall-clock string');
});

/* ---------------------------------------------------------------- 1/3. concurrency */

test('A07 a read racing with a close is decided inside the lock; a busy lock fails safely without writes', () => {
  const W = world();
  const item = W.live(W.baseDraft());
  const real = W.ctx.LockService;
  let acquired = 0, released = 0, busy = false, beforeGrant = null;
  const wrapper = { getScriptLock: () => ({
    tryLock: () => {
      if (busy) return false;
      if (beforeGrant) { const fn = beforeGrant; beforeGrant = null; W.ctx.LockService = real; try { fn(); } finally { W.ctx.LockService = wrapper; } }
      acquired++; return true;
    },
    releaseLock: () => { released++; } }) };
  W.ctx.LockService = wrapper;
  // the superadmin closes the announcement after the professional passed the first checks but before the lock is granted
  beforeGrant = () => W.close(item.id, 'race');
  assert.equal(W.fail('apiMarkAnnouncementRead', 'pro_a', item.id).code, 'NOT_FOUND');
  assert.equal(readRows(W).length, 0);
  assert.equal(acquired, released, 'the lock is always released');
  // busy lock: explicit BUSY, nothing written
  W.ctx.LockService = real;
  const other = W.live(W.baseDraft({ title: 'Outro' }));
  W.ctx.LockService = wrapper;
  busy = true;
  assert.equal(W.fail('apiMarkAnnouncementRead', 'pro_a', other.id).code, 'BUSY');
  assert.equal(readRows(W).length, 0);
  assert.equal(acquired, released);
  busy = false;
  assert.equal(W.ok('apiMarkAnnouncementRead', 'pro_a', other.id).read, true, 'retry succeeds once the lock is free');
  W.ctx.LockService = real;
});

test('A08 a busy script lock rejects publish and close with BUSY and leaves no journal row, no state change', () => {
  const W = world();
  const draft = W.save(W.baseDraft());
  const live = W.live(W.baseDraft({ title: 'Ativo' }));
  const before = JSON.stringify([W.rows('ANNOUNCEMENTS'), W.rows('ADMIN_OPERATIONS').length, W.rows('ADMIN_AUDIT').length]);
  const real = W.ctx.LockService;
  W.ctx.LockService = { getScriptLock: () => ({ tryLock: () => false, releaseLock() { throw new Error('must not release a lock that was never taken'); } }) };
  assert.equal(W.fail('apiAdminPublishAnnouncement', W.adminId, W.ADMIN_TOKEN, W.op(), draft.id).code, 'BUSY');
  assert.equal(W.fail('apiAdminCloseAnnouncement', W.adminId, W.ADMIN_TOKEN, W.op(), live.id, '').code, 'BUSY');
  assert.equal(JSON.stringify([W.rows('ANNOUNCEMENTS'), W.rows('ADMIN_OPERATIONS').length, W.rows('ADMIN_AUDIT').length]), before);
  W.ctx.LockService = real;
  assert.equal(W.publish(draft.id).state, 'active', 'retry works once the lock is free');
});

/* ---------------------------------------------------------------- 2. featured highlight */

test('A09 featured selection: important+unread, then unread, then read; stable tie-break; disappears on expiry/close; never throws', () => {
  const W = world();
  setClock(W, '2026-12-14T08:00:00'); const info = W.live(W.baseDraft({ title: 'Informativo', type: 'informative' }));
  setClock(W, '2026-12-14T08:30:00'); const important = W.live(W.baseDraft({ title: 'Importante', type: 'important' }));
  setClock(W, '2026-12-14T09:00:00'); const promo = W.live(W.baseDraft({ title: 'Promoção', type: 'promotion', ends_at: '2026-12-14T12:00' }));
  setClock(W, '2026-12-14T10:00:00');
  const featured = () => summary(W, 'pro_a').featured;
  assert.equal(featured().id, important.id, 'unread important first');
  W.ok('apiMarkAnnouncementRead', 'pro_a', important.id);
  assert.equal(featured().id, promo.id, 'then unread, newest publication first');
  W.ok('apiMarkAnnouncementRead', 'pro_a', promo.id);
  assert.equal(featured().id, info.id, 'unread informative beats a READ important');
  W.ok('apiMarkAnnouncementRead', 'pro_a', info.id);
  assert.equal(featured().id, promo.id, 'everything read: newest published, regardless of type');
  assert.equal(summary(W, 'pro_a').unreadCount, 0);
  assert.equal(summary(W, 'pro_a').total, 3);
  assert.equal(Object.keys(summary(W, 'pro_a')).length, 3, 'one highlight only: no list of highlights');
  setClock(W, '2026-12-14T12:00:00'); // promo expires (exclusive end)
  assert.equal(featured().id, important.id);
  W.close(important.id, ''); W.close(info.id, '');
  assert.equal(featured(), null);
  assert.deepEqual(summary(W, 'pro_a'), { unreadCount: 0, total: 0, featured: null });
});

test('A10 tie on type and publication time is resolved by id and is identical between sessions and calls', () => {
  const W = world();
  const a = W.live(W.baseDraft({ title: 'A', type: 'important' })), b = W.live(W.baseDraft({ title: 'B', type: 'important' }));
  const first = summary(W, 'pro_a').featured.id;
  assert.equal(first, [a.id, b.id].sort()[0]);
  for (let i = 0; i < 3; i++) assert.equal(summary(W, 'pro_a').featured.id, first);
  assert.equal(summary(W, 'pro_b').featured.id, first);
});

test('A11 corrupted rows and sheet failures degrade the summary to empty and never throw; list/detail/summary never write', () => {
  const W = world();
  const good = W.live(W.baseDraft({ title: 'Bom' }));
  // garbage typed straight into the sheet
  W.w.DB.appendRows('ANNOUNCEMENTS', [{ id: 'ann_garbage_00000001', title: null, summary: undefined, type: '???', audience_type: 'weird', status: 'published',
    starts_at: 'not a date', ends_at: '', published_at: undefined, body: '' }]);
  assert.doesNotThrow(() => summary(W, 'pro_a'));
  assert.equal(summary(W, 'pro_a').featured.id, good.id);
  assert.equal(W.fail('apiGetProfessionalAnnouncement', 'pro_a', 'ann_garbage_00000001').code, 'NOT_FOUND', 'unknown audience is never eligible');
  const writes = W.w.DB.writeCount();
  summary(W, 'pro_a'); list(W, 'pro_a'); list(W, 'pro_a', { filter: 'unread' }); W.ok('apiGetProfessionalAnnouncement', 'pro_a', good.id);
  assert.equal(W.w.DB.writeCount(), writes, 'no sheet write while loading summary, list, filter or detail');
  assert.equal(readRows(W).length, 0);
  W.w.DB.readColumns = () => { throw Object.assign(new Error('boom'), { code: 'X' }); };
  assert.deepEqual(summary(W, 'pro_a'), { unreadCount: 0, total: 0, featured: null });
  W.w.AppCache.get = () => { throw new Error('cache down'); };
  assert.deepEqual(summary(W, 'pro_a'), { unreadCount: 0, total: 0, featured: null });
});

test('A12 the boot builds the announcement block through summaryForUser inside an isolated section (a failure cannot break the boot)', () => {
  const code = read('Code.gs');
  assert.match(code, /bootSection_\(sectionErrors, 'announcements'[\s\S]{0,260}Announcements\.summaryForUser\(user\)/);
  assert.match(code, /announcements: announcements/);
  assert.match(code, /function apiMarkAnnouncementRead\(token,id\)\{return executeApi_\(\(\)=>Announcements\.markRead\(token,id\),false/);
  const source = read('Announcements.gs');
  const summaryBody = source.slice(source.indexOf('function summaryForUser'), source.indexOf('function listForUser'));
  assert.doesNotMatch(summaryBody, /appendRows|updateRow|markRead/, 'the highlight loader has no write path');
});

/* ---------------------------------------------------------------- 3. reads and metrics */

test('A13 read rows have the documented id and unique pairs; metrics survive close, new versions and hand-made duplicates', () => {
  const W = world();
  const item = W.live(W.baseDraft());
  W.ok('apiMarkAnnouncementRead', 'pro_a', item.id);
  W.ok('apiMarkAnnouncementRead', 'pro_b', item.id);
  const rows = readRows(W);
  assert.deepEqual(rows.map(r => r.id).sort(), [item.id + '__pro_a', item.id + '__pro_b']);
  assert.ok(rows.every(r => r.announcement_id === item.id && /^2026-12-14T10:00:00$/.test(r.read_at)));
  const reads = () => W.ok('apiAdminAnnouncement', W.adminId, W.ADMIN_TOKEN, item.id).reads;
  assert.equal(reads(), 2);
  W.close(item.id, 'fim');
  assert.equal(reads(), 2, 'closing does not change the reader count');
  assert.equal(W.ok('apiAdminAnnouncements', W.adminId, W.ADMIN_TOKEN, { filter: 'closed' }).items[0].reads, 2);
  assert.equal(readRows(W).length, 2);
  // reopening / reading again after the close is impossible and cannot duplicate
  assert.equal(W.fail('apiMarkAnnouncementRead', 'pro_a', item.id).code, 'NOT_FOUND');
  // a successor has its own counter; the old one is untouched
  const next = W.save(W.baseDraft({ title: 'v2', supersedes_id: item.id }));
  W.publish(next.id);
  W.ok('apiMarkAnnouncementRead', 'pro_a', next.id);
  assert.equal(reads(), 2);
  assert.equal(W.ok('apiAdminAnnouncement', W.adminId, W.ADMIN_TOKEN, next.id).reads, 1);
  // exact duplicates written by hand (any row id) are counted once
  W.w.DB.appendRows('ANNOUNCEMENT_READS', [{ id: 'x1', announcement_id: item.id, user_id: 'pro_a', read_at: 'z' }, { id: 'x2', announcement_id: item.id, user_id: 'pro_b', read_at: 'z' }]);
  assert.equal(reads(), 2);
});

test('A14 a user can only register their own read: the endpoint takes no user argument and the stored user comes from the session', () => {
  const W = world();
  const item = W.live(W.baseDraft());
  assert.equal(W.apis.apiMarkAnnouncementRead.length, 2);
  W.call('apiMarkAnnouncementRead', 'pro_a', item.id, 'pro_b', 'extra');
  assert.deepEqual(readRows(W).map(r => r.user_id), ['pro_a']);
  assert.equal(W.ok('apiGetProfessionalAnnouncement', 'pro_b', item.id).read, false, 'pro_b is not affected');
  assert.equal(W.fail('apiMarkAnnouncementRead', 'cli_1', item.id).code, 'FORBIDDEN');
  assert.equal(W.fail('apiMarkAnnouncementRead', W.adminId, item.id).code, 'FORBIDDEN', 'the superadmin account is a client-role account, not a professional');
});

test('A15 repeated read and detail requests are rate limited without recording anything', () => {
  const W = world();
  const item = W.live(W.baseDraft());
  let limited = 0;
  for (let i = 0; i < 130; i++) if (W.call('apiMarkAnnouncementRead', 'pro_a', item.id).error?.code === 'RATE_LIMIT') limited++;
  assert.ok(limited >= 9, 'more than 120 reads in the window are refused');
  assert.equal(readRows(W).length, 1);
  assert.equal(W.call('apiMarkAnnouncementRead', 'pro_b', item.id).ok, true, 'the limit is per account');
  let probes = 0;
  for (let i = 0; i < 130; i++) if (W.call('apiGetProfessionalAnnouncement', 'pro_c', 'ann_probe_' + String(i).padStart(6, '0')).error?.code === 'RATE_LIMIT') probes++;
  assert.ok(probes >= 9, 'id probing is throttled');
  assert.equal(W.call('apiGetProfessionalAnnouncement', 'pro_a', item.id).ok, true, 'the detail budget is separate from the read budget and per account');
});

/* ---------------------------------------------------------------- 4. superadmin */

test('A16 full superadmin flow: draft, edit, scheduled publication, close of a scheduled item, metrics, priority and type', () => {
  const W = world();
  const draft = W.save(W.baseDraft({ title: 'Plano', type: 'maintenance', starts_at: '2026-12-15T08:00', ends_at: '2026-12-15T20:00' }));
  assert.equal(draft.state, 'draft');
  const edited = W.save(W.baseDraft({ id: draft.id, title: 'Plano revisado', type: 'important', starts_at: '2026-12-15T08:00', ends_at: '2026-12-15T20:00' }));
  assert.equal(edited.type, 'important');
  const scheduled = W.publish(draft.id);
  assert.equal(scheduled.state, 'scheduled');
  assert.equal(scheduled.reads, null);
  assert.equal(summary(W, 'pro_a').total, 0, 'not visible before starts_at');
  assert.equal(W.ok('apiAdminAnnouncement', W.adminId, W.ADMIN_TOKEN, draft.id).can_close, true);
  const closed = W.close(draft.id, 'cancelado antes de começar');
  assert.equal(closed.state, 'closed');
  setClock(W, '2026-12-15T09:00:00');
  assert.equal(summary(W, 'pro_a').total, 0, 'a closed scheduled item never goes live');
  for (const type of ['informative', 'promotion', 'maintenance', 'important']) assert.equal(W.save(W.baseDraft({ type })).type, type);
  assert.equal(W.ok('apiAdminAnnouncements', W.adminId, W.ADMIN_TOKEN, { query: 'REVISADO' }).items.length, 1, 'search is case-insensitive');
  assert.equal(W.ok('apiAdminAnnouncements', W.adminId, W.ADMIN_TOKEN, { query: 'x'.repeat(500) }).items.length, 0);
});

test('A17 a non-admin, a client and a visitor get no information and cause no write, even with malformed input', () => {
  const W = world();
  const item = W.live(W.baseDraft());
  const snapshot = () => JSON.stringify([W.rows('ANNOUNCEMENTS'), W.rows('ANNOUNCEMENT_TARGETS'), W.rows('ADMIN_AUDIT').length, W.rows('ADMIN_OPERATIONS').length, readRows(W)]);
  const before = snapshot();
  const hostile = [
    ['apiAdminSaveAnnouncement', 'pro_a', W.ADMIN_TOKEN, 'x', null],
    ['apiAdminSaveAnnouncement', 'cli_1', W.ADMIN_TOKEN, 'short', { id: '<b>', title: 5 }],
    ['apiAdminPublishAnnouncement', 'pro_a', W.ADMIN_TOKEN, 'bad op id!', 'ann_forged'],
    ['apiAdminCloseAnnouncement', 'pro_a', W.ADMIN_TOKEN, '', item.id, ''],
    ['apiAdminAnnouncement', 'pro_a', W.ADMIN_TOKEN, 'nonsense'],
    ['apiAdminAnnouncements', 'pro_a', W.ADMIN_TOKEN, { filter: '<x>' }]
  ];
  for (const args of hostile) assert.equal(W.fail(...args).code, 'ADMIN_ACCESS_REVOKED', args[0] + ' as ' + args[1]);
  for (const token of [null, undefined, '', 'forged-token']) {
    for (const name of ['apiAdminAnnouncements', 'apiAdminAnnouncement', 'apiAdminAnnouncementRecipients', 'apiAdminSaveAnnouncement', 'apiAdminPublishAnnouncement', 'apiAdminCloseAnnouncement']) {
      const res = W.call(name, token, W.ADMIN_TOKEN, W.op(), item.id, '');
      assert.equal(res.ok, false, name + ' with visitor token ' + token);
      assert.ok(['UNAUTHORIZED', 'ADMIN_ACCESS_REVOKED'].includes(res.error.code), name + ' -> ' + res.error.code);
    }
  }
  for (const name of ['apiGetProfessionalAnnouncements', 'apiGetProfessionalAnnouncement', 'apiMarkAnnouncementRead']) assert.equal(W.call(name, null, item.id).ok, false);
  assert.equal(snapshot(), before);
});

test('A18 the administrative mutations keep operation journal, step-up and audit without leaking the message body', () => {
  const W = world();
  W.openAdminSession({ stepup: false });
  for (const [name, args] of [['apiAdminSaveAnnouncement', [W.op(), W.baseDraft()]], ['apiAdminPublishAnnouncement', [W.op(), 'ann_whatever_0001']], ['apiAdminCloseAnnouncement', [W.op(), 'ann_whatever_0001', '']]])
    assert.equal(W.fail(name, W.adminId, W.ADMIN_TOKEN, ...args).code, 'ADMIN_REAUTH_REQUIRED', name);
  assert.equal(W.rows('ANNOUNCEMENTS').length + W.rows('ADMIN_OPERATIONS').length + W.rows('ADMIN_AUDIT').length, 0);
  W.openAdminSession();
  const item = W.live(W.baseDraft({ body: 'SEGREDO-DO-CORPO ' + 'x'.repeat(50) }));
  const ops = W.rows('ADMIN_OPERATIONS');
  assert.equal(ops.length, 2);
  assert.ok(ops.every(o => o.status === 'committed' && o.stage === 'done'));
  assert.ok(!JSON.stringify(W.rows('ADMIN_AUDIT')).includes('SEGREDO-DO-CORPO'));
  assert.ok(W.rows('ADMIN_AUDIT').every(a => a.actor_id === W.adminId));
  assert.equal(item.state, 'active');
});

/* ---------------------------------------------------------------- 5. content safety */

test('A19 formula guard round trip: nothing is stored as a formula and every text comes back byte-exact', () => {
  const W = world();
  W.w.Security.limit = () => {}; // 24 texts x 3 operations would exceed the 30/min administrative mutation budget (tested elsewhere)
  const texts = ["'hello", "- item de lista", '-- dois', "'=1+1", "''-x", "'  =x", '=cmd|calc', '+55 84 99999-0000', '@SUM(A1)', '"=x"', "-10% de desconto",
    '= soma', ' =x', '\t-x', '+', '-', '@', "'", "''", "'-", 'Olá = mundo', '5 - 3 = 2', "'Texto legítimo com apóstrofo"];
  const flat = value => value.replace(/\s+/g, ' ').trim();
  for (const text of texts) {
    const bodyText = text + '\n- segunda linha\n=terceira';
    const saved = W.save(W.baseDraft({ title: text, body: bodyText, cta_label: text, cta_url: 'https://example.com/x' }));
    const row = W.rows('ANNOUNCEMENTS').find(r => r.id === saved.id);
    for (const column of ['title', 'summary', 'body', 'cta_label']) {
      assert.ok(!/^\s*[=+@-]/.test(row[column]), column + ' of ' + JSON.stringify(text) + ' is stored as inert text: ' + JSON.stringify(row[column]));
    }
    const admin = W.ok('apiAdminAnnouncement', W.adminId, W.ADMIN_TOKEN, saved.id);
    assert.equal(admin.title, flat(text), 'admin title ' + JSON.stringify(text));
    assert.equal(admin.body, bodyText.trim().replace(/\t/g, ' '), 'admin body ' + JSON.stringify(text));
    assert.equal(admin.cta_label, flat(text), 'cta label');
    W.publish(saved.id);
    const detail = W.ok('apiGetProfessionalAnnouncement', 'pro_a', saved.id);
    assert.equal(detail.title, flat(text), 'professional title ' + JSON.stringify(text));
    assert.equal(detail.body, admin.body);
    const item = list(W, 'pro_a').items.find(i => i.id === saved.id);
    assert.ok(item, 'listed');
    assert.equal(item.title, flat(text), 'feed title');
    assert.equal(item.summary, flat(bodyText), 'feed summary');
    assert.equal(summary(W, 'pro_a').featured.summary, flat(bodyText), 'featured summary');
    W.close(saved.id, '');
  }
});

test('A20 text that Sheets (or an operator) left without the guard apostrophe is returned untouched, never trimmed by one character', () => {
  const W = world();
  const item = W.live(W.baseDraft({ title: 'Título', body: 'Corpo' }));
  const sheet = W.sheets.ANNOUNCEMENTS, header = sheet._data[0], row = sheet._data.find(r => r[0] === item.id);
  row[header.indexOf('title')] = '-10% hoje'; row[header.indexOf('body')] = '=literal'; row[header.indexOf('summary')] = '+resumo'; // bypasses DB's own guard
  W.cacheStore.clear();
  assert.equal(W.ok('apiGetProfessionalAnnouncement', 'pro_a', item.id).title, '-10% hoje');
  assert.equal(W.ok('apiGetProfessionalAnnouncement', 'pro_a', item.id).body, '=literal');
  assert.equal(list(W, 'pro_a').items[0].summary, '+resumo');
});

test('A21 limits are exact at the boundary, bidi controls are stripped and markup lookalikes are plain text', () => {
  const W = world();
  const okSave = patch => W.save(W.baseDraft(patch));
  assert.equal(okSave({ title: 'T'.repeat(100) }).title.length, 100);
  const edge = okSave({ body: 'y'.repeat(4000) });
  assert.equal(W.ok('apiAdminAnnouncement', W.adminId, W.ADMIN_TOKEN, edge.id).body.length, 4000);
  assert.equal(W.rows('ANNOUNCEMENTS').find(r => r.id === edge.id).summary.length, 140, 'the stored summary is capped at 140');
  assert.equal(W.fail('apiAdminSaveAnnouncement', W.adminId, W.ADMIN_TOKEN, W.op(), W.baseDraft({ body: 'y'.repeat(4001) })).code, 'INVALID_INPUT');
  assert.equal(okSave({ cta_label: 'L'.repeat(60), cta_url: 'https://example.com/' + 'a'.repeat(480) }).id.startsWith('ann_'), true);
  assert.equal(W.fail('apiAdminSaveAnnouncement', W.adminId, W.ADMIN_TOKEN, W.op(), W.baseDraft({ cta_label: 'L', cta_url: 'https://example.com/' + 'a'.repeat(481) })).code, 'INVALID_INPUT');
  const spoof = okSave({ title: 'Pagamento ‮seguro‬', body: 'Texto ⁦oculto⁩ normal' });
  const stored = W.ok('apiAdminAnnouncement', W.adminId, W.ADMIN_TOKEN, spoof.id);
  assert.equal(stored.title, 'Pagamento seguro');
  assert.equal(stored.body, 'Texto oculto normal');
  // comparisons and entities are text, not markup
  const plain = okSave({ title: '5 > 3 && 2 <3', body: '5<10, 3 <3 &lt;script&gt; ＜script＞' });
  assert.equal(W.ok('apiAdminAnnouncement', W.adminId, W.ADMIN_TOKEN, plain.id).title, '5 > 3 && 2 <3');
  for (const markup of ['<a href=x>', '< script>', '</div>', '<!-- x -->', '<?php', '<SVG/onload=1>']) {
    assert.equal(W.fail('apiAdminSaveAnnouncement', W.adminId, W.ADMIN_TOKEN, W.op(), W.baseDraft({ body: 'oi ' + markup })).code, 'INVALID_INPUT', markup);
  }
});

test('A22 payload shape attacks: arrays, prototype keys, non-object payloads and oversized ids never create or corrupt rows', () => {
  const W = world();
  const base = W.rows('ANNOUNCEMENTS').length;
  for (const payload of [null, 'x', 5, [], [W.baseDraft()], { ...W.baseDraft(), title: ['a'] }, { ...W.baseDraft(), body: { toString: () => 'x' } },
    { ...W.baseDraft(), id: 'ann_' + 'x'.repeat(100) }, { ...W.baseDraft(), id: '../x' }, { ...W.baseDraft(), supersedes_id: 'ann_x' }]) {
    const res = W.call('apiAdminSaveAnnouncement', W.adminId, W.ADMIN_TOKEN, W.op(), payload);
    assert.equal(res.ok, false, JSON.stringify(payload));
  }
  const proto = JSON.parse('{"__proto__":{"status":"published"},"title":"Proto","body":"ok","type":"informative","audience_type":"all","starts_at":"2026-12-14T09:00","ends_at":"2026-12-20T09:00"}');
  const saved = W.save(proto);
  assert.equal(saved.state, 'draft');
  assert.equal(W.rows('ANNOUNCEMENTS').length, base + 1);
  assert.equal(W.fail('apiAdminSaveAnnouncement', W.adminId, W.ADMIN_TOKEN, 'short', W.baseDraft()).code, 'INVALID_INPUT');
});

/* ---------------------------------------------------------------- 6. cache and client notification */

test('A23 the announcement cache version bumps on save, publish and close, also when the operation fails half way', () => {
  const W = world();
  const seen = new Set();
  const bumped = action => { const before = annVersion(W); action(); const after = annVersion(W); assert.notEqual(after, before); assert.ok(!seen.has(after)); seen.add(after); };
  summary(W, 'pro_a'); // warm
  let draft;
  bumped(() => { draft = W.save(W.baseDraft({ audience_type: 'selected', target_ids: ['pro_a'] })); });
  bumped(() => W.save(W.baseDraft({ id: draft.id, audience_type: 'selected', target_ids: ['pro_b'] })));
  bumped(() => W.publish(draft.id));
  assert.equal(summary(W, 'pro_b').total, 1);
  bumped(() => W.close(draft.id, ''));
  assert.equal(summary(W, 'pro_b').total, 0);
  const other = W.save(W.baseDraft({ title: 'Falha' }));
  summary(W, 'pro_a');
  W.hooks.failWrite = name => name === 'ANNOUNCEMENTS';
  const before = annVersion(W);
  assert.equal(W.fail('apiAdminPublishAnnouncement', W.adminId, W.ADMIN_TOKEN, W.op(), other.id).code, 'INTERNAL_ERROR');
  assert.notEqual(annVersion(W), before, 'a failed publication still invalidates (no stale shared index)');
  W.hooks.failWrite = null;
});

test('A24 the announcement index is bumped AFTER the commit is durable, so a reader cannot re-cache pre-commit data', () => {
  const W = world();
  const draft = W.save(W.baseDraft());
  const events = [];
  const realPut = W.w.AppCache.put, realFlush = W.ctx.SpreadsheetApp.flush;
  W.w.AppCache.put = (key, ...rest) => { if (key === 'ann_ver_v1') events.push('bump'); return realPut(key, ...rest); };
  W.ctx.SpreadsheetApp.flush = () => { events.push('flush'); return realFlush(); };
  W.publish(draft.id);
  const last = events.lastIndexOf('bump');
  assert.ok(last > events.indexOf('bump'), 'bumped in apply_ and once more after the commit');
  assert.ok(events.slice(events.indexOf('bump'), last).includes('flush'), 'a flush separates the first and the final bump');
});

test('A25 the "announcements" domain exists and moves on publish and close, so syncPlatform refreshes open professional panels', () => {
  const W = world();
  const domains = () => W.w.AppCache.domainVersions();
  assert.ok('announcements' in domains());
  const base = domains();
  const item = W.live(W.baseDraft());
  const afterPublish = domains();
  assert.notEqual(afterPublish.announcements, base.announcements);
  assert.equal(afterPublish.accounts, base.accounts, 'unrelated domains keep their revision (no needless catalog refresh)');
  assert.equal(afterPublish.catalog, base.catalog);
  W.close(item.id, '');
  assert.notEqual(domains().announcements, afterPublish.announcements);
  const revisions = W.ctx.apiGetPlatformRevisions();
  assert.ok(revisions.ok && 'announcements' in revisions.data.domains);
  assert.match(read('Scripts.html'), /changed\.includes\('announcements'\)/, 'the client reacts to this exact domain name');
  assert.match(read('Scripts.html'), /Object\.keys\(next\)\.filter\(key=>next\[key\]!==domainRevisions\[key\]\)/);
});

test('A26 the shared cache holds only light metadata of "all" announcements: no body, no CTA, no recipients, no reads, no ids of users', () => {
  const W = world();
  W.live(W.baseDraft({ title: 'Aberto', body: 'w'.repeat(200) + 'CORPO-SECRETO-LONGO', cta_label: 'Abrir', cta_url: 'https://example.com/privado' }));
  const targeted = W.live(W.baseDraft({ title: 'Reservado', body: 'SÓ-PARA-A', audience_type: 'selected', target_ids: ['pro_a'] }));
  summary(W, 'pro_a'); list(W, 'pro_a'); W.ok('apiGetProfessionalAnnouncement', 'pro_a', targeted.id); W.ok('apiMarkAnnouncementRead', 'pro_a', targeted.id);
  const entries = [...W.cacheStore.entries()].filter(([k]) => /^ann_/.test(k));
  assert.ok(entries.length >= 2);
  const dump = entries.map(([k, v]) => k + '=' + v).join('\n');
  for (const forbidden of ['CORPO-SECRETO', 'SÓ-PARA-A', 'Reservado', 'https://example.com/privado', '"body"', 'cta_', 'pro_a', targeted.id, 'read_at'])
    assert.ok(!dump.includes(forbidden), 'cache must not contain ' + forbidden);
  const index = JSON.parse(entries.find(([k]) => k.startsWith('ann_idx_'))[1]);
  assert.equal(typeof index.hasTargeted, 'boolean');
  assert.deepEqual(Object.keys(index.global[0]).sort(), ['audience_type', 'closed_at', 'ends_at', 'id', 'published_at', 'starts_at', 'status', 'summary', 'title', 'type']);
});

/* ---------------------------------------------------------------- 7. schema / migration (complements announcements-schema.test.js) */

function downgrade(world) {
  NEW_SHEETS.forEach(name => { delete world.sheets[name]; });
  world.cacheStore.clear();
  delete world.propsStore.DB_SCHEMA_VERIFIED;
}
const snapshotSheets = world => JSON.stringify(Object.keys(world.sheets).sort().map(name => [name, world.sheets[name]._data]));

test('S01 an incompatible header is diagnosed precisely and the workbook is not touched at all (no half-migration)', () => {
  const world = createBackendWorld();
  const { DB } = world.w;
  world.addPro('pro_keep');
  NEW_SHEETS.slice(0, 2).forEach(name => { delete world.sheets[name]; }); // ANNOUNCEMENTS and TARGETS are missing; READS exists...
  world.sheets.ANNOUNCEMENT_READS._data[0][2] = 'usuario'; // ...with a foreign header
  world.sheets.USERS._data[0][1] = 'nome_antigo';           // and an older sheet is incompatible too
  world.cacheStore.clear(); delete world.propsStore.DB_SCHEMA_VERIFIED;
  const before = snapshotSheets(world);
  let message = '';
  assert.throws(() => DB.ensureInitialized(true), error => { message = error.message; return true; });
  assert.match(message, /Cabeçalho incompatível: /);
  assert.match(message, /ANNOUNCEMENT_READS \(coluna 3: esperado "user_id", encontrado "usuario"\)/);
  assert.match(message, /USERS \(coluna 2: esperado "[^"]+", encontrado "nome_antigo"\)/);
  assert.match(message, /Nada foi alterado/);
  assert.equal(snapshotSheets(world), before, 'no sheet was created and no header was overwritten');
  assert.ok(!world.sheets.ANNOUNCEMENTS && !world.sheets.ANNOUNCEMENT_TARGETS);
  assert.equal(world.propsStore.DB_SCHEMA_VERIFIED, undefined, 'the verified marker is not set');
  // after the operator fixes the headers the next run completes
  world.sheets.ANNOUNCEMENT_READS._data[0][2] = 'user_id';
  world.sheets.USERS._data[0][1] = DB.SCHEMA.USERS[1];
  DB.ensureInitialized(true);
  assert.ok(world.sheets.ANNOUNCEMENTS && world.sheets.ANNOUNCEMENT_TARGETS);
  assert.equal(DB.verifySchemaIntegrity().valid, true);
});

test('S02 initialization is protected by the script lock: busy => BUSY without writing, and the lock is always released', () => {
  const world = createBackendWorld();
  downgrade(world);
  const real = world.ctx.LockService;
  world.ctx.LockService = { getScriptLock: () => ({ tryLock: () => false, releaseLock() { throw new Error('never taken'); } }) };
  const before = snapshotSheets(world);
  assert.throws(() => world.w.DB.ensureInitialized(true), error => error.code === 'BUSY');
  assert.equal(snapshotSheets(world), before);
  let taken = 0, released = 0;
  world.ctx.LockService = { getScriptLock: () => ({ tryLock: () => { taken++; return true; }, releaseLock: () => { released++; } }) };
  world.w.DB.ensureInitialized(true);
  assert.deepEqual([taken, released], [1, 1]);
  NEW_SHEETS.forEach(name => { world.sheets[name]._data[0][1] = 'zzz'; });
  assert.throws(() => world.w.DB.ensureInitialized(true), /Cabeçalho incompatível/);
  assert.deepEqual([taken, released], [2, 2], 'released even when the run fails');
  world.ctx.LockService = real;
});

test('S03 a failure half way leaves a recoverable workbook: re-running completes without duplicating sheets, headers or rows', () => {
  const world = createBackendWorld();
  const { DB } = world.w;
  world.addPro('pro_keep');
  downgrade(world);
  const others = () => JSON.stringify(Object.keys(world.sheets).filter(n => !NEW_SHEETS.includes(n)).sort().map(n => [n, world.sheets[n]._data]));
  const keep = others();
  world.hooks.failWrite = name => name === 'ANNOUNCEMENT_READS';
  assert.throws(() => DB.ensureInitialized(true), /SIMULATED_WRITE_FAILURE_ANNOUNCEMENT_READS/);
  assert.equal(world.propsStore.DB_SCHEMA_VERIFIED, undefined, 'a failed run never marks the schema as verified');
  assert.equal(world.cacheStore.get(world.w.AppCache.keys.dbInit()), undefined);
  assert.deepEqual(Array.from(world.sheets.ANNOUNCEMENTS._data[0]), Array.from(DB.SCHEMA.ANNOUNCEMENTS), 'earlier sheets were completed');
  assert.ok(world.sheets.ANNOUNCEMENT_READS, 'the sheet exists but its header is still empty');
  assert.equal(DB.verifySchemaIntegrity().valid, false, 'the incomplete state is detected, not hidden');
  world.hooks.failWrite = null;
  DB.ensureInitialized(true);
  for (const name of NEW_SHEETS) {
    assert.deepEqual(Array.from(world.sheets[name]._data[0]), Array.from(DB.SCHEMA[name]));
    assert.equal(world.sheets[name]._data.length, 1);
  }
  assert.equal(others(), keep);
  assert.equal(DB.verifySchemaIntegrity().valid, true);
  const done = snapshotSheets(world);
  DB.ensureInitialized(true); DB.ensureInitialized();
  assert.equal(snapshotSheets(world), done);
});

test('S04 the schema version marker drives re-verification: an old marker or a missing sheet triggers creation without force', () => {
  const world = createBackendWorld();
  const { AppCache } = world.w;
  assert.equal(AppCache.keys.dbInit(), 'db_init_v27');
  const marker = world.propsStore.DB_SCHEMA_VERIFIED;
  assert.equal(marker, 'db_init_v27:sheet_backend_1');
  // a new execution (fresh module state) of a workbook verified under the previous version (v24): no announcement sheets yet
  downgrade(world);
  world.propsStore.DB_SCHEMA_VERIFIED = 'db_init_v24:sheet_backend_1';
  freshDb(world, 1).ensureInitialized();
  NEW_SHEETS.forEach(name => assert.ok(world.sheets[name], name + ' created by a plain (non forced) initialization'));
  assert.equal(world.propsStore.DB_SCHEMA_VERIFIED, marker);
  // marker already current but a sheet vanished: the lock-free fast path must NOT trust it
  delete world.sheets.ANNOUNCEMENT_READS;
  world.cacheStore.clear();
  freshDb(world, 2).ensureInitialized();
  assert.ok(world.sheets.ANNOUNCEMENT_READS);
  // and with a current marker plus all sheets, a new execution does not rewrite anything
  const stable = snapshotSheets(world);
  const writes = world.state.propSets;
  world.cacheStore.clear();
  freshDb(world, 3).ensureInitialized();
  assert.equal(snapshotSheets(world), stable);
  assert.equal(world.state.propSets, writes, 'fast path: no lock, no property write');
});

test('S05 only missing sheets are created; unknown tabs and every other tab stay byte for byte; new announcement sheets are plain text', () => {
  const world = createBackendWorld();
  world.addPro('pro_keep');
  world.sheets.MINHA_ABA = { _data: [['x', 'y'], ['=1+1', 'dado do operador']], getLastRow: () => 2, getLastColumn: () => 2 };
  downgrade(world);
  const before = JSON.stringify(Object.keys(world.sheets).filter(n => !NEW_SHEETS.includes(n)).sort().map(n => [n, world.sheets[n]._data]));
  const formatted = [];
  const realGet = world.ctx.SpreadsheetApp.getActiveSpreadsheet;
  world.ctx.SpreadsheetApp.getActiveSpreadsheet = () => {
    const ss = realGet(), realInsert = ss.insertSheet;
    ss.insertSheet = name => {
      const sheet = realInsert(name), realRange = sheet.getRange;
      sheet.getRange = (...args) => { const range = realRange(...args), realFormat = range.setNumberFormat;
        range.setNumberFormat = f => { formatted.push([name, args[0], f]); return realFormat(f); }; return range; };
      return sheet;
    };
    return ss;
  };
  freshDb(world, 4).ensureInitialized(true);
  const after = JSON.stringify(Object.keys(world.sheets).filter(n => !NEW_SHEETS.includes(n)).sort().map(n => [n, world.sheets[n]._data]));
  assert.equal(after, before);
  for (const name of NEW_SHEETS) {
    assert.ok(formatted.some(([n, row, f]) => n === name && row === 2 && f === '@'), name + ' data area is plain text (literal storage, no formula/date parsing)');
  }
  assert.equal(formatted.filter(([n]) => !NEW_SHEETS.includes(n)).length, 0, 'no other sheet was formatted');
});

function read(file) { return fs.readFileSync(path.join(ROOT, file), 'utf8'); }
/** A second copy of Database.gs: same sheets, but its own module state (as a brand-new Apps Script execution would have). */
function freshDb(world, n) {
  vm.runInContext(read('Database.gs').replace('const DB =', 'const DBFresh' + n + ' ='), world.ctx, { filename: 'Database.gs(fresh ' + n + ')' });
  return vm.runInContext('DBFresh' + n, world.ctx);
}

test('A-perf the revision poll that open panels repeat every 45 s never reads a sheet (cache only), before and after a publication', () => {
  const W = world();
  const reads = () => W.w.DB.readCount();
  const poll = () => { const before = reads(); const res = W.ctx.apiGetPlatformRevisions(); return { res, delta: reads() - before }; };
  const first = poll();
  assert.ok(first.res.ok);
  assert.equal(first.delta, 0, 'poll without sheet reads');
  W.live(W.baseDraft({ title: 'Novo', body: 'corpo' }));
  const after = poll();
  assert.equal(after.delta, 0);
  assert.notEqual(JSON.stringify(first.res.data.domains), JSON.stringify(after.res.data.domains), 'the publication changed a revision the poll can see');
  for (let i = 0; i < 20; i++) assert.equal(poll().delta, 0);
});
