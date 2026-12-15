/**
 * tv-sync.test.js — sincronização, cache e segurança do Modo TV com o Auth.gs REAL e as escritas reais do sistema.
 * Simulação: planilha, cache, propriedades e relógio são em memória (tests/helpers/harness.js). Não prova o tempo de resposta do Apps Script.
 * Convenção: "versão" = TvBoard payload.version (hash do conteúdo público). Mudou o que a TV exibe ⇒ a versão muda; não mudou ⇒ "unchanged".
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHarness, readProjectFile } = require('./helpers/harness');

const FILES = ['Utils.gs', 'Cache.gs', 'Database.gs', 'Validation.gs', 'Security.gs', 'AdminAudit.gs', 'CommercialPolicy.gs',
  'Reputation.gs', 'Reviews.gs', 'Payments.gs', 'ProfileService.gs', 'ServiceAudience.gs', 'Rules.gs', 'Schedule.gs', 'Users.gs',
  'Availability.gs', 'Appointments.gs', 'AdEvents.gs', 'Analytics.gs', 'Establishments.gs', 'TvBoard.gs', 'Code.gs'];
const KEY = 'c'.repeat(128), OTHER_KEY = 'd'.repeat(128);
const DAY = 86400000;
const plain = v => JSON.parse(JSON.stringify(v));
const ran = new Set(); // cenários dependentes do horário que realmente executaram (diagnóstico: ver teste final)

function world() {
  const h = createHarness({ files: FILES });
  h.props.set('AUTH_HMAC_SECRET', 'tv-sync-secret-0123456789abcdef0123456789');
  const clock = { offset: 0 };
  const RealDate = Date;
  h.context.Date = class extends RealDate {
    constructor(...a) { if (a.length) super(...a); else super(RealDate.now() + clock.offset); }
    static now() { return RealDate.now() + clock.offset; }
  };
  const src = readProjectFile('Auth.gs').replace(/const Auth = \(function/, 'var AuthReal = (function').replace(/return \{\s*verifyPassword/, 'return { issueToken_: issueToken_, verifyPassword');
  h.run(src);
  h.run('Object.assign(Auth,{requireAuth:AuthReal.requireAuth,tryGetAuthUser:AuthReal.tryGetAuthUser,requireProfessional:AuthReal.requireProfessional,logout:AuthReal.logout});');
  h.run(`this.api = {DB, Utils, Appointments, Rules, Schedule, AppCache, Users, Security, TvBoard, AuthReal, ep: {apiGetTvDashboardData, apiGetTvSettings, apiSaveTvSettings,
    apiRotateTvKey, apiUpdateAppointmentStatus, apiSaveBusinessHours, apiAddScheduleException, apiSaveService, apiCreateAppointment, apiRescheduleMyAppointment}};`);
  const api = h.context.api;
  api.DB.ensureInitialized(true);
  const now = api.Utils.nowIso(), base = { created_at: now, updated_at: now };
  api.DB.appendRows('USERS', [
    { user_id: 'pro_1', name: 'Rafael Barber', email: 'r@x.com', role: 'professional', status: 'active', slug: 'rafael', specialty: 'Barbeiro', tv_key_hash: api.Security.digest(KEY), ...base },
    { user_id: 'pro_2', name: 'Outro Profissional', email: 'o@x.com', role: 'professional', status: 'active', slug: 'outro', tv_key_hash: api.Security.digest(OTHER_KEY), ...base },
    { user_id: 'cli_1', name: 'Lucas Cliente', email: 'l@x.com', phone: '+5584993334444', role: 'client', status: 'active', ...base }
  ]);
  api.DB.appendRows('BUSINESS_HOURS', ['pro_1', 'pro_2'].flatMap(user_id => [0, 1, 2, 3, 4, 5, 6].map(w => ({ id: `bh_${user_id}_${w}`, user_id, weekday: String(w),
    start_time: '00:00', end_time: '23:59', break_start: '', break_end: '', appointment_duration: '30', buffer_minutes: '0', enabled: 'true' }))));
  const T = { pro1: api.AuthReal.issueToken_('pro_1', 0), pro2: api.AuthReal.issueToken_('pro_2', 0), cli1: api.AuthReal.issueToken_('cli_1', 0) };
  const today = () => api.Utils.todayStr(), nowMin = () => api.Utils.nowMinutes();
  const hhmm = m => api.Utils.minutesToTime(m);
  const dash = (slug = 'rafael', key = KEY, known = '') => api.ep.apiGetTvDashboardData(slug, key, known);
  const reset = () => { for (const k of Array.from(h.cache.keys())) if (/^rate_/.test(k) || /^rateg_/.test(k)) h.cache.delete(k); }; // zera só o limitador (testes fazem muitas consultas)
  return { h, api, ep: api.ep, T, clock, today, nowMin, hhmm, dash, reset };
}
/** Há um horário futuro (≥ 1 h à frente) hoje? Fora da janela da virada do dia, os cenários dependentes de relógio não são determinísticos. */
const roomToday = w => w.nowMin() <= 21 * 60;
const startSlot = w => Math.ceil((w.nowMin() + 60) / 30) * 30;
const insertAppt = (w, id, start, end, status = 'scheduled', name = 'Lucas Cliente Silva', userId = 'pro_1') => w.api.DB.appendRows('APPOINTMENTS', [{
  appointment_id: id, user_id: userId, client_user_id: 'cli_1', customer_name: name, customer_phone: '+5584993334444', appointment_date: w.today(), start_time: w.hhmm(start),
  end_time: w.hhmm(end), status, service_name: 'Corte', service_price: '50.00', created_at: w.api.Utils.nowIso(), updated_at: w.api.Utils.nowIso() }]);

