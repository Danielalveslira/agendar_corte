const test = require('node:test');
const assert = require('node:assert/strict');
const { createBackendWorld } = require('./helpers/backend-world');

function noticeWorld() {
  const env = createBackendWorld();
  env.setRegularPrice(); // warning_days = 7
  return env;
}
const noticeKeys = env => Object.keys(env.propsStore).filter(k => k.startsWith('commercial_notice_'));
const noticeAudit = env => env.w.DB.readAll('ADMIN_AUDIT').filter(r => r.action === 'commercial_notice');

test('expiry notice is sent once per contract and event, even after the property keys are purged', () => {
  const env = noticeWorld();
  const { w, addPro, addContract, state, propsStore } = env;
  addPro('pro_soon');
  addContract('c_soon', 'pro_soon', { start_date: '2026-12-01', end_date: '2026-12-15' }); // 4 days left, warning window is 7
  addPro('pro_late');
  addContract('c_late', 'pro_late', { start_date: '2026-10-01', end_date: '2026-10-31' }); // already expired
  addPro('pro_far');
  addContract('c_far', 'pro_far', { start_date: '2026-12-01', end_date: '2027-03-31' }); // nothing to say

  let result = w.platformDailyMaintenance_();
  assert.equal(result.notices.sent, 2);
  assert.equal(state.mails.length, 2);
  assert.deepEqual(state.mails.map(m => m.to).sort(), ['pro_late@example.test', 'pro_soon@example.test']);
  assert.equal(noticeAudit(env).length, 2);
  assert.equal(noticeAudit(env)[0].operation_id.startsWith('notice_c_'), true);

  // same day again: nothing
  result = w.platformDailyMaintenance_();
  assert.equal(result.notices.sent, 0);
  assert.equal(state.mails.length, 2);

  // the volatile dedupe keys disappear (120-day purge, property cleanup, quota emergency): the persistent record still blocks a resend
  noticeKeys(env).forEach(k => delete propsStore[k]);
  assert.equal(noticeKeys(env).length, 0);
  result = w.platformDailyMaintenance_();
  assert.equal(result.notices.sent, 0);
  assert.equal(result.notices.deduplicated, 2);
  assert.equal(state.mails.length, 2);

  // a new contract creates a new event: its own notice is allowed, the old ones stay quiet
  addContract('c_soon_2', 'pro_soon', { start_date: '2026-12-20', end_date: '2026-12-31', status: 'confirmed' });
  result = w.platformDailyMaintenance_();
  assert.equal(result.notices.sent, 0, 'continuous renewal already scheduled: nothing to warn about');
  addPro('pro_next');
  addContract('c_next', 'pro_next', { start_date: '2026-12-01', end_date: '2026-12-14' });
  result = w.platformDailyMaintenance_();
  assert.equal(result.notices.sent, 1);
});

test('expiry notice: failed delivery is retried later, and the account mail quota is protected', () => {
  const env = noticeWorld();
  const { w, addPro, addContract, state } = env;
  addPro('pro_retry');
  addContract('c_retry', 'pro_retry', { start_date: '2026-12-01', end_date: '2026-12-14' });

  state.mailFail = true;
  let result = w.platformDailyMaintenance_();
  assert.equal(result.notices.failed, 1);
  assert.equal(noticeAudit(env).length, 0, 'a failed delivery is not recorded as sent');

  state.mailFail = false;
  state.mailQuota = 30; // only the reserve for recovery/verification e-mails is left
  result = w.platformDailyMaintenance_();
  assert.equal(result.notices.stopped, 'mail_quota');
  assert.equal(state.mails.length, 0);

  state.mailQuota = 100;
  result = w.platformDailyMaintenance_();
  assert.equal(result.notices.sent, 1);
  assert.equal(noticeAudit(env).length, 1);
});

test('expiry notice uses the contract in force: scheduled contracts neither trigger nor hide it', () => {
  const env = noticeWorld();
  const { w, addPro, addContract, state } = env;
  addPro('pro_gap');
  addContract('c_cur', 'pro_gap', { start_date: '2026-12-01', end_date: '2026-12-14' });
  addContract('c_far_future', 'pro_gap', { start_date: '2027-03-01', end_date: '2027-03-31' }); // not continuous: the current one still expires
  w.platformDailyMaintenance_();
  assert.equal(state.mails.length, 1);
  assert.match(state.mails[0].body, /14\/12\/2026/);   // data no padrão brasileiro (o aviso agora usa o template institucional)
  addPro('pro_only_future');
  addContract('c_only_future', 'pro_only_future', { start_date: '2027-03-01', end_date: '2027-03-31' });
  const before = state.mails.length;
  w.platformDailyMaintenance_();
  assert.equal(state.mails.length, before, 'a contract that has not started produces no expiry notice');
});

test('maintenance triggers: read-only inventory; critical rules do not depend on any trigger', () => {
  const env = createBackendWorld();
  const { w, state, addPro, addContract } = env;
  let table = w.auditarGatilhos_();
  assert.deepEqual(Array.from(table.map(t => t.handler)), ['platformDailyMaintenance_', 'encerrarAgendamentosPassados_', 'processarNotificacoesEmail_', 'manutencaoMetricasIa_']);
  assert.ok(table.every(t => t.installed === false && t.critical === false && t.fallback));
  state.triggers = ['platformDailyMaintenance_'];
  table = w.auditarGatilhos_();
  assert.equal(table.find(t => t.handler === 'platformDailyMaintenance_').installed, true);
  // the installer is idempotent when the trigger exists, and tests can never create a real one: newTrigger() throws in this world
  assert.equal(w.instalarGatilhoComercial_().installed, false);
  state.triggers = [];
  assert.throws(() => w.instalarGatilhoComercial_(), /TRIGGER_INSTALL_FORBIDDEN_IN_TESTS/);

  // with no trigger ever run, publication and contract state are still decided by official dates at read time
  addPro('pro_ok');
  addContract('c_ok', 'pro_ok', { start_date: '2026-12-01', end_date: '2026-12-31' });
  addPro('pro_over');
  addContract('c_over', 'pro_over', { start_date: '2026-10-01', end_date: '2026-10-31' });
  assert.equal(w.Users.publicProfessionals().map(u => u.user_id).includes('pro_ok'), true);
  assert.equal(w.Users.publicProfessionals().map(u => u.user_id).includes('pro_over'), false);
});

test('diagnostics warn when the daily maintenance went silent; manual consolidation reports what it did', () => {
  const env = noticeWorld();
  const { w, propsStore, addPro, setRegularPrice } = env;
  addPro('pro_diag');
  propsStore.LAST_PLATFORM_MAINTENANCE_AT = '2026-12-01T08:00:00';
  const maintenance = () => w.PlatformDiagnostics.inspect().health_areas.find(a => a.key === 'maintenance');
  assert.equal(maintenance().status, 'warn');
  assert.match(maintenance().summary, /36 horas/);

  // held account with a pending operation surfaces in the manual report
  const result = w.runAdminMaintenanceConsolidation_('t', 'a');
  assert.ok(result.maintenance_report);
  assert.equal(result.maintenance_report.failed, 0);
  assert.equal(maintenance().status !== 'warn' || !/36 horas/.test(maintenance().summary), true);
  const audit = w.DB.readAll('ADMIN_AUDIT').filter(r => r.action === 'manual_maintenance');
  assert.equal(audit.length, 1);
  assert.equal(JSON.parse(audit[0].after_state).failed, 0);
});
