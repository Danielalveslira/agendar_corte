'use strict';
/**
 * Backend world for the announcements module: createBackendWorld (real DB, AdminAudit, PlatformCommerce, PlatformAdmin, Security)
 * plus the real Announcements.gs and Code.gs endpoints, a controllable clock and the REAL AdminAuth.requireAdmin
 * (the backend world stubs it). The session token of this world is the user id, like tests/helpers/harness.js.
 */
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createBackendWorld } = require('./backend-world');

const ROOT = path.join(__dirname, '..', '..');
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8');
const plain = value => JSON.parse(JSON.stringify(value === undefined ? null : value));

function createAnnouncementsWorld(options = {}) {
  const world = createBackendWorld(options);
  const { ctx, w, propsStore } = world;
  const clock = { now: '2026-12-14T10:00:00' };
  w.Utils.nowIso = () => clock.now;
  w.Utils.todayStr = () => clock.now.slice(0, 10);

  vm.runInContext(`
    const Auth = {
      requireAuth(token) {
        const u = Users.findById(String(token), true);
        if (!u || u.status !== 'active' || !['client', 'professional'].includes(u.role)) Utils.throwError('Conta não encontrada ou inativa.', 'UNAUTHORIZED');
        return u;
      },
      tryGetAuthUser(token) { try { return Auth.requireAuth(token); } catch (e) { return null; } },
      requireProfessional(token) {
        const u = Auth.requireAuth(token);
        if (u.role !== 'professional') Utils.throwError('Acesso restrito ao profissional.', 'FORBIDDEN');
        return u;
      }
    };
  `, ctx);
  vm.runInContext(read('AdminAuth.gs').replace('const AdminAuth =', 'const AdminAuthReal ='), ctx, { filename: 'AdminAuth.gs(real)' });
  vm.runInContext(read('Announcements.gs'), ctx, { filename: 'Announcements.gs' });
  vm.runInContext(read('Code.gs'), ctx, { filename: 'Code.gs' });
  vm.runInContext(`AdminAuth.requireAdmin = AdminAuthReal.requireAdmin;
    this.exports2 = { Announcements, apis: { apiGetProfessionalAnnouncements, apiGetProfessionalAnnouncement, apiMarkAnnouncementRead,
      apiAdminAnnouncements, apiAdminAnnouncement, apiAdminAnnouncementRecipients, apiAdminSaveAnnouncement, apiAdminPublishAnnouncement,
      apiAdminCloseAnnouncement, apiAdminMutate, apiGetAdminBoot, apiAdminGetOperation, apiAdminUserSummary, apiAdminUserSection } };`, ctx);
  const { Announcements, apis } = ctx.exports2;

  const ADMIN_TOKEN = 'admin-session-token-0001';
  function openAdminSession(opts = {}) {
    propsStore.SUPERADMIN_TOTP_SECRET = 'JBSWY3DPEHPK3PXP';
    propsStore.SUPERADMIN_SESSION = JSON.stringify({ hash: w.Security.digest(ADMIN_TOKEN), token_hash: w.Security.digest(world.admin.user_id),
      user_id: world.admin.user_id, issued: Date.now(), last: Date.now(), stepup_until: opts.stepup === false ? 0 : Date.now() + 300000 });
  }
  openAdminSession();

  const adminId = world.admin.user_id;
  let opSeq = 0;
  const op = (label = 'op') => (label + '_' + String(++opSeq).padStart(4, '0') + '_0123456789abcdef').slice(0, 60);
  function call(name, ...args) { return plain(apis[name](...args)); }
  function ok(name, ...args) {
    const res = call(name, ...args);
    if (!res.ok) throw new Error(name + ' failed: ' + JSON.stringify(res.error));
    return res.data;
  }
  function fail(name, ...args) {
    const res = call(name, ...args);
    if (res.ok) throw new Error(name + ' unexpectedly succeeded: ' + JSON.stringify(res.data));
    return res.error;
  }
  const iso = (day, time) => '2026-12-' + day + 'T' + time;
  const baseDraft = (extra = {}) => Object.assign({ title: 'Novidades no painel', body: 'Mensagem completa.\nSegunda linha.', type: 'informative',
    audience_type: 'all', starts_at: '2026-12-14T09:00', ends_at: '2026-12-20T23:59' }, extra);
  const save = (payload, opId) => ok('apiAdminSaveAnnouncement', adminId, ADMIN_TOKEN, opId || op('save'), payload);
  const publish = (id, opId) => ok('apiAdminPublishAnnouncement', adminId, ADMIN_TOKEN, opId || op('pub'), id);
  const close = (id, reason, opId) => ok('apiAdminCloseAnnouncement', adminId, ADMIN_TOKEN, opId || op('close'), id, reason || '');
  /** Draft + publish in one step; returns the final summary. */
  const live = (payload, opId) => { const draft = save(payload, opId); return publish(draft.id); };
  const rows = name => plain(w.DB.readAll(name));
  const addClient = id => w.DB.appendRows('USERS', [{ user_id: id, name: 'Cliente ' + id, email: id + '@example.test', role: 'client', status: 'active',
    created_at: '2026-10-01T00:00:00' }]);

  return Object.assign(world, { Announcements, apis, clock, ADMIN_TOKEN, openAdminSession, adminId, op, call, ok, fail, save, publish, close, live, rows,
    addClient, baseDraft, iso, plain });
}

module.exports = { createAnnouncementsWorld, plain };