/* ============================ 1. Sincronização por eventos reais ============================ */
/** prepare(w): estado prévio (antes da linha de base; false = janela de virada do dia, não determinística). mutate(w): a escrita real do sistema. */
const SCENARIOS = [
  ['novo agendamento (escrita real do cliente)', w => roomToday(w), w => { w.api.Appointments.createAppointment(w.T.cli1, { request_id: 'req_tv_sync_00000001', slug: 'rafael', date: w.today(), start_time: w.hhmm(startSlot(w)) }); }],
  ['cancelamento pelo profissional', w => { if (!roomToday(w)) return false; const s = startSlot(w); insertAppt(w, 'a_c', s, s + 30); w.api.AppCache.invalidateDaySlots('pro_1', w.today()); return true; },
    w => { assert.equal(w.ep.apiUpdateAppointmentStatus(w.T.pro1, 'a_c', 'cancelled').ok, true); }],
  ['conclusão do atendimento atual', w => { const n = w.nowMin(); if (n < 40 || n > 23 * 60) return false; const s = Math.floor(n / 30) * 30; insertAppt(w, 'a_d', s, s + 30); w.api.AppCache.invalidateDaySlots('pro_1', w.today()); return true; },
    w => { assert.equal(w.ep.apiUpdateAppointmentStatus(w.T.pro1, 'a_d', 'completed').ok, true); }],
  ['alteração do expediente (duração dos horários)', () => true, w => { const r = w.ep.apiSaveBusinessHours(w.T.pro1, [0, 1, 2, 3, 4, 5, 6].map(x => ({ weekday: String(x), start_time: '00:00', end_time: '23:59', break_start: '', break_end: '', appointment_duration: '60', buffer_minutes: '0', enabled: true }))); assert.equal(r.ok, true, JSON.stringify(r)); }],
  ['bloqueio do dia (criação)', () => true, w => { const r = w.ep.apiAddScheduleException(w.T.pro1, { date: w.today(), type: 'closed_day', description: 'Folga' }); assert.equal(r.ok, true, JSON.stringify(r)); }],
  ['alteração dos serviços (menor duração de referência)', () => true, w => { const r = w.ep.apiSaveService(w.T.pro1, { name: 'Corte longo', duration: 60, price: '40,00', enabled: true, audience: ['male'] }); assert.equal(r.ok, true, JSON.stringify(r)); }],
  ['mensagem de boas-vindas e identificação', () => true, w => { assert.equal(w.ep.apiSaveTvSettings(w.T.pro1, { welcome_text: 'Bem-vindo!', name_format: 'first' }).ok, true); }],
  ['criação de promoção', () => true, w => { assert.equal(w.ep.apiSaveTvSettings(w.T.pro1, { messages: [{ title: 'Promo', content: 'x', kind: 'promo', priority: 2, active: true }] }).ok, true); }],
  ['alteração do perfil público (nome/foto)', () => true, w => { w.api.DB.updateRowByKey('USERS', 'user_id', 'pro_1', { name: 'Rafael Novo Nome' }); w.api.AppCache.invalidateUserProfile('pro_1', 'rafael', 'rafael'); }]
];
for (const [name, prepare, mutate] of SCENARIOS) {
  test(`sincronização: ${name} muda a versão da TV; a TV de outro profissional não é invalidada`, () => {
    const w = world();
    if (prepare(w) === false) return;
    ran.add(name);
    const own = w.dash().data, other = w.dash('outro', OTHER_KEY).data;
    w.reset();
    mutate(w);
    w.reset();
    const after = w.dash('rafael', KEY, own.version).data;
    assert.equal(after.unchanged, undefined, 'a TV precisa receber conteúdo novo');
    assert.notEqual(after.version, own.version, 'a versão acompanha o conteúdo');
    assert.equal(w.dash('outro', OTHER_KEY, other.version).data.unchanged, true, 'outro profissional continua com a mesma versão (invalidação seletiva)');
  });
}

