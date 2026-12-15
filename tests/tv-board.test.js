'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHarness, readProjectFile } = require('./helpers/harness');

const FILES = ['Utils.gs', 'Cache.gs', 'Database.gs', 'Validation.gs', 'Security.gs', 'AdminAudit.gs', 'CommercialPolicy.gs', 'Reputation.gs',
  'Payments.gs', 'ProfileService.gs', 'ServiceAudience.gs', 'Rules.gs', 'Schedule.gs', 'Users.gs', 'Availability.gs', 'Appointments.gs', 'TvBoard.gs', 'Code.gs'];
const KEY = 'c'.repeat(128), OTHER_KEY = 'd'.repeat(128);

function setup() {
  const h = createHarness({ files: FILES });
  h.run('this.api = {DB, Utils, TvBoard, AppCache, Security, apiGetTvDashboardData, apiGetTvSettings, apiSaveTvSettings, apiRotateTvKey};');
  const { DB, Utils, Security } = h.context.api;
  DB.ensureInitialized(true);
  const stamp = { created_at: Utils.nowIso(), updated_at: Utils.nowIso() };
  DB.appendRows('USERS', [
    { user_id: 'pro_1', name: 'Rafael Barber', email: 'r@x.com', role: 'professional', status: 'active', slug: 'rafael', specialty: 'Barbeiro', tv_key_hash: Security.digest(KEY), ...stamp },
    { user_id: 'pro_2', name: 'Outro Profissional', email: 'o@x.com', role: 'professional', status: 'active', slug: 'outro', tv_key_hash: Security.digest(OTHER_KEY), ...stamp }
  ]);
  const weekdays = [0, 1, 2, 3, 4, 5, 6];
  DB.appendRows('BUSINESS_HOURS', ['pro_1', 'pro_2'].flatMap(user_id => weekdays.map(w => ({
    id: `bh_${user_id}_${w}`, user_id, weekday: String(w), start_time: '00:00', end_time: '23:59', break_start: '', break_end: '', appointment_duration: '30', buffer_minutes: '0', enabled: 'true'
  }))));
  return { h, api: h.context.api };
}

const plain = value => JSON.parse(JSON.stringify(value)); // objetos do contexto vm têm protótipos de outro realm
const slot = (time, endTime, status, label) => ({ time, endTime, status, label: label || status });
const appt = (start, end, status = 'scheduled', name = 'Lucas Silva') => ({ start, end, startMin: toMin(start), endMin: toMin(end), status, name, service: 'Corte' });
function toMin(t) { const [h, m] = t.split(':').map(Number); return h * 60 + m; }

test('classificação do dia: próximo atendimento, disponível, intervalo, encerrado, antes da abertura e dia fechado', () => {
  const { api } = setup(); const { classify } = api.TvBoard;
  const slots = [slot('09:00', '09:30', 'occupied'), slot('09:30', '10:00', 'available'), slot('10:00', '10:30', 'lunch'), slot('10:30', '11:00', 'available')];
  const timeline = { slots, breakStart: '10:00', breakEnd: '10:30' };

  let c = classify({ nowMin: toMin('08:00'), timeline, pending: [appt('09:00', '09:30')] });
  assert.equal(c.kind, 'next');
  assert.equal(c.pending[0].start, '09:00');
  assert.equal(c.free.length, 2);
  assert.equal(c.nextChange, '09:00', 'a TV precisa reconsultar quando o horário do próximo atendimento chegar');

  c = classify({ nowMin: toMin('09:40'), timeline, pending: [] });
  assert.equal(c.kind, 'available');

  c = classify({ nowMin: toMin('10:10'), timeline, pending: [] });
  assert.equal(c.kind, 'break');
  assert.equal(c.returnsAt, '10:30');
  assert.equal(c.nextChange, '10:30');

  c = classify({ nowMin: toMin('11:05'), timeline, pending: [] });
  assert.equal(c.kind, 'closed'); assert.equal(c.reason, 'ended');

  c = classify({ nowMin: toMin('07:00'), timeline, pending: [] });
  assert.equal(c.kind, 'closed'); assert.equal(c.reason, 'before_open'); assert.equal(c.opensAt, '09:00');

  c = classify({ nowMin: toMin('09:00'), timeline: { slots: [] }, pending: [] });
  assert.equal(c.kind, 'closed'); assert.equal(c.reason, 'day_off');
});

