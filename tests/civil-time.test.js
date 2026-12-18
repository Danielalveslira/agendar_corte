'use strict';
/**
 * Datas civis × instantes. O sistema decide "que dia é hoje" no fuso configurado (America/Sao_Paulo), nunca em UTC.
 * Entre 21h e 0h em São Paulo a data UTC já é a de amanhã: este arquivo congela o relógio nesses instantes (antes, durante e depois da virada do
 * dia, do mês e do ano) e confere o backend inteiro contra a regra — sem depender do horário em que a suíte roda.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const civil = require('./helpers/civil-time');
const { createEngagementWorld } = require('./helpers/engagement-world');

/** [instante UTC, data civil esperada em São Paulo, hora civil esperada] */
const MATRIX = [
  ['2026-12-16T23:59:59Z', '2026-12-16', '20:59'],   // 20h59 em SP
  ['2026-12-17T00:00:00Z', '2026-12-16', '21:00'],   // 21h00: UTC já virou, SP não
  ['2026-12-17T02:59:59Z', '2026-12-16', '23:59'],   // 23h59 em SP
  ['2026-12-17T03:00:00Z', '2026-12-17', '00:00'],   // meia-noite em SP
  ['2026-12-17T03:00:01Z', '2026-12-17', '00:00'],
  ['2026-01-31T23:30:00Z', '2026-01-31', '20:30'],
  ['2026-02-01T02:30:00Z', '2026-01-31', '23:30'],   // virada de mês: UTC já é fevereiro
  ['2026-02-01T03:30:00Z', '2026-02-01', '00:30'],
  ['2026-12-31T23:30:00Z', '2026-12-31', '20:30'],
  ['2027-01-01T02:30:00Z', '2026-12-31', '23:30'],   // virada de ano: UTC já é 2027
  ['2027-01-01T03:30:00Z', '2027-01-01', '00:30'],
  ['2028-02-29T02:30:00Z', '2028-02-28', '23:30'],   // ano bissexto
  ['2028-03-01T02:30:00Z', '2028-02-29', '23:30'],
  ['2028-03-01T03:30:00Z', '2028-03-01', '00:30']
];

test('T01 as funções de data civil resolvem o fuso pelo Intl (sem deslocamento fixo) e a hora 24 vira 00', () => {
  for (const [instant, date, time] of MATRIX) {
    assert.equal(civil.civilDate(instant), date, instant); assert.equal(civil.civilTime(instant), time, instant);
    assert.equal(civil.civilDateTime(instant), date + 'T' + time + ':' + instant.slice(17, 19), instant);
  }
  // O Intl conhece o horário de verão histórico do Brasil (-02:00 em 2018-11-04): um deslocamento fixo de -3h erraria aqui.
  assert.equal(civil.civilTime('2018-11-04T05:30:00Z'), '03:30');
  assert.equal(civil.civilTime('2018-01-10T05:30:00Z'), '03:30', 'janeiro de 2018 ainda em horário de verão (-02:00)');
  assert.equal(civil.civilTime('2019-03-10T05:30:00Z'), '02:30', 'sem horário de verão depois de fev/2019 (-03:00)');
  assert.equal(civil.civilDate('2026-12-17T00:00:00Z', 'Asia/Tokyo'), '2026-12-17');
  assert.equal(civil.civilDate('2026-12-17T00:00:00Z', 'Pacific/Kiritimati'), '2026-12-17');
});

test('T02 aritmética de dias é de calendário: cruza mês, ano e 29 de fevereiro sem depender do fuso da máquina', () => {
  assert.equal(civil.addCivilDays('2026-01-31', 1), '2026-02-01');
  assert.equal(civil.addCivilDays('2026-12-31', 1), '2027-01-01');
  assert.equal(civil.addCivilDays('2027-01-01', -1), '2026-12-31');
  assert.equal(civil.addCivilDays('2028-02-28', 1), '2028-02-29');
  assert.equal(civil.addCivilDays('2028-02-29', 1), '2028-03-01');
  assert.equal(civil.addCivilDays('2027-02-28', 1), '2027-03-01');
  assert.equal(civil.addCivilDays('2026-12-16', 365), '2027-12-16');
});