test('sincronização: remarcação (escrita real do cliente) muda a TV', () => {
  const w = world(); if (w.nowMin() > 20 * 60) return;
  const s = startSlot(w);
  const booking = w.api.Appointments.createAppointment(w.T.cli1, { request_id: 'req_tv_resched_0001', slug: 'rafael', date: w.today(), start_time: w.hhmm(s) }).booking;
  w.reset();
  const before = w.dash().data;
  assert.ok(before.next || before.current, 'a reserva aparece na TV');
  const r = w.ep.apiRescheduleMyAppointment(w.T.cli1, booking.appointment_id, { request_id: 'req_tv_resched_0002', date: w.today(), start_time: w.hhmm(s + 60) });
  assert.equal(r.ok, true, JSON.stringify(r));
  w.reset();
  const after = w.dash('rafael', KEY, before.version).data;
  assert.equal(after.unchanged, undefined);
  assert.notEqual(JSON.stringify(after.next || after.current), JSON.stringify(before.next || before.current), 'o horário reservado mudou na TV');
});

test('sincronização: revogação vale na próxima consulta mesmo com autorização e snapshot em cache; rotação invalida a chave antiga', () => {
  const w = world();
  assert.equal(w.dash().ok, true);
  const rotated = w.ep.apiRotateTvKey(w.T.pro1, false);
  assert.equal(rotated.ok, true);
  const fresh = rotated.data.url.split('#tv=')[1];
  assert.match(fresh, /^[a-f0-9]{128}$/);
  assert.equal(w.dash('rafael', KEY).error.code, 'FORBIDDEN', 'chave antiga recusada imediatamente');
  assert.equal(w.dash('rafael', fresh).ok, true, 'chave nova aceita');
  assert.equal(w.ep.apiRotateTvKey(w.T.pro1, true).ok, true);
  assert.equal(w.dash('rafael', fresh).error.code, 'FORBIDDEN', 'revogada: recusada na próxima consulta');
  assert.equal(w.dash('outro', OTHER_KEY).ok, true, 'a TV de outro profissional não é afetada');
});

test('sincronização: mudança de dia — promoção começa/termina por data sem nenhuma gravação', () => {
  const w = world();
  const tomorrow = w.api.Utils.addDays(w.today(), 1), dayAfter = w.api.Utils.addDays(w.today(), 2);
  assert.equal(w.ep.apiSaveTvSettings(w.T.pro1, { messages: [{ title: 'Só amanhã', kind: 'promo', priority: 2, active: true, starts_on: tomorrow, ends_on: tomorrow }] }).ok, true);
  const hoje = w.dash().data;
  assert.equal(hoje.messages.length, 0, 'ainda não vigente');
  w.clock.offset += DAY; w.reset();
  const amanha = w.dash('rafael', KEY, hoje.version).data;
  assert.equal(amanha.unchanged, undefined, 'virou o dia: a TV recebe novo conteúdo sem que nada tenha sido gravado');
  assert.deepEqual(plain(amanha.messages.map(m => m.title)), ['Só amanhã']);
  assert.equal(amanha.date, tomorrow);
  w.clock.offset += DAY; w.reset();
  assert.equal(w.dash().data.messages.length, 0, `encerrada após ${tomorrow} (hoje = ${dayAfter})`);
});