test('atraso: horário passado e ainda aberto continua como próximo; atendimento já encerrado não aparece; nunca se afirma que começou', () => {
  const { api } = setup(); const { classify } = api.TvBoard;
  const timeline = { slots: [slot('09:00', '09:30', 'occupied'), slot('09:30', '10:00', 'occupied'), slot('10:00', '10:30', 'available')] };
  let c = classify({ nowMin: toMin('09:12'), timeline, pending: [appt('09:00', '09:30', 'scheduled', 'Ana Souza')] });
  assert.equal(c.kind, 'next', 'o horário chegou mas o sistema não registra início: segue como próximo');
  c = classify({ nowMin: toMin('09:45'), timeline, pending: [appt('09:00', '09:30')] });
  assert.notEqual(c.kind, 'next', 'horário já encerrado sem resultado não é exibido na TV');
});

test('agenda lotada: sem vagas livres e com reservas pendentes marca full; grade distingue livre, reservado, intervalo e bloqueado', () => {
  const { api } = setup(); const { classify } = api.TvBoard;
  const timeline = { slots: [slot('09:00', '09:30', 'occupied'), slot('09:30', '10:00', 'lunch'), slot('10:00', '10:30', 'blocked', 'Bloqueado'), slot('10:30', '11:00', 'blocked', 'Encerrado')], breakStart: '09:30', breakEnd: '10:00' };
  const c = classify({ nowMin: toMin('08:00'), timeline, pending: [appt('09:00', '09:30')] });
  assert.equal(c.full, true);
  assert.deepEqual(plain(c.grid.map(g => g.s)), ['busy', 'break', 'off'], '"Encerrado" (horário já passado) não entra na grade');
});

test('nomes públicos: abreviado por padrão; formatos alternativos; sem sobrenome completo', () => {
  const { api } = setup(); const { displayName } = api.TvBoard;
  assert.equal(displayName('Wellington Dantas Lira', 'short'), 'Wellington L.');
  assert.equal(displayName('Wellington Dantas Lira', 'first'), 'Wellington');
  assert.equal(displayName('Wellington Dantas Lira', 'initials'), 'W. L.');
  assert.equal(displayName('Maria', 'short'), 'Maria');
  assert.equal(displayName('', 'short'), 'Cliente');
});

test('configuração: contas antigas recebem padrões seguros e a validação rejeita entradas inválidas', () => {
  const { api } = setup(); const { TvBoard } = api;
  const defaults = TvBoard.normalize({});
  assert.equal(defaults.show_service, false, 'serviço oculto por padrão (privacidade)');
  assert.equal(defaults.sound, false, 'som desligado por padrão');
  assert.equal(defaults.name_format, 'short');
  assert.deepEqual(plain(defaults.messages), []);
  const bad = [{ show_next: 'sim' }, { name_format: 'full' }, { messages: Array.from({ length: 7 }, () => ({ title: 'x' })) },
    { messages: [{ title: '' }] }, { messages: [{ title: 'a', starts_on: '2026-02-31' }] }, { messages: [{ title: 'a', starts_on: '2026-05-10', ends_on: '2026-05-01' }] },
    { messages: [{ title: 'a'.repeat(61) }] }, { messages: [{ title: 'a', priority: 9 }] }, { welcome_text: 'x'.repeat(121) }];
  for (const input of bad) {
    const r = api.apiSaveTvSettings('pro_1', input);
    assert.equal(r.ok, false, JSON.stringify(input).slice(0, 60));
    assert.equal(r.error.code, 'INVALID_INPUT', JSON.stringify(input).slice(0, 60));
  }
  assert.equal(api.apiGetTvSettings('pro_1').data.messages.length, 0, 'entrada inválida não grava nada');
});