test('T03 backend (Utils) com o relógio congelado: hoje, hora e soma de dias seguem o fuso do sistema em todos os instantes da matriz', () => {
  const w = createEngagementWorld();
  const at = iso => { w.clock.offset = Date.parse(iso) - Date.now(); };
  for (const [instant, date, time] of MATRIX) {
    at(instant);
    assert.equal(w.Utils.todayStr(), date, 'todayStr ' + instant);
    assert.equal(w.Utils.nowTimeStr(), time, 'nowTimeStr ' + instant);
    assert.equal(w.Utils.nowIso().slice(0, 16), date + 'T' + time, 'nowIso ' + instant);
    assert.equal(w.Utils.addDays(w.Utils.todayStr(), 1), civil.addCivilDays(date, 1));
    assert.equal(w.Utils.addDays(w.Utils.todayStr(), -31), civil.addCivilDays(date, -31));
  }
});

test('T04 clientes do profissional: a janela "sem retorno" vira à meia-noite de São Paulo, também na virada de ano', () => {
  const w = createEngagementWorld(); w.client('cli_t4');
  const classify = () => w.api.ProClients.list('pro_1', { window_days: 30 }).items.find(item => item.client_id === 'cli_t4').situation.key;
  const at = iso => { w.clock.offset = Date.parse(iso) - Date.now(); };
  at('2026-12-31T20:00:00Z');                                  // 17h em SP: define a data do atendimento (30 dias antes de 31/12)
  w.appointment('t4a', { client_user_id: 'cli_t4', appointment_date: '2026-12-01', status: 'completed' });
  at('2027-01-01T02:59:00Z');                                  // 23h59 de 31/12 em SP (UTC já é 2027): 30 dias exatos → ainda dentro da janela
  assert.equal(w.Utils.todayStr(), '2026-12-31'); assert.notEqual(classify(), 'lapsed');
  at('2027-01-01T03:01:00Z');                                  // 00h01 de 01/01 em SP: passou da janela
  assert.equal(w.Utils.todayStr(), '2027-01-01'); assert.equal(classify(), 'lapsed');
});

test('T05 lista de espera: entre 21h e 0h "hoje" continua sendo o dia civil; o pedido vence só quando o dia civil acaba', () => {
  const w = createEngagementWorld(); w.engage({ waitlist: true }); w.client('cli_t5');
  const at = iso => { w.clock.offset = Date.parse(iso) - Date.now(); };
  at('2027-01-01T02:30:00Z');                                  // 23h30 de 31/12 em SP; em UTC já é 01/01/2027
  const today = w.Utils.todayStr(), tomorrow = w.Utils.addDays(today, 1);
  assert.equal(today, '2026-12-31');
  w.fillDay(tomorrow);
  const created = w.api.Waitlist.create('cli_t5', { request_id: w.req(), slug: 'pedro', service_id: 'svc_pro_1', date_start: tomorrow, period: 'any' });
  assert.equal(created.created, true); assert.equal(created.request.date_start, '2027-01-01');
  // a data de hoje no fuso do sistema (31/12) NUNCA é tratada como passada, mesmo com o UTC já em 2027
  let error = null; try { w.api.Waitlist.create('cli_t5', { request_id: w.req(), slug: 'pedro', service_id: 'svc_pro_1', date_start: today, period: 'any' }); } catch (e) { error = e; }
  assert.ok(!error || error.code !== 'INVALID_DATE', 'hoje civil não é "data passada": ' + (error && error.message));
  const status = () => { const mine = w.api.Waitlist.mine('cli_t5'); return mine.active.concat(mine.recent).find(item => item.id === created.request.id).status; };
  at('2027-01-02T02:30:00Z');                                  // 23h30 de 01/01 em SP: o dia do pedido ainda não acabou
  assert.equal(w.Utils.todayStr(), '2027-01-01'); assert.equal(status(), 'active');
  at('2027-01-02T03:30:00Z');                                  // 00h30 de 02/01 em SP: acabou
  assert.equal(w.Utils.todayStr(), '2027-01-02'); assert.equal(status(), 'expired');
});