/* ============================ 2. Cache, custo de leitura e falhas ============================ */
test('cache: consulta aquecida e consulta "sem alteração" não leem a planilha; cache miss reconstrói corretamente', () => {
  const w = world();
  const cold = (() => { const r0 = w.api.DB.readCount(); const out = w.dash().data; return { reads: w.api.DB.readCount() - r0, out }; })();
  assert.ok(cold.reads >= 1, 'cache frio lê a planilha');
  w.reset();
  const r1 = w.api.DB.readCount(); const warm = w.dash().data;
  assert.equal(w.api.DB.readCount() - r1, 0, 'cache aquecido: autorização + revisões + snapshot vêm do cache, 0 leituras de planilha');
  assert.equal(warm.server.cached, true);
  w.reset();
  const r2 = w.api.DB.readCount(); const same = w.dash('rafael', KEY, cold.out.version).data;
  assert.equal(w.api.DB.readCount() - r2, 0);
  assert.equal(same.unchanged, true);
  assert.ok(JSON.stringify(same).length < 300, 'resposta compacta quando nada mudou');
  // cache miss total (expiração antecipada/limpeza): continua correto e com a mesma versão (hash do conteúdo, não da chave de cache)
  w.h.cache.clear(); w.reset();
  const rebuilt = w.dash('rafael', KEY, cold.out.version).data;
  assert.equal(rebuilt.unchanged, true, 'o cache não é fonte da verdade: reconstruir dá o mesmo conteúdo e a mesma versão');
  assert.equal(rebuilt.version, cold.out.version);
});

test('cache: a autorização em cache guarda só o hash (nunca a chave) e é removida na rotação/mudança de perfil', () => {
  const w = world(); w.dash();
  const entries = Array.from(w.h.cache.entries()).filter(([k]) => k.startsWith('tvauth_'));
  assert.equal(entries.length, 1);
  assert.equal(entries[0][1].includes(KEY), false, 'a chave nunca é armazenada');
  assert.equal(Object.keys(JSON.parse(entries[0][1])).sort().join(), 'hash,user_id');
  const snapshot = Array.from(w.h.cache.entries()).filter(([k]) => k.startsWith('tvb_')).map(([, v]) => v).join('');
  for (const forbidden of [KEY, w.api.Security.digest(KEY), 'password', 'r@x.com', '+5584', 'tv_key', 'price']) assert.equal(snapshot.includes(forbidden), false, forbidden);
  w.ep.apiRotateTvKey(w.T.pro1, false);
  assert.equal(Array.from(w.h.cache.keys()).some(k => k.startsWith('tvauth_rafael')), false);
});

test('cache: chaves do snapshot são isoladas por profissional, versão da agenda e versão das configurações', () => {
  const w = world(); w.dash(); w.dash('outro', OTHER_KEY);
  const keys = Array.from(w.h.cache.keys()).filter(k => k.startsWith('tvb_'));
  assert.equal(keys.length, 2);
  assert.ok(keys.some(k => k.startsWith('tvb_pro_1_')) && keys.some(k => k.startsWith('tvb_pro_2_')));
  const rev = w.api.AppCache.tvRevisions('pro_1');
  assert.match(rev.schedule, /^[a-f0-9]{32}$/); assert.match(rev.settings, /^[a-f0-9]{32}$/);
  const before = w.api.AppCache.tvRevisions('pro_2');
  w.api.AppCache.invalidateUserSchedule('pro_1');
  assert.notEqual(w.api.AppCache.tvRevisions('pro_1').schedule, rev.schedule);
  assert.deepEqual(plain(w.api.AppCache.tvRevisions('pro_2')), plain(before), 'invalidação seletiva: o outro profissional não muda');
});

