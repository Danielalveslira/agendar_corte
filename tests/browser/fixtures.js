/** Deterministic fixtures shaped like the server responses (Availability.getPublicScheduleBoot, Auth, Advertising.mine). */
const professional = (extra = {}) => ({
  slug: 'ana-cortes', name: 'Ana Cortes', specialty: 'Cabeleireira', bio: 'Cortes femininos e masculinos.',
  photo_url: '', city: 'Natal', state: 'RN', rating: 4.8, review_count: 12, available: true, ...extra
});

const service = (id, name, extra = {}) => ({id, name, duration: 30, price: 50, category_name: '', ...extra});

function publicBoot(overrides = {}) {
  const pro = professional();
  const schedule = {
    professional: pro,
    professionals: [pro, professional({slug: 'bruno', name: 'Bruno Navalha', specialty: 'Barbeiro'})],
    services: [service('s1', 'Corte tradicional'), service('s2', 'Barba', {price: 35})],
    serviceId: 's1', today: '2026-12-11', maxDate: '2027-01-24', selectedDate: '2026-12-11',
    summary: 'Temos vagas para hoje.', scheduleVersion: 'v1', user: null, activeBooking: null
  };
  return {
    baseUrl: 'https://agenda.test/exec', timezone: 'America/Sao_Paulo', today: '2026-12-11', platformVersion: 'p1',
    domainVersions: {catalog: 'c1', schedule: 's1'}, appIdentity: {release_id: 'local-test'}, initialSlug: pro.slug,
    initialCode: '', publicData: {...schedule, ...overrides}, publicError: null,
    lookupBooking: null, lookupError: null
  };
}

module.exports = {professional, service, publicBoot};

const proUser = (extra = {}) => ({user_id: 'p1', role: 'professional', name: 'Ana Cortes', slug: 'ana-cortes', email: 'ana@example.com',
  specialty: 'Cabeleireira', status: 'active', ...extra});

const WEEK = [1, 2, 3, 4, 5, 6, 0].map(d => ({weekday: String(d), enabled: d === 0 ? 'false' : 'true', start_time: '08:00', end_time: d === 6 ? '13:00' : '18:00',
  break_start: d === 6 || d === 0 ? '' : '12:00', break_end: d === 6 || d === 0 ? '' : '13:00', appointment_duration: '30', buffer_minutes: '0'}));
const appt = (id, start, end, status, extra = {}) => ({appointment_id: id, appointment_date: '2026-12-14', start_time: start, end_time: end, status, customer_name: 'Cliente ' + id,
  customer_phone: '+5584999990000', service_id: 's1', service_name: 'Corte masculino', service_price: '50.00', payment_state: '', payment: null, can_mark_no_show: false, needs_result: false, started: false, ...extra});
function adminBoot({advertising = null, services, commercial = null, dashboard, todayAgenda, announcements = null, support = null, sectionErrors = {}} = {}) {
  return {
    user: proUser(),
    dashboard: dashboard === undefined ? {date: '2026-12-14', nextAppointment: {appointment_id: 'a3', appointment_date: '2026-12-14', start_time: '14:00', end_time: '14:40', status: 'confirmed',
        customer_name: 'Lucas Almeida', service_name: 'Corte masculino', service_price: '50.00', time_elapsed: false}, nextDayAppointment: null, bookedTodayCount: 2, completedTodayCount: 1,
      dayState: 'open', dayClosedReason: '', freeMinutesRemaining: 160, receivedTodayCents: 5000, receivedTodayCount: 1, toReviewCount: 2, paymentsToRecordCount: 1, paymentsPendingExplicitCount: 0} : dashboard,
    // padrão = conta regularizada com o resumo completo (contrato real). Um resumo ausente/antigo NÃO cai mais no painel operacional: a interface mostra carregando/falha.
    commercial: commercial || regularizedSummary(),
    todayAgenda: todayAgenda || {date: '2026-12-14', appointments: [appt('a1', '08:00', '08:40', 'completed', {payment: {amount: '50.00', method: 'pix', date: '2026-12-14'}, started: true, can_mark_no_show: true}),
        appt('a2', '09:20', '10:00', 'scheduled'), appt('a3', '14:00', '14:40', 'confirmed')],
      plan: {date: '2026-12-14', state: 'open', closedReason: '', open: '08:00', close: '18:00', breakStart: '12:00', breakEnd: '13:00', blocks: [], freeRanges: [{start_time: '08:40', end_time: '09:20', minutes: 40}, {start_time: '10:00', end_time: '12:00', minutes: 120}], freeMinutes: 160}},
    scheduleConfig: {businessHours: WEEK, exceptions: [{id: 'e1', date: '2026-12-24', type: 'closed_day', start_time: '', end_time: '', description: 'Natal'}], rules: {min_advance_minutes: 0, max_advance_days: 45, cancel_min_minutes: 60, reschedule_min_minutes: 60},
      services: services || [{id: 's1', updated_at: '2026-12-01T10:00:00Z', name: 'Corte tradicional', category_name: '', audience: '', audience_suggested: '', duration: 30, price: 50, enabled: true},
        {id: 's2', updated_at: '2026-12-01T10:00:00Z', name: 'Corte feminino', category_name: '', audience: '', audience_suggested: 'female', duration: 45, price: 80, enabled: true}]},
    advertising, announcements, support, sectionErrors
  };
}
module.exports.appt = appt;
module.exports.proUser = proUser;
module.exports.adminBoot = adminBoot;

