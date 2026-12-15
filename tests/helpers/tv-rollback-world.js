'use strict';
/** Mundo de teste com a versão ANTERIOR ('old') ou a ATUAL ('new') do TvBoard sobre a mesma planilha simulada. */
const { createHarness, readProjectFile } = require('./harness');
const fs = require('node:fs'), path = require('node:path');

const OLD_TVBOARD = fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'TvBoard.versao-anterior.gs.txt'), 'utf8');
const BASE = ['Utils.gs', 'Cache.gs', 'Database.gs', 'Validation.gs', 'Security.gs', 'AdminAudit.gs', 'CommercialPolicy.gs', 'Reputation.gs',
  'Payments.gs', 'ProfileService.gs', 'ServiceAudience.gs', 'Rules.gs', 'Schedule.gs', 'Users.gs', 'Availability.gs', 'Appointments.gs'];
const KEY = 'c'.repeat(128);

function world(which) {
  const h = createHarness({ files: which === 'old' ? BASE : BASE.concat('TvBoard.gs') });
  if (which === 'old') h.run(OLD_TVBOARD);
  h.run(readProjectFile('Code.gs'));
  h.run('this.api = {DB, Utils, TvBoard, AppCache, Security, Users, apiGetTvDashboardData, apiGetTvSettings, apiSaveTvSettings, apiRotateTvKey};');
  const { DB, Utils, Security } = h.context.api;
  DB.ensureInitialized(true);
  const stamp = { created_at: Utils.nowIso(), updated_at: Utils.nowIso() };
  DB.appendRows('USERS', [{ user_id: 'pro_1', name: 'Rafael Barber', email: 'r@x.com', role: 'professional', status: 'active', slug: 'rafael', specialty: 'Barbeiro', tv_key_hash: Security.digest(KEY), ...stamp }]);
  DB.appendRows('BUSINESS_HOURS', [0, 1, 2, 3, 4, 5, 6].map(w => ({ id: 'bh_' + w, user_id: 'pro_1', weekday: String(w), start_time: '00:00', end_time: '23:59', break_start: '', break_end: '', appointment_duration: '30', buffer_minutes: '0', enabled: 'true' })));
  return { h, api: h.context.api };
}
const plain = v => JSON.parse(JSON.stringify(v));
const row = api => plain(api.DB.readByKey('USERS', 'user_id', 'pro_1'));
const setConfig = (api, cfg) => api.DB.updateRowByKey('USERS', 'user_id', 'pro_1', { tv_config_json: typeof cfg === 'string' ? cfg : JSON.stringify(cfg) });

function seedAppointment(api) {
  const today = api.Utils.todayStr(api.Utils.getTimezone()), now = api.Utils.timeToMinutes(api.Utils.nowTimeStr(api.Utils.getTimezone()));
  const start = Math.min(Math.ceil((now + 30) / 30) * 30, 23 * 60 + 30), hhmm = m => api.Utils.minutesToTime(m);
  api.DB.appendRows('APPOINTMENTS', [{ appointment_id: 'a1', user_id: 'pro_1', customer_name: 'Lucas Cliente Silva', customer_phone: '+5584993334444', appointment_date: today, start_time: hhmm(start), end_time: hhmm(start + 29), status: 'scheduled', service_name: 'Corte', service_price: '45', created_at: api.Utils.nowIso(), updated_at: api.Utils.nowIso() }]);
}

module.exports = { world, plain, row, seedAppointment, setConfig, KEY };
