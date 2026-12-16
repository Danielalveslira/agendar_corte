'use strict';
/**
 * Mundo simulado para as notificações por e-mail: planilha, propriedades, cache e locks em memória, relógio controlado,
 * MailApp com cota programável e ScriptApp com gatilhos. Auth é o stub do harness (o token de teste é o próprio user_id).
 * Nenhum e-mail real é enviado: o MailApp aqui só registra mensagens.
 */
const { createHarness } = require('./harness');

const FILES = ['Utils.gs', 'Cache.gs', 'Database.gs', 'Validation.gs', 'Security.gs', 'AdminAudit.gs', 'CommercialPolicy.gs', 'Reputation.gs', 'Payments.gs',
  'ProfileService.gs', 'ServiceAudience.gs', 'Rules.gs', 'Schedule.gs', 'Users.gs', 'Availability.gs', 'Appointments.gs', 'AdEvents.gs', 'Advertising.gs',
  'Reviews.gs', 'EmailService.gs', 'EmailTemplates.gs', 'NotificationQueue.gs', 'Notifications.gs', 'PlatformMaintenance.gs', 'EditorTools.gs'];

function createNotificationsWorld(options = {}) {
  const opts = options;
  const clock = { offset: 0 };
  class FakeDate extends Date {
    constructor(...args) { if (args.length) super(...args); else super(Date.now() + clock.offset); }
    static now() { return Date.now() + clock.offset; }
  }
  const mail = { sent: [], quota: opts.quota === undefined ? 100 : opts.quota, quotaThrows: false, failWith: null, calls: 0, onSend: null };
  const triggers = [];
  const deleted = [];
  const logs = [];
  const MailApp = {
    sendEmail(message) {
      mail.calls++;
      if (mail.onSend) mail.onSend(message);
      if (mail.failWith) throw (typeof mail.failWith === 'function' ? mail.failWith(message) : new Error(mail.failWith));
      mail.sent.push(message);
      mail.quota--;
    },
    getRemainingDailyQuota() { if (mail.quotaThrows) throw new Error('QUOTA_UNAVAILABLE'); return mail.quota; }
  };
  const ScriptApp = {
    getService: () => ({ getUrl: () => opts.serviceUrl === undefined ? 'https://script.google.com/macros/s/AKtest123/exec' : opts.serviceUrl }),
    getProjectTriggers: () => triggers.map(handler => ({ getHandlerFunction: () => handler, handler })),
    deleteTrigger: trigger => { const index = triggers.indexOf(trigger.handler); if (index >= 0) { triggers.splice(index, 1); deleted.push(trigger.handler); } },
    newTrigger: handler => ({ timeBased: () => ({ everyMinutes: minutes => ({ create: () => { triggers.push(handler); triggers.everyMinutes = minutes; } }), everyDays: () => ({ atHour: () => ({ inTimezone: () => ({ create: () => triggers.push(handler) }) }) }) }) })
  };
  const capture = { info: (...a) => logs.push(a.join(' ')), warn: (...a) => logs.push(a.join(' ')), error: (...a) => logs.push(a.join(' ')), debug() {} };
  const h = createHarness({ files: FILES.concat(opts.extraFiles || [], opts.commerce ? ['AiOperations.gs', 'OperationalIntegrity.gs', 'PlatformDiagnostics.gs', 'PlatformCommerce.gs', 'PlatformAdmin.gs', 'AppointmentLifecycle.gs'] : []), globals: { Date: FakeDate, MailApp, ScriptApp, console: capture, Logger: { log() {} },
    /* Identidade do editor: o proprietário (ativo = efetivo). `opts.activeUser` simula visitante ('' = anônimo ou outro e-mail). */
    Session: { getActiveUser: () => ({ getEmail: () => (opts.activeUser === undefined ? 'dono@example.test' : opts.activeUser) }), getEffectiveUser: () => ({ getEmail: () => 'dono@example.test' }) } } });
  h.run('this.api = {DB, Utils, AppCache, Availability, Appointments, Reviews, Security, Users, EmailService, EmailTemplates, NotificationQueue, Notifications, PlatformMaintenance: typeof platformDailyMaintenance_, ' +
    'PlatformCommerce: typeof PlatformCommerce === "undefined" ? undefined : PlatformCommerce, PlatformAdmin: typeof PlatformAdmin === "undefined" ? undefined : PlatformAdmin, CommercialPolicy, processarNotificacoesEmail_, instalarGatilhoNotificacoesEmail_, desinstalarGatilhoNotificacoesEmail_, pausarNotificacoesEmail_, retomarNotificacoesEmail_, prepararNotificacoesEmail, diagnosticarNotificacoesEmail, notificacoesHints_, pausarNotificacoes, retomarNotificacoes, removerGatilhoNotificacoes, diagnosticarInstalacao, instalarGatilhosAgenda, auditarGatilhosAgenda, inventariarConfiguracao, editorOwnerOnly_, reconciliarComentariosAntigosSimular, reconciliarComentariosAntigosAplicar, reverterReconciliacaoComentariosSimular, reverterReconciliacaoComentariosAplicar};');
  if (opts.extraApi) h.run('Object.assign(this.api, {' + opts.extraApi + '});');
  const api = h.context.api;
  api.DB.ensureInitialized(true);
  const { DB, Utils } = api;
  const today = Utils.todayStr();
  const day = n => Utils.addDays(today, n);
  const base = { created_at: Utils.nowIso(), updated_at: Utils.nowIso() };
  const user = (id, extra) => Object.assign({ user_id: id, name: 'Usuário ' + id, email: id + '@example.test', role: 'client', status: 'active', email_verified: 'verified', phone: '+5584990000000', ...base }, extra || {});
  DB.appendRows('USERS', [
    user('pro_1', { name: 'Pedro Pessoa de Lira', role: 'professional', slug: 'pedro', city: 'Natal', state: 'RN', booking_visible: 'true', phone: '+5584991112222', street: 'Rua das Flores', address_number: '10', neighborhood: 'Centro' }),
    user('cli_1', { name: 'Wellington Lira', email: 'cliente.um@example.test' }),
    user('cli_2', { name: 'Maria Souza', email: 'cliente.dois@example.test' }),
    user('cli_legacy', { name: 'Conta Legada', email: 'legado@example.test', email_verified: '' }),
    user('cli_pending', { name: 'Pendente', email: 'pendente@example.test', email_verified: 'pending' }),
    user('adm', { name: 'Admin Geral', email: 'admin@example.test', platform_role: 'superadmin' })
  ]);
  h.run(`this.AdminAuth = { calls: [], requireAdmin(token, adminToken, sensitive) { this.calls.push({ token, adminToken, sensitive: sensitive === true });
    if (token !== 'adm') Utils.throwError('Acesso negado.', 'FORBIDDEN');
    if (sensitive === true && adminToken !== 'reauth') Utils.throwError('Reautenticação necessária.', 'REAUTH_REQUIRED');
    return Users.findById('adm', true); } };`);
  DB.appendRows('SERVICES', [{ id: 'svc_pro_1', user_id: 'pro_1', name: 'Corte masculino', duration: '40', enabled: 'true', price: '50', sort_order: '1', archived: 'false' }]);
  const hours = [];
  for (let d = 0; d <= 6; d++) hours.push({ id: 'bh_' + d, user_id: 'pro_1', weekday: String(d), start_time: '09:00', end_time: '18:00', break_start: '', break_end: '', appointment_duration: '40', buffer_minutes: '0', enabled: 'true' });
  DB.appendRows('BUSINESS_HOURS', hours);

  const props = h.props;
  let seq = 0;
  const req = () => 'req_notif_' + String(++seq).padStart(10, '0');
  const world = {
    h, api, AdminAuth: h.context.AdminAuth, DB, Utils, mail, triggers, deleted, logs, clock, props, FakeDate, today, day, req,
    advance(minutes) { clock.offset += minutes * 60000; },
    /** Ativa o módulo diretamente nas propriedades (equivale a uma ativação anterior). `since` = instante de ativação. */
    enable(types, since) {
      const stamp = since || Utils.nowIso();
      const on = Object.assign({ confirmed: true, rescheduled: true, cancelled: true, review: true }, types || {});
      props.set('NOTIFICATIONS_CONFIG_V1', JSON.stringify({ enabled: true, activated_at: stamp, revision: 1, updated_at: stamp, last_operation: '',
        types: Object.fromEntries(Object.keys(on).map(key => [key, { on: on[key], since: '' }])) }));
    },
    disable() { props.set('NOTIFICATIONS_CONFIG_V1', JSON.stringify({ enabled: false, activated_at: '', revision: 2, updated_at: Utils.nowIso(), types: {} })); },
    /** Reserva de agendamento direta (sem passar pelo fluxo), como linha crua já existente. */
    appointment(id, extra) {
      const row = Object.assign({ appointment_id: id, user_id: 'pro_1', client_user_id: 'cli_1', customer_name: 'Wellington Lira', customer_phone: '+5584990000000', appointment_date: day(3), start_time: '09:00', end_time: '09:40',
        status: 'scheduled', confirmation_token: 'TOK-' + id, request_id: 'req_seed_' + id + '_0001', last_request_id: 'req_seed_' + id + '_0001', operation_ids: JSON.stringify(['req_seed_' + id + '_0001']), last_operation: 'create',
        service_id: 'svc_pro_1', service_name: 'Corte masculino', service_price: '50.00', status_changed_at: base.created_at, status_changed_by: 'cli_1', status_reason: 'created', ...base }, extra || {});
      DB.appendRows('APPOINTMENTS', [row]);
      return row;
    },
    /** Reserva criada pelo fluxo real (createAppointment). */
    book(token, date, time) {
      const result = api.Appointments.createAppointment(token || 'cli_1', { request_id: req(), date: date || day(3), start_time: time || '09:00', slug: 'pedro', service_id: 'svc_pro_1' });
      return result.booking;
    },
    /** Atendimento de ontem, confirmado, pronto para ser concluído pelo profissional. */
    past(id, extra) { return this.appointment(id, Object.assign({ appointment_date: day(-1), status: 'confirmed' }, extra || {})); },
    confirm(id) { return api.Appointments.updateStatusAdmin('pro_1', id, 'confirmed'); },
    setStatus(id, status) { return api.Appointments.updateStatusAdmin('pro_1', id, status); },
    cancel(token, id) { return api.Appointments.cancelMyAppointment(token || 'cli_1', id, { request_id: req() }); },
    reschedule(token, id, date, time) { return api.Appointments.reschedule(token || 'cli_1', id, { request_id: req(), date, start_time: time }); },
    apt(id) { return DB.readByKey('APPOINTMENTS', 'appointment_id', id); },
    queue() { return DB.readAll('NOTIFICATION_QUEUE'); },
    queueOf(id) { return DB.readAll('NOTIFICATION_QUEUE').filter(row => row.appointment_id === id); },
    journal(id) { const row = DB.readByKey('APPOINTMENTS', 'appointment_id', id); return row && row.notify_journal ? JSON.parse(row.notify_journal) : []; },
    /** Um ciclo do worker (gatilho). A reserva de cota padrão (30) não é alterada. */
    run(options) { return api.Notifications.runWorker(options); },
    /** Marca uma "primeira execução" do worker (verificação de instalação) com o módulo desativado. */
    heartbeat() { const was = props.get('NOTIFICATIONS_CONFIG_V1'); if (was) props.delete('NOTIFICATIONS_CONFIG_V1'); api.Notifications.runWorker(); if (was) props.set('NOTIFICATIONS_CONFIG_V1', was); },
    subjects() { return mail.sent.map(message => message.subject); },
    actual: value => JSON.parse(JSON.stringify(value))
  };
  return world;
}

module.exports = { createNotificationsWorld };