/** Resumo comercial como o servidor devolve (PlatformAdmin.noticeForUser): conta nova, pendente de tudo. `over` troca seções inteiras. */
function commercialSummary(over = {}) {
  const base = {
    registration: {status: 'pending', account: 'active'}, publication: {status: 'not_published', reason: 'pending_approval'},
    subscription: {status: 'pending', name: 'Agenda de Cortes', pricingType: 'regular', currentMonthlyPriceCents: 5990, regularMonthlyPriceCents: 5990, nextDueOn: null, expiresOn: '', expiringSoon: false},
    promotion: {status: 'unavailable'}, trial: {status: 'unavailable'}, offer: {valid: true, slots: {granted: 0, limit: 10}},
    payment: {isDue: true, reason: 'first', status: 'due', amountDueCents: 5990, nextPaymentCents: null, label: 'Mensalidade regular', reference: 'ASSIN-ABC123-1', dueOn: null, method: 'pix',
      pix: {key: 'pix@agenda.test', receiver: 'Agenda de Cortes LTDA', instructions: 'Envie o comprovante pelo WhatsApp após o pagamento.'}, supportWhatsapp: '84999998888'},
    onboarding: {completed: false, completedSteps: 1, totalSteps: 4, steps: {account: true, business: false, approval: false, commercial: false},
      business: [{key: 'profile', label: 'Informações profissionais', done: true, target: 'profile'}, {key: 'services', label: 'Serviços cadastrados', done: false, target: 'services'},
        {key: 'hours', label: 'Horário de funcionamento', done: false, target: 'hours'}], nextAction: 'configure_services', legacy: false, approvalState: 'pending', canResubmit: false},
    generatedOn: '2026-12-14',
    published: false, reason: 'pending_approval', approval: 'pending', registration_state: 'pending', approval_note: '', financial: 'pending', contract_state: 'pending', payment_state: 'pending',
    can_resubmit: false, missing_requirements: [], expires_on: '', starts_on: '', expiring_soon: false, pix_key: 'pix@agenda.test', instructions: ''
  };
  const merged = {...base};
  for (const key of Object.keys(over)) merged[key] = (over[key] && typeof over[key] === 'object' && !Array.isArray(over[key]) && base[key] && typeof base[key] === 'object') ? {...base[key], ...over[key]} : over[key];
  return merged;
}
/** Conta regularizada e publicada (nada pendente): o Início volta ao painel operacional. */
const regularizedSummary = (over = {}) => commercialSummary({
  registration: {status: 'approved'}, publication: {status: 'published', reason: ''}, published: true, reason: '', approval: 'approved', registration_state: 'approved', financial: 'confirmed', contract_state: 'confirmed', payment_state: 'confirmed',
  subscription: {status: 'confirmed', nextDueOn: '2027-01-14', expiresOn: '2027-01-13'}, payment: {isDue: false, reason: '', status: 'not_due', amountDueCents: null, nextPaymentCents: 5990, label: '', reference: '', method: null, pix: null},
  onboarding: {completed: true, completedSteps: 4, steps: {account: true, business: true, approval: true, commercial: true}, nextAction: 'none', approvalState: 'approved',
    business: [{key: 'profile', label: 'Informações profissionais', done: true, target: 'profile'}, {key: 'services', label: 'Serviços cadastrados', done: true, target: 'services'}, {key: 'hours', label: 'Horário de funcionamento', done: true, target: 'hours'}]},
  pix_key: '', ...over
});
module.exports.commercialSummary = commercialSummary;
module.exports.regularizedSummary = regularizedSummary;
