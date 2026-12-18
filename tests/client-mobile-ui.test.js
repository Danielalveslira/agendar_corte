const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function loadUI(boot = {}) {
  const strip = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8').replace(/<\/?script[^>]*>/gi, '');
  const context = {URL, Intl, Date, BOOT: boot, document: {querySelector: () => null}, window: {__BOOT__: boot}, console};
  vm.createContext(context);
  vm.runInContext(strip('MarkdownRenderer.html') + '\n' + strip('Components.html') + '\nthis.UI = UI;', context);
  return context.UI;
}
const today = new Intl.DateTimeFormat('en-CA', {timeZone: 'America/Sao_Paulo'}).format(new Date());
const addDays = (d, n) => { const x = new Date(d + 'T12:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const pro = {slug: 'ana', name: 'Ana', specialty: 'Cabeleireira'};
const schedule = (extra = {}) => ({professional: pro, professionals: [pro], services: [{id: 's1', name: 'Corte', price: 50, duration: 30}], serviceId: 's1', today, maxDate: addDays(today, 30), ...extra});

test('homeModel: visitante e cliente sem reserva buscam a próxima vaga; reserva ativa vira cartão', () => {
  const UI = loadUI({timezone: 'America/Sao_Paulo', today});
  assert.equal(UI.homeModel({sessionPending: true}).kind, 'loading');
  const unknown = UI.homeModel({schedule: schedule()});
  assert.equal(unknown.kind, 'next');
  assert.equal(unknown.status, 'unknown');
  const hint = {slug: 'ana', serviceId: 's1', date: addDays(today, 1), time: '09:00'};
  const ready = UI.homeModel({schedule: schedule({nextAvailable: hint})});
  assert.equal(ready.status, 'ready');
  assert.equal(ready.next.time, '09:00');
  const stale = UI.homeModel({schedule: schedule({nextAvailable: {...hint, date: addDays(today, -2)}})});
  assert.notEqual(stale.status, 'ready', 'sugestão vencida não é exibida como disponível');
  const other = UI.homeModel({schedule: schedule({nextAvailable: {...hint, serviceId: 'sX'}})});
  assert.notEqual(other.status, 'ready', 'sugestão de outro serviço é ignorada');
  const booked = UI.homeModel({schedule: schedule(), activeBooking: {appointment_id: 'a1', appointment_date: addDays(today, 3), start_time: '10:00', end_time: '10:30'}, bookings: []});
  assert.equal(booked.kind, 'booking');
  assert.equal(booked.locked, false);
});

test('pickerRows e renderSlotsBlock escapam texto vindo do servidor', () => {
  const UI = loadUI({timezone: 'America/Sao_Paulo', today});
  const evil = '<img src=x onerror=alert(1)>';
  const rows = UI.pickerRows([{slug: 'ana', name: evil, specialty: evil}], 'ana', '');
  assert.equal(rows.includes('<img'), false);
  assert.ok(rows.includes('&lt;img'));
  const date = addDays(today, 1);
  const ctx = UI.agCtx({schedule: schedule(), ag: {mode: 'new', date, time: '', today, maxDate: addDays(today, 30), months: {}, days: {[date]: {at: Date.now(), timeline: {slots: [
    {time: '09:00', period: 'Manhã', status: 'available'}, {time: '10:00', period: 'Manhã', status: 'occupied'}, {time: '12:00', period: 'Tarde', status: 'lunch'}], breakStart: evil, breakEnd: '13:00'}}}}});
  const html = UI.renderSlotsBlock(ctx);
  assert.equal(html.includes('<img'), false);
  assert.ok(html.includes('data-time="09:00"'));
  assert.equal(html.includes('data-time="10:00"'), false, 'ocupado oculto por padrão');
  assert.equal(html.includes('data-time="12:00"'), false, 'intervalo nunca é botão');
});

test('contratos do cliente: ações novas existem no roteador e nenhuma ação renderizada fica sem tratamento', () => {
  const components = ['Components.html', 'ComponentsAccount.html', 'ComponentsPublic.html', 'ComponentsAssistant.html'].map(n => fs.readFileSync(path.join(__dirname, '..', n), 'utf8')).join('\n');
  // o roteador de ações vive no núcleo (Scripts.html) e no controlador do painel profissional (ProController.html)
  const scripts = ['Scripts.html', 'ProController.html'].map(n => fs.readFileSync(path.join(__dirname, '..', n), 'utf8')).join('\n');
  const emitted = new Set([...components.matchAll(/data-action="([a-z-]+)"/g)].map(m => m[1]));
  const handled = new Set([...scripts.matchAll(/case '([a-z-]+)'/g)].map(m => m[1]));
  const missing = [...emitted].filter(a => !handled.has(a));
  assert.deepEqual(missing, [], 'ações sem tratamento: ' + missing.join(', '));
});