/* ============================ 3. Conteúdo: estados, privacidade e referência ============================ */
test('atual × próximo: a reserva cuja janela contém o horário é "horário atual"; futuras são próximas; nunca afirma atendimento em curso', () => {
  const w = world(); const n = w.nowMin(); if (n < 40 || n > 22 * 60) return;
  const s = Math.floor(n / 30) * 30;
  insertAppt(w, 'a_now', s, s + 30, 'confirmed', 'Lucas Cliente Silva'); insertAppt(w, 'a_next', s + 60, s + 90, 'scheduled', 'Marcos Almeida Souza');
  w.api.AppCache.invalidateDaySlots('pro_1', w.today());
  const d = w.dash().data;
  assert.equal(d.current.name, 'Lucas S.'); assert.equal(d.current.start_time, w.hhmm(s));
  assert.equal(d.next.name, 'Marcos S.');
  assert.equal(d.state.kind, 'next');
  const text = JSON.stringify(d).toLowerCase();
  assert.equal(/em atendimento|aguardando/.test(text), false, 'o backend não produz textos de atendimento em curso nem de espera');
  w.api.DB.updateRowByKey('APPOINTMENTS', 'appointment_id', 'a_now', { status: 'completed' }); w.api.AppCache.invalidateDaySlots('pro_1', w.today()); w.reset();
  const after = w.dash().data;
  assert.equal(after.current, null, 'concluído não aparece mais'); assert.equal(after.next.name, 'Marcos S.');
});

test('estados: sem serviço ativo, dia fechado e serviços com durações diferentes são distinguidos e honestos', () => {
  const w = world();
  assert.equal(w.ep.apiSaveService(w.T.pro1, { name: 'Corte', duration: 30, price: '40,00', enabled: true, audience: ['male'] }).ok, true);
  const long = w.ep.apiSaveService(w.T.pro1, { name: 'Corte + barba', duration: 60, price: '70,00', enabled: true, audience: ['male'] });
  assert.equal(long.ok, true);
  w.reset(); let d = w.dash().data;
  assert.deepEqual(plain(d.reference), { duration: 30, mixed: true }, 'referência = serviço mais curto; a TV avisa que há durações diferentes');
  assert.ok(d.grid.filter(g => g.s === 'free').every(g => Number(g.t.slice(3)) % 30 === 0), 'grade calculada com o serviço de referência pela única lógica oficial');
  const list = plain(w.api.Rules.services('pro_1', true));
  for (const s of list) assert.equal(w.ep.apiSaveService(w.T.pro1, { id: s.id, expected_updated_at: s.updated_at, name: s.name, duration: s.duration, price: String(s.price || '40'), enabled: false, audience: ['male'] }).ok, true);
  w.reset(); d = w.dash().data;
  assert.equal(d.state.kind, 'closed'); assert.equal(d.state.reason, 'no_services', 'ausência de serviços ativos não é "dia fechado"');
  assert.deepEqual(plain(d.grid), []);
});