test('salvar: somente a própria conta, valores normalizados, sem HTML executável e com invalidação da versão da TV', () => {
  const { api } = setup();
  const before = api.AppCache.tvVersion('pro_1'), otherBefore = api.AppCache.tvVersion('pro_2');
  const res = api.apiSaveTvSettings('pro_1', { show_service: true, sound: true, name_format: 'first', welcome_text: 'Bem-vindo!\n<b>x</b>',
    messages: [{ title: '<img src=x onerror=alert(1)>Promo', content: 'Corte + barba', kind: 'promo', priority: 3, active: true, starts_on: '', ends_on: '' }] });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.data.sound, true);
  assert.equal(res.data.name_format, 'first');
  assert.match(res.data.messages[0].id, /^m_[a-f0-9]{10}$/);
  assert.notEqual(api.AppCache.tvVersion('pro_1'), before, 'alterar a configuração invalida o cache da TV desse profissional');
  assert.equal(api.AppCache.tvVersion('pro_2'), otherBefore, 'a versão de outro profissional não muda');
  // texto bruto é preservado como texto (a TV renderiza com textContent); o conteúdo não é interpretado como HTML no servidor
  assert.ok(res.data.messages[0].title.includes('<img'), 'o servidor não reescreve o texto; a tela usa textContent');
  const other = api.apiGetTvSettings('pro_2');
  assert.equal(other.data.show_service, false, 'configuração de um profissional nunca vaza para outro');
  assert.equal(api.apiGetTvSettings('pro_1').data.show_service, true);
});

test('dashboard: mensagens respeitam ativo/período; uma consulta consolidada; versão estável; resposta "unchanged" sem payload', () => {
  const { api } = setup();
  const today = api.Utils.todayStr();
  const prev = api.Utils.addDays(today, -3), next = api.Utils.addDays(today, 3);
  api.apiSaveTvSettings('pro_1', { messages: [
    { title: 'Ativa hoje', content: '', kind: 'notice', priority: 1, active: true },
    { title: 'Inativa', content: '', kind: 'notice', priority: 3, active: false },
    { title: 'Expirada', content: '', kind: 'notice', priority: 3, active: true, ends_on: prev },
    { title: 'Futura', content: '', kind: 'promo', priority: 3, active: true, starts_on: next },
    { title: 'Alta prioridade', content: 'x', kind: 'promo', priority: 3, active: true, starts_on: prev, ends_on: next }
  ] });
  const first = api.apiGetTvDashboardData('rafael', KEY, '');
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.deepEqual(plain(first.data.messages.map(m => m.title)), ['Alta prioridade', 'Ativa hoje']);
  assert.equal(first.data.server.date, today);
  assert.ok(Number.isFinite(first.data.server.now_ms));
  for (const forbidden of ['password', 'email', 'phone', 'tv_key', 'user_id', 'confirmation', 'price', 'r@x.com']) assert.equal(JSON.stringify(first.data).toLowerCase().includes(forbidden.toLowerCase()), false, forbidden);
  const again = api.apiGetTvDashboardData('rafael', KEY, first.data.version);
  assert.equal(again.data.unchanged, true);
  assert.equal(again.data.version, first.data.version);
  assert.equal(again.data.messages, undefined, 'sem alteração não reenvia o payload');
  const hidden = api.apiSaveTvSettings('pro_1', { show_messages: false, show_welcome: false, welcome_text: 'oi', messages: [{ title: 'M', active: true }] });
  assert.equal(hidden.ok, true);
  const after = api.apiGetTvDashboardData('rafael', KEY, first.data.version).data;
  assert.equal(after.unchanged, undefined, 'a configuração mudou: a TV recebe o novo conteúdo');
  assert.deepEqual(plain(after.messages), []);
  assert.equal(after.welcome, '');
});

