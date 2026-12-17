'use strict';
/**
 * Mundo simulado da lista de espera, gestão de clientes e fidelidade: reutiliza o simulador de notificações (planilha, propriedades, locks,
 * relógio controlado, MailApp registrador) e acrescenta os módulos novos, clientes/profissionais extras e atalhos. Nenhum e-mail real.
 */
const { createNotificationsWorld } = require('./notifications-world');

function createEngagementWorld(options = {}) {
  const w = createNotificationsWorld(Object.assign({}, options, {
    extraFiles: ['Engagement.gs', 'Waitlist.gs', 'Loyalty.gs', 'ProClients.gs'],
    extraApi: 'Engagement, Waitlist, Loyalty, ProClients, Payments'
  }));
  const { api, DB, Utils, props, day } = w;
  const base = { created_at: Utils.nowIso(), updated_at: Utils.nowIso() };
  const clientRow = (id, extra) => Object.assign({ user_id: id, name: 'Cliente ' + id, email: id + '@example.test', role: 'client', status: 'active', email_verified: 'verified', phone: '+5584990000000' }, base, extra || {});

  Object.assign(w, {
    /** Liga/desliga os módulos globais diretamente na propriedade (equivale ao superadmin ter salvo). */
    engage(flags, limits) {
      const f = flags || {};
      props.set('ENGAGEMENT_CONFIG_V1', JSON.stringify({ revision: 1, updated_at: Utils.nowIso(), last_operation: '', waitlist: Object.assign({ enabled: f.waitlist === true }, limits || {}), loyalty: { enabled: f.loyalty === true } }));
      api.AppCache.remove('engagement_features_v1');
    },
    /** Notificações por e-mail ativas, inclusive os tipos novos (desligados por padrão). */
    notifyAll() { this.enable({ confirmed: true, rescheduled: true, cancelled: true, review: true, waitlist_slot: true, loyalty_reward: true }); },
    client(id, extra) { DB.appendRows('USERS', [clientRow(id, extra)]); return id; },
    clients(count, prefix) { const ids = []; for (let i = 0; i < count; i++) { ids.push(this.client((prefix || 'cx') + String(i).padStart(4, '0'))); } return ids; },
    /** Segundo profissional completo (serviço + expediente), no mesmo mundo. */
    pro2(id) {
      DB.appendRows('USERS', [Object.assign(clientRow(id || 'pro_2', { name: 'Segundo Profissional', role: 'professional', slug: 'segundo', city: 'Natal', state: 'RN', booking_visible: 'true', phone: '+5584992223333', street: 'Rua B', address_number: '2', neighborhood: 'Centro', cep: '59000000' }), {})]);
      const pid = id || 'pro_2';
      DB.appendRows('SERVICES', [{ id: 'svc_' + pid, user_id: pid, name: 'Barba', duration: '30', enabled: 'true', price: '30', sort_order: '1', archived: 'false' }]);
      const hours = [];
      for (let d = 0; d <= 6; d++) hours.push({ id: 'bh2_' + d, user_id: pid, weekday: String(d), start_time: '09:00', end_time: '18:00', break_start: '', break_end: '', appointment_duration: '30', buffer_minutes: '0', enabled: 'true' });
      DB.appendRows('BUSINESS_HOURS', hours);
      return pid;
    },
    /** Segundo serviço do profissional principal. */
    service2() {
      DB.appendRows('SERVICES', [{ id: 'svc_b', user_id: 'pro_1', name: 'Barba', duration: '30', enabled: 'true', price: '30', sort_order: '2', archived: 'false' }]);
      api.AppCache.invalidateUserSchedule('pro_1');
      return 'svc_b';
    },
    /** Preenche TODO o dia do profissional com reservas de outros clientes (sem vaga livre). Devolve os ids. */
    fillDay(date, userId) {
      const pid = userId || 'pro_1';
      const timeline = api.Availability.computeDayTimeline(pid, date, true, pid === 'pro_1' ? 'svc_pro_1' : 'svc_' + pid);
      const ids = [];
      timeline.slots.filter(slot => slot.status === 'available').forEach((slot, index) => {
        const id = 'fill_' + date + '_' + index;
        const holder = this.client('holder_' + date.replace(/-/g, '') + '_' + index);
        this.appointment(id, { user_id: pid, client_user_id: holder, customer_name: 'Cliente ' + holder, appointment_date: date, start_time: slot.time, end_time: slot.endTime, status: 'scheduled' });
        ids.push(id);
      });
      api.AppCache.invalidateUserSchedule(pid);
      return ids;
    },
    createWait(token, extra) { return api.Waitlist.create(token || 'cli_1', Object.assign({ request_id: this.req(), slug: 'pedro', service_id: 'svc_pro_1', date_start: day(2), period: 'any' }, extra || {})); },
    waits() { return DB.readAll('WAITLIST'); },
    queueType(type) { return DB.readAll('NOTIFICATION_QUEUE').filter(row => row.type === type); },
    /** Conclui um atendimento do dia anterior pelo fluxo real do profissional (gera crédito de fidelidade). */
    complete(id, extra) { this.past(id, Object.assign({ status: 'confirmed' }, extra || {})); return this.setStatus(id, 'completed'); },
    program(extra) {
      return api.Loyalty.saveProgram('pro_1', Object.assign({ request_id: this.req(), enabled: true, target: 3, discount_percent: 10, validity_days: 30, services: 'all', expected_revision: this.programRevision() }, extra || {}));
    },
    programRevision() { return DB.readAll('LOYALTY_PROGRAMS').filter(row => row.user_id === 'pro_1').length; },
    rewards() { return DB.readAll('LOYALTY_REWARDS'); },
    /** Prévia do estorno (superadmin) e correção confirmada com o token da própria prévia — o fluxo real da interface. */
    preview(appointmentId) { return api.Loyalty.adminPreview('adm', 'reauth', appointmentId); },
    correct(appointmentId, reason, extra) {
      const options = extra || {};
      const state = options.state || this.preview(appointmentId).state_token;
      return api.Loyalty.adminCorrect('adm', options.admin === undefined ? 'reauth' : options.admin, options.op || this.req(), appointmentId, reason || 'Atendimento lançado por engano', state);
    },
    events(type) { return DB.readAll('LOYALTY_EVENTS').filter(row => !type || row.type === type); }
  });
  return w;
}

module.exports = { createEngagementWorld };
