'use strict';
/** Lista de espera e fidelidade no app do cliente: convite, janela, telas do perfil, escape de texto e contratos de ação. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const strip = file => read(file).replace(/<\/?script[^>]*>/gi, '');
function loadUI(withEngage = true) {
  const context = { URL, Intl, Date, BOOT: {}, document: { querySelector: () => null, dispatchEvent() {} }, window: { __BOOT__: {} }, Event: class {}, console };
  vm.createContext(context);
  vm.runInContext(strip('MarkdownRenderer.html') + '\n' + strip('Components.html') + '\nthis.UI = UI;', context);
  if (withEngage) vm.runInContext(strip('ComponentsEngage.html'), context);
  return context.UI;
}
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
const addDays = (d, n) => { const x = new Date(d + 'T12:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const pro = { slug: 'ana', name: 'Ana', specialty: 'Cabeleireira' };
const schedule = () => ({ professional: pro, professionals: [pro], services: [{ id: 's1', name: 'Corte', price: 50, duration: 30 }], serviceId: 's1', today, maxDate: addDays(today, 30) });
const date = addDays(today, 1);
const fullDay = { mode: 'new', date, time: '', today, maxDate: addDays(today, 30), months: {}, days: { [date]: { at: Date.now(), timeline: { slots: [{ time: '09:00', period: 'Manhã', status: 'occupied' }, { time: '09:30', period: 'Manhã', status: 'occupied' }] } } } };
const state = (extra = {}) => Object.assign({ schedule: schedule(), ag: fullDay, user: { user_id: 'cli_1', role: 'client', name: 'Cliente' }, eng: { owner: 'cli_1', features: { waitlist: true, loyalty: true }, page: '', form: null, wait: {}, loy: {} } }, extra);

test('EC01 o convite só aparece com o módulo ligado, em dia cheio e fora da remarcação; nunca sugere reserva', () => {
  const UI = loadUI();
  const html = UI.renderSlotsBlock(UI.agCtx(state()));
  assert.ok(html.includes('data-action="waitlist-open"')); assert.ok(html.includes('Avise-me quando surgir uma vaga')); assert.match(html, /Não reserva o horário/);
  assert.ok(!UI.renderSlotsBlock(UI.agCtx(state({ eng: { features: { waitlist: false, loyalty: true } } }))).includes('waitlist-open'), 'módulo desligado');
  assert.ok(!UI.renderSlotsBlock(UI.agCtx(state({ eng: null }))).includes('waitlist-open'), 'sem resposta do servidor: nada aparece');
  const free = Object.assign({}, fullDay, { days: { [date]: { at: Date.now(), timeline: { slots: [{ time: '09:00', period: 'Manhã', status: 'available' }] } } } });
  assert.ok(!UI.renderSlotsBlock(UI.agCtx(state({ ag: free }))).includes('waitlist-open'), 'com vaga livre não há convite');
  const closed = Object.assign({}, fullDay, { days: { [date]: { at: Date.now(), timeline: { isClosed: true, closedReason: 'Fechado', slots: [] } } } });
  assert.ok(!UI.renderSlotsBlock(UI.agCtx(state({ ag: closed }))).includes('waitlist-open'), 'dia fechado');
  const resched = Object.assign({}, fullDay, { mode: 'reschedule', booking: { service_id: 's1', professional: pro, start_time: '10:00', end_time: '10:30' } });
  assert.ok(!UI.renderSlotsBlock(UI.agCtx(state({ ag: resched }))).includes('waitlist-open'), 'remarcação');
});

test('EC02 janela: período e intervalo escolhidos, aviso de que NÃO reserva, estados de envio, erro e sucesso', () => {
  const UI = loadUI(); const form = { date, period: 'morning', span: 'day', busy: false, error: '', result: null };
  let html = UI.renderSheet('waitlist', state({ eng: { owner: 'cli_1', features: { waitlist: true }, form } }));
  assert.match(html, /não reserva/); assert.ok(html.includes('data-period="morning" aria-pressed="true"')); assert.ok(html.includes('data-period="any" aria-pressed="false"'));
  assert.ok(html.includes('data-action="waitlist-submit"') && !/disabled/.test(html));
  html = UI.renderSheet('waitlist', state({ eng: { owner: 'cli_1', features: {}, form: Object.assign({}, form, { busy: true }) } }));
  assert.match(html, /disabled aria-busy="true"/); assert.match(html, /Entrando na lista/);
  html = UI.renderSheet('waitlist', state({ eng: { owner: 'cli_1', features: {}, form: Object.assign({}, form, { error: '<b>Erro</b>' }) } }));
  assert.ok(html.includes('role="alert"') && html.includes('&lt;b&gt;Erro')); assert.ok(!html.includes('<b>Erro'));
  html = UI.renderSheet('waitlist', state({ eng: { owner: 'cli_1', features: {}, form: Object.assign({}, form, { result: { created: true, request: { professional: { name: 'Ana' }, service_name: 'Corte', date_start: date, date_end: date, period_label: 'Manhã' } } }) } }));
  assert.match(html, /Você está na lista de espera/); assert.match(html, /só é seu depois que você confirmar/);
  html = UI.renderSheet('waitlist', state({ eng: { owner: 'cli_1', features: {}, form: Object.assign({}, form, { result: { created: false, available: { date, time: '09:00' } } }) } }));
  assert.match(html, /Já existe um horário disponível/); assert.ok(html.includes('data-action="waitlist-see-slots"'));
});

test('EC03 perfil: atalhos só para cliente e só com o módulo ligado; telas escapam texto e mostram estados', () => {
  const UI = loadUI();
  const profile = s => UI.renderClientExperience(Object.assign({ clientTab: 'profile' }, s));
  let html = profile(state());
  assert.ok(html.includes('Minhas listas de espera') && html.includes('Minha fidelidade'));
  assert.ok(!profile(state({ eng: { owner: 'cli_1', features: { waitlist: false, loyalty: false } } })).includes('Minhas listas de espera'));
  assert.ok(!profile(state({ user: { user_id: 'p', role: 'professional', name: 'P' } })).includes('Minhas listas de espera'));
  assert.ok(!profile(state({ user: null })).includes('Minha fidelidade'));
  const evil = '<img src=x onerror=alert(1)>';
  const wait = { active: [{ id: 'w1', status: 'active', professional: { name: evil }, service_name: evil, date_start: date, date_end: date, period_label: 'Manhã', notices: 2 }], recent: [{ id: 'w2', status: 'fulfilled', professional: { name: 'Ana' }, service_name: 'Corte', date_start: date, date_end: date, period_label: 'Tarde', notices: 0 }], max_active: 5 };
  html = profile(state({ eng: { owner: 'cli_1', features: { waitlist: true }, page: 'waitlist', wait: { data: wait }, loy: {}, confirmLeave: '' } }));
  assert.ok(!html.includes('<img') && html.includes('&lt;img')); assert.match(html, /Ativas \(1 de 5\)/); assert.match(html, /2 avisos enviados/); assert.ok(html.includes('data-action="waitlist-leave" data-id="w1"'));
  assert.equal((html.match(/waitlist-leave"/g) || []).length, 1, 'só a ativa tem "Sair da lista"');
  html = profile(state({ eng: { owner: 'cli_1', features: { waitlist: true }, page: 'waitlist', wait: { data: wait }, loy: {}, confirmLeave: 'w1' } }));
  assert.ok(html.includes('waitlist-leave-confirm') && html.includes('waitlist-leave-keep'));
  assert.match(profile(state({ eng: { owner: 'cli_1', features: {}, page: 'waitlist', wait: { data: { active: [], recent: [] } }, loy: {} } })), /não está em nenhuma lista de espera/);
  assert.match(profile(state({ eng: { owner: 'cli_1', features: {}, page: 'waitlist', wait: { loading: true }, loy: {} } })), /Carregando/);
  html = profile(state({ eng: { owner: 'cli_1', features: {}, page: 'waitlist', wait: { error: 'Falhou' }, loy: {} } }));
  assert.ok(html.includes('role="alert"') && html.includes('data-action="engage-retry"'));
  assert.ok(!profile(state({ eng: { owner: 'outro', features: { waitlist: true }, page: 'waitlist', wait: { data: wait }, loy: {} } })).includes('Ativas'), 'dados de outra conta nunca aparecem');
});

test('EC04 fidelidade: progresso acessível, regras do ciclo, recompensas e programa pausado; sem valores calculados no navegador', () => {
  const UI = loadUI();
  const card = { professional: { name: 'Ana', slug: 'ana' }, active: true, program: { discount_percent: 15, validity_days: 30, services: 'all' }, progress: { count: 2, target: 5, cycle: 1 },
    rewards: [{ id: 'r1', status: 'available', discount_percent: 15, expires_at: addDays(today, 10) + 'T00:00:00', services: null }, { id: 'r2', status: 'redeemed', discount_percent: 15, redeemed_at: today + 'T10:00:00' }] };
  const paused = { professional: { name: 'Beto' }, active: false, program: { discount_percent: 10, validity_days: 30, services: 'all' }, progress: { count: 0, target: 3 }, rewards: [] };
  const html = UI.renderClientExperience({ clientTab: 'profile', user: { user_id: 'cli_1', role: 'client', name: 'C' }, eng: { owner: 'cli_1', features: { loyalty: true }, page: 'loyalty', loy: { data: { cards: [card, paused] } }, wait: {} } });
  assert.ok(html.includes('role="progressbar"') && html.includes('aria-valuenow="2"') && html.includes('aria-valuemax="5"')); assert.match(html, /2 de 5/); assert.match(html, /15% de desconto/);
  assert.match(html, /não é automático/); assert.match(html, /não está com o programa ativo/); assert.match(html, /Disponível/); assert.match(html, /Usada/);
  assert.match(UI.renderClientExperience({ clientTab: 'profile', user: { user_id: 'cli_1', role: 'client' }, eng: { owner: 'cli_1', features: {}, page: 'loyalty', loy: { data: { cards: [] } }, wait: {} } }), /ainda não tem cartões/);
});

test('EC05 antes do pacote chegar, o convite não depende dele e as telas mostram "Carregando…" em vez de quebrar', () => {
  const UI = loadUI(false);
  assert.ok(UI.renderSlotsBlock(UI.agCtx(state())).includes('waitlist-open'), 'convite é do núcleo');
  const sheet = UI.renderSheet('waitlist', state({ eng: { owner: 'cli_1', features: {}, form: { date, period: 'any' } } }));
  assert.match(sheet, /Carregando/);
});

test('EC06 toda ação emitida pelo pacote e pelo núcleo tem tratamento no roteador, e o pacote é um módulo sob demanda do build', () => {
  const emitted = new Set([...(read('ComponentsEngage.html') + read('Components.html')).matchAll(/data-action="([a-z-]+)"/g)].map(m => m[1]));
  const handled = new Set([...(read('Scripts.html') + read('ProController.html')).matchAll(/case '([a-z-]+)'/g)].map(m => m[1]));
  const missing = [...emitted].filter(a => !handled.has(a));
  assert.deepEqual(missing, [], 'sem tratamento: ' + missing.join(', '));
  assert.match(read('scripts/build.mjs'), /engage: \['StylesEngage', 'ComponentsEngage'\]/);
  const index = read('Index.html'); assert.ok(index.includes("include_('StylesEngage')") && index.includes("include_('ComponentsEngage')"));
  for (const method of ['getEngagementFeatures', 'createWaitlist', 'getMyWaitlist', 'cancelWaitlist', 'getMyLoyalty']) assert.ok(read('ClientServices.html').includes(method + ':'), method);
});

test('EC07 a tela inicial não faz leituras novas: os recursos são consultados só ao abrir Agenda ou Perfil', () => {
  const scripts = read('Scripts.html');
  assert.equal((scripts.match(/loadEngageFeatures\(\)/g) || []).length >= 3, true);
  const boot = read('Code.gs').match(/function apiGetAppBoot[\s\S]*?\n}\n/);
  assert.ok(!boot || !/Engagement/.test(boot[0]), 'o bootstrap não consulta o módulo');
  assert.ok(!/getEngagementFeatures/.test(read('Components.html').split('function homeModel')[1].split('function ')[0]), 'homeModel não pede nada');
});