test('dashboard: chave revogada, trocada ou de outro profissional é recusada; credencial de sessão não é aceita', () => {
  const { api } = setup();
  assert.equal(api.apiGetTvDashboardData('rafael', KEY, '').ok, true);
  assert.equal(api.apiGetTvDashboardData('rafael', OTHER_KEY, '').error.code, 'FORBIDDEN');
  assert.equal(api.apiGetTvDashboardData('outro', KEY, '').error.code, 'FORBIDDEN');
  assert.equal(api.apiGetTvDashboardData('rafael', 'pro_1', '').error.code, 'FORBIDDEN', 'token de sessão/ids não servem como chave');
  assert.equal(api.apiGetTvDashboardData('inexistente', KEY, '').ok, false);
  const revoked = api.apiRotateTvKey('pro_1', true); // caminho real de revogação (invalida a autorização em cache e a versão da TV)
  assert.equal(revoked.ok, true, JSON.stringify(revoked));
  assert.equal(api.apiGetTvDashboardData('rafael', KEY, '').error.code, 'FORBIDDEN', 'revogação vale na próxima consulta, mesmo com payload e autorização em cache');
});

test('dashboard: o estado do dia usa a disponibilidade oficial (vagas só do futuro) e respeita os dados do próprio profissional', () => {
  const { api } = setup();
  const today = api.Utils.todayStr(), nowMin = api.Utils.nowMinutes();
  const hhmm = m => api.Utils.minutesToTime(m);
  if (nowMin > 22 * 60) return; // janela de virada do dia: nada determinístico para afirmar
  const start = Math.ceil((nowMin + 30) / 30) * 30;
  api.DB.appendRows('APPOINTMENTS', [
    { appointment_id: 'a1', user_id: 'pro_1', customer_name: 'Lucas Cliente Silva', customer_phone: '+5584993334444', appointment_date: today, start_time: hhmm(start), end_time: hhmm(start + 30), status: 'scheduled', service_name: 'Corte', service_price: '45', created_at: api.Utils.nowIso(), updated_at: api.Utils.nowIso() },
    { appointment_id: 'a2', user_id: 'pro_2', customer_name: 'Cliente Do Outro', customer_phone: '+5584911112222', appointment_date: today, start_time: hhmm(start), end_time: hhmm(start + 30), status: 'scheduled', created_at: api.Utils.nowIso(), updated_at: api.Utils.nowIso() }
  ]);
  const tv = api.apiGetTvDashboardData('rafael', KEY, '').data;
  assert.equal(tv.state.kind, 'next');
  assert.equal(tv.next.name, 'Lucas S.');
  assert.equal(tv.next.start_time, hhmm(start));
  assert.equal(JSON.stringify(tv).includes('Do Outro'), false, 'agenda de outro profissional não aparece');
  assert.equal(tv.grid.some(g => g.s === 'busy' && g.t === hhmm(start)), true);
  assert.equal(tv.grid.every(g => g.t >= hhmm(Math.floor(nowMin / 30) * 30)), true, 'horários que já passaram não são mostrados');
  assert.ok(tv.next_change_time && tv.next_change_time <= hhmm(start));
});

test('contrato do endpoint: leitura sem token, cache por minuto e limite de consultas', () => {
  const code = readProjectFile('Code.gs'), board = readProjectFile('TvBoard.gs');
  assert.match(code, /function apiGetTvDashboardData\(slug, tvKey, knownVersion\)/);
  assert.match(code, /apiGetTvDashboardData'\);\s*\}/, 'registrado como leitura');
  assert.equal(/apiGetTvBoard/.test(code), false, 'endpoint antigo removido');
  assert.match(board, /Security\.limit\('tv_poll'/);
  assert.match(board, /AppCache\.keys\.tvBoard\(/);
  assert.equal(/Auth\./.test(board.split('function settingsFor')[0].split('function dashboard')[1] || ''), false, 'dashboard da TV não usa sessão');
});