test('privacidade e QR: public_url é só a página pública; nenhum segredo; formatos de identificação incluem anônimo', () => {
  const w = world(); if (w.nowMin() < 40 || w.nowMin() > 22 * 60) return;
  const s = Math.floor(w.nowMin() / 30) * 30; insertAppt(w, 'a_p', s, s + 30, 'scheduled', 'Wellington Dantas Lira');
  w.api.AppCache.invalidateDaySlots('pro_1', w.today());
  let d = w.dash().data;
  assert.equal(d.public_url, w.api.Utils.buildPublicUrl('rafael'));
  assert.equal(/tv=|page=tv|#/.test(d.public_url), false, 'nunca a URL privada da TV');
  assert.equal(JSON.stringify(d).includes(KEY), false);
  assert.equal(d.current.name, 'Wellington L.');
  w.ep.apiSaveTvSettings(w.T.pro1, { name_format: 'anonymous', show_qr: false }); w.reset();
  d = w.dash().data;
  assert.equal(d.current.name, 'Cliente'); assert.equal(d.public_url, '', 'QR desligado: nada de URL no payload');
  assert.equal(w.ep.apiSaveTvSettings(w.T.pro1, { name_format: 'full' }).ok, false);
});

test('segurança: texto promocional é tratado como texto (tags/fórmulas não executam); limite de 6 e validação no backend', () => {
  const w = world();
  const evil = [{ title: '<script>alert(1)</script>', content: '=HYPERLINK("http://x")', kind: 'promo', priority: 2, active: true }];
  const saved = w.ep.apiSaveTvSettings(w.T.pro1, { messages: evil });
  assert.equal(saved.ok, true);
  const cell = String(w.api.DB.readAll('USERS').find(u => u.user_id === 'pro_1').tv_config_json);
  assert.equal(cell.charAt(0), '{', 'a configuração é gravada como JSON: nenhuma célula começa com "=", "+", "-" ou "@" (sem injeção de fórmula no Sheets)');
  assert.ok(cell.includes('=HYPERLINK') && !/^[=+\-@]/.test(cell), 'o texto malicioso existe só dentro do JSON, como dado');
  assert.equal(w.ep.apiSaveTvSettings(w.T.pro1, { messages: Array.from({ length: 7 }, (_, i) => ({ title: 't' + i })) }).error.code, 'INVALID_INPUT');
  assert.equal(w.ep.apiSaveTvSettings(w.T.pro1, { messages: [{ title: 'x', content: 'y'.repeat(221) }] }).error.code, 'INVALID_INPUT');
  assert.equal(w.ep.apiSaveTvSettings(w.T.pro1, { messages: [{ title: 'x', starts_on: '2026-13-01' }] }).error.code, 'INVALID_INPUT');
  assert.equal(w.ep.apiSaveTvSettings('token-invalido', { welcome_text: 'x' }).ok, false, 'sem sessão profissional não grava');
});

test('contrato de escrita: todo ponto que altera o que a TV exibe invalida a versão do profissional afetado', () => {
  const need = { 'Appointments.gs': /AppCache\.invalidateDaySlots/, 'Schedule.gs': /AppCache\.invalidateUserSchedule/, 'Rules.gs': /AppCache\.invalidateUserSchedule/,
    'Establishments.gs': /AppCache\.invalidateUserSchedule|AppCache\.invalidateUserProfile/, 'ProfileService.gs': /AppCache\.invalidateUserProfile/, 'Users.gs': /AppCache\.invalidateUserProfile/,
    'TvBoard.gs': /AppCache\.bumpTvVersion/, 'AppointmentLifecycle.gs': /AppCache\.invalidateUserSchedule/ };
  for (const [file, re] of Object.entries(need)) assert.match(readProjectFile(file), re, file);
  assert.match(readProjectFile('Cache.gs'), /function invalidateUserProfile[\s\S]*bumpTvVersion\(userId\)/, 'perfil/status/chave da TV também invalidam a versão da TV');
});

test('diagnóstico: os cenários dependentes do relógio executaram (fora da janela de virada do dia)', () => {
  const w = world(); const n = w.nowMin();
  if (n < 40 || n > 21 * 60) return; // 00:00–00:40 e 21:00–24:00: janelas em que estes cenários não são determinísticos
  for (const name of ['novo agendamento (escrita real do cliente)', 'cancelamento pelo profissional', 'conclusão do atendimento atual']) assert.ok(ran.has(name), name + ' deve ter executado');
});

test('intervalo de consulta guiado pelo estado: aberto = 30 s; fechado = 120 s (e "desatualizado" só depois de 5,5 min); nunca abaixo de 30 s', () => {
  const w = world();
  assert.equal(w.ep.apiSaveService(w.T.pro1, { name: 'Corte', duration: 30, price: '40,00', enabled: true, audience: ['male'] }).ok, true);
  w.reset(); let d = w.dash().data;
  const open = d.state.kind !== 'closed';
  assert.deepEqual(plain(d.sync), open ? { poll_s: 30, stale_s: 150, hide_s: 600 } : { poll_s: 120, stale_s: 330, hide_s: 900 });
  for (const s of plain(w.api.Rules.services('pro_1', true))) assert.equal(w.ep.apiSaveService(w.T.pro1, { id: s.id, expected_updated_at: s.updated_at, name: s.name, duration: s.duration, price: String(s.price || '40'), enabled: false, audience: ['male'] }).ok, true);
  w.reset(); d = w.dash().data;
  assert.equal(d.state.kind, 'closed');
  assert.deepEqual(plain(d.sync), { poll_s: 120, stale_s: 330, hide_s: 900 });
  assert.ok(d.sync.stale_s > d.sync.poll_s * 1.1 * 2, 'folga: duas consultas perdidas seguidas ainda não marcam "desatualizado" indevidamente');
  // o cliente da TV limita o valor informado pelo servidor a 30 s–5 min e cai para 30 s se vier algo inválido
  const client = readProjectFile('TvClient.html');
  assert.match(client, /p >= 30 && p <= 300 \? p \* 1000 : POLL_MS/);
  assert.match(client, /function normalMs\(\) \{ return pollBaseMs\(\)/);
});