test('T06 fidelidade: a validade da recompensa conta em relógio de parede de São Paulo, na virada do ano', () => {
  const w = createEngagementWorld(); w.engage({ loyalty: true }); w.notifyAll(); w.program({ target: 2, validity_days: 1 });
  const at = iso => { w.clock.offset = Date.parse(iso) - Date.now(); };
  at('2027-01-01T02:00:00Z');                                  // 23h00 de 31/12 em SP
  const day = n => w.Utils.addDays(w.Utils.todayStr(), n);
  w.complete('t6a', { client_user_id: 'cli_1', appointment_date: day(-3) }); w.advance(1);
  w.complete('t6b', { client_user_id: 'cli_1', appointment_date: day(-2) });
  const reward = w.rewards()[0];
  assert.ok(reward, 'recompensa emitida na meta');
  assert.match(reward.expires_at, /^2027-01-01T23:0\d:\d\d$/, 'validade de 1 dia a partir das ~23h de 31/12 (SP), não do UTC');
  const state = () => w.api.Loyalty.myCards('cli_1').cards[0].rewards.find(item => item.id === reward.id).status;
  at('2027-01-02T01:30:00Z');                                  // 22h30 de 01/01 em SP: ainda vale
  assert.equal(state(), 'available');
  at('2027-01-02T03:30:00Z');                                  // 00h30 de 02/01 em SP: venceu
  assert.equal(state(), 'expired');
});

test('T07 a classe de relógio controlado se comporta como Date nos demais usos', () => {
  const Fake = civil.fakeDateClass('2027-01-01T02:30:00Z');
  assert.equal(new Fake().toISOString(), '2027-01-01T02:30:00.000Z'); assert.equal(Fake.now(), Date.parse('2027-01-01T02:30:00Z'));
  assert.equal(new Fake('2026-12-16T10:00:00Z').toISOString(), '2026-12-16T10:00:00.000Z'); assert.ok(new Fake() instanceof Date);
});

test('T08 cliente (AgendaDate): "hoje" no fuso do sistema em todos os instantes da matriz; soma de dias é de calendário; fuso inválido não quebra', () => {
  const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
  const html = fs.readFileSync(path.join(__dirname, '..', 'ClientServices.html'), 'utf8');
  const start = html.indexOf('const AgendaDate = (function'), end = html.indexOf('})();', start) + 5;
  assert.ok(start > 0 && end > start, 'helper central presente');
  const load = (iso, boot) => {
    const sandbox = { Intl, window: { __BOOT__: boot || {} }, Date: civil.fakeDateClass(iso), String, isNaN };
    vm.createContext(sandbox); vm.runInContext(html.slice(start, end) + '\nthis.AgendaDate = AgendaDate;', sandbox);
    return sandbox.AgendaDate;
  };
  for (const [instant, date] of MATRIX) assert.equal(load(instant).today(), date, instant);
  assert.equal(load('2026-12-17T00:30:00Z', { timezone: 'Asia/Tokyo' }).today(), '2026-12-17');
  assert.equal(load('2026-12-17T00:30:00Z', { timezone: 'Zona/Invalida' }).today().length, 10, 'fuso inválido cai no calendário do aparelho, sem exceção');
  const day = load('2027-01-01T02:30:00Z');
  assert.equal(day.addDays('2026-12-31', 1), '2027-01-01'); assert.equal(day.addDays('2028-02-28', 1), '2028-02-29');
  assert.equal(day.addDays('inválida', 1), '2027-01-01', 'data inválida parte do dia civil de hoje (31/12): +1 = 01/01');
});

test('T09 nenhum código de produção decide o "hoje" por data UTC sem passar pelo helper central ou pelo servidor', () => {
  const fs = require('node:fs'), path = require('node:path');
  const root = path.join(__dirname, '..');
  const offenders = [];
  for (const file of fs.readdirSync(root).filter(name => /^(Scripts|Components\w*|ClientServices|ProPanel|ProController|ProEngage|ComponentsEngage)\.html$/.test(name))) {
    fs.readFileSync(path.join(root, file), 'utf8').split('\n').forEach((line, index) => { if (/new Date\(\)\.toISOString\(\)\.slice\(0, ?10\)/.test(line)) offenders.push(file + ':' + (index + 1)); });
  }
  assert.deepEqual(offenders, [], 'use AgendaDate.today() (dia civil do fuso do sistema) em vez de new Date().toISOString().slice(0, 10)');
});
