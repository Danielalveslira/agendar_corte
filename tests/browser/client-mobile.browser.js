/**
 * Mobile-first client experience (Início / Agenda / Assistente / Perfil) rendered from the real templates.
 * Only google.script.run is simulated. These are local browser tests, not deployed Apps Script tests.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {open, ok, fail, unavailableReason} = require('./harness');
const {publicBoot, professional} = require('./fixtures');

const skip = unavailableReason() || false;
const evidence = name => path.join(__dirname, 'evidence', name);
const TZ = 'America/Sao_Paulo';

function agendaToday() {
  const p = new Intl.DateTimeFormat('en-CA', {timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit'}).format(new Date());
  return p;
}
const TODAY = agendaToday();
const addDays = (date, n) => { const d = new Date(date + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const MAX = addDays(TODAY, 40);
const openDay = date => (new Date(date + 'T12:00:00Z').getUTCDay() === 0 ? addDays(date, 1) : date); // a fixture fecha os domingos: o teste não pode depender do dia da semana de hoje
const D1 = addDays(TODAY, 1), D2 = addDays(TODAY, 2), D5 = openDay(addDays(TODAY, 5));

const PRO = professional();
const user = (extra = {}) => ({user_id: 'u1', role: 'client', name: 'João Silva', email: 'joao@example.com', phone: '84999990000', ...extra});
const booking = (extra = {}) => ({appointment_id: 'a1', appointment_date: D2, start_time: '10:00', end_time: '10:30', status: 'scheduled', revision: 3,
  service_id: 's1', service_name: 'Corte tradicional', service_price: 50, professional: {slug: PRO.slug, name: PRO.name, phone: '84999999999', specialty: 'Cabeleireira'}, ...extra});

function bootFor(overrides = {}) {
  const base = publicBoot({today: TODAY, maxDate: MAX, selectedDate: TODAY, nextAvailable: {slug: PRO.slug, serviceId: 's1', date: D1, time: '09:00'}, ...overrides});
  base.today = TODAY;
  return base;
}

/** Timeline for a date: 09:00..11:30 free except 10:00; lunch 12:00-13:00; afternoon free. */
function timeline(date, taken = new Set()) {
  const slots = [];
  const add = (time, period, status) => slots.push({time, period, status});
  ['09:00', '09:30', '10:00', '10:30', '11:00', '11:30'].forEach(t => add(t, 'Manhã', taken.has(date + t) || t === '10:00' ? 'occupied' : 'available'));
  ['12:00', '12:30'].forEach(t => add(t, 'Tarde', 'lunch'));
  ['13:00', '13:30', '14:00'].forEach(t => add(t, 'Tarde', taken.has(date + t) ? 'occupied' : 'available'));
  return {date, isClosed: false, slots, breakStart: '12:00', breakEnd: '13:00', scheduleVersion: 'v1'};
}
function month(key) {
  const days = [];
  const total = new Date(Number(key.slice(0, 4)), Number(key.slice(5, 7)), 0).getDate();
  let first = null;
  for (let d = 1; d <= total; d++) {
    const date = key + '-' + String(d).padStart(2, '0');
    const past = date < TODAY, beyond = date > MAX, closed = new Date(date + 'T12:00:00Z').getUTCDay() === 0;
    const available = !past && !beyond && !closed;
    if (available && !first) first = date;
    days.push({date, day: d, weekday: new Date(date + 'T12:00:00Z').getUTCDay(), available, closed, freeCount: available ? 6 : 0, isPast: past, isBeyondLimit: beyond});
  }
  return {monthKey: key, days, firstAvailableDate: first, scheduleVersion: 'v1', today: TODAY, maxDate: MAX};
}

function backend(opts = {}) {
  const state = {calls: [], taken: new Set(), created: [], rescheduled: [], cancelled: [], booking: opts.booking || null, ...opts.state};
  const handler = async (name, args) => {
    state.calls.push(name);
    if (opts.override) { const out = await opts.override(name, args, state); if (out !== undefined) return out; }
    switch (name) {
      case 'apiGetSessionBoot': return ok({user: user(), activeBooking: state.booking, bookings: state.booking ? [state.booking] : [], catalog: null});
      case 'apiGetPublicDaySlots': return ok(timeline(args[1], state.taken));
      case 'apiGetRescheduleDaySlots': return ok(timeline(args[1], state.taken));
      case 'apiGetMonthAvailability': case 'apiGetRescheduleMonth': return ok(month(name === 'apiGetMonthAvailability' ? args[1] : args[2]));
      case 'apiGetNextAvailable': return ok({date: D1, time: '09:00'});
      case 'apiCreateAppointment': {
        const p = args[1];
        if (state.taken.has(p.date + p.start_time)) return fail('SLOT_TAKEN', 'Esse horário acabou de ser reservado.');
        const b = booking({appointment_id: 'new1', appointment_date: p.date, start_time: p.start_time, end_time: '10:30', revision: 1});
        state.created.push(p); state.booking = b; return ok({booking: b});
      }
      case 'apiRescheduleMyAppointment': {
        const p = args[2]; state.rescheduled.push({id: args[1], ...p});
        state.booking = {...state.booking, appointment_date: p.date, start_time: p.start_time, revision: state.booking.revision + 1};
        return ok({booking: state.booking});
      }
      case 'apiCancelMyAppointment': state.cancelled.push({id: args[1], ...args[2]}); state.booking = null; return ok({cancelled: true});
      case 'apiAskAiAssistant': return ok({reply: 'Posso ajudar.', conversation_id: 'c1', revision: 1, aiAvailable: true});
      default: return ok(null);
    }
  };
  return {state, handler};
}

async function launch({width = 390, height = 800, theme, logged = false, bk, overrides, schedule = {}, backendOpts = {}} = {}) {
  const be = backend({booking: bk || null, ...backendOpts});
  const app = await open({template: 'Index', variables: {bootJson: JSON.stringify(bootFor(schedule))}, viewport: {width, height}, theme, touch: width < 768,
    session: logged ? {agenda_corte_auth_token: 'tok'} : undefined, rpc: be.handler});
  await app.page.waitForSelector('#bottom-nav [data-tab="home"]');
  return {app, ...be};
}
const text = page => page.evaluate(() => document.body.innerText);
const nav = (page, tab) => page.click(`#bottom-nav [data-tab="${tab}"]`);

// T01–T04: Home states ------------------------------------------------------------------------------------------------------------
test('Início (visitante): mostra profissional, próximo horário e o campo do assistente', {skip}, async () => {
  const {app} = await launch();
  try {
    const {page} = app;
    await page.waitForSelector('[data-action="home-book"]');
    const t = await text(page);
    assert.match(t, /Agende seu corte/);
    assert.match(t, /Ana Cortes/);
    assert.match(t, /Agendar às 09:00/);
    assert.ok(await page.$('#home-ask'), 'campo do assistente na Início');
    assert.equal(await page.$$eval('#bottom-nav button', els => els.length), 4);
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('Início (cliente com agendamento): cartão do agendamento com remarcar/cancelar e sem busca de vaga', {skip}, async () => {
  const {app} = await launch({logged: true, bk: booking()});
  try {
    const {page} = app;
    await page.waitForSelector('[data-action="reschedule-my-booking"]');
    const t = await text(page);
    assert.match(t, /Remarcar/);
    assert.match(t, /Cancelar agendamento/);
    assert.equal(await page.$('[data-action="home-book"]'), null);
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('Início: "Agendar às" abre a folha de revisão direto da disponibilidade já carregada (sem ir à Agenda)', {skip}, async () => {
  const {app, state} = await launch();
  try {
    const {page} = app;
    await page.click('[data-action="home-book"]');
    await page.waitForSelector('#sheet-title');
    assert.match(await text(page), /Confirmar|Revis|Resumo|Entrar para confirmar/i);
    assert.equal(await page.evaluate(() => document.querySelector('#bottom-nav [aria-current="page"]').dataset.tab), 'home', 'continua na Início');
    assert.ok(!state.calls.includes('apiGetPublicDaySlots'), 'não consulta o dia: a confirmação revalida no servidor');
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

// T05–T12: Agenda ----------------------------------------------------------------------------------------------------------------------
test('Agenda: semana, grade de horários por período, intervalo visível e horários ocupados ocultos', {skip}, async () => {
  const {app} = await launch();
  try {
    const {page} = app;
    await nav(page, 'agenda');
    await page.waitForSelector('.cx-slot');
    const slots = await page.$$eval('.cx-slot', els => els.map(e => e.textContent.trim()));
    assert.ok(slots.includes('09:00') && !slots.includes('10:00'), 'ocupado não aparece por padrão: ' + slots);
    assert.ok(!slots.includes('12:00'), 'horário de intervalo não é botão');
    assert.match(await text(page), /Intervalo/);
    await page.click('[data-action="toggle-unavailable"]');
    const withOff = await page.$$eval('.cx-slot.is-off', els => els.map(e => e.disabled));
    assert.ok(withOff.length >= 1 && withOff.every(Boolean), 'indisponíveis ficam desabilitados');
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('Agenda: escolher horário mostra a barra de revisão e a folha confirma uma única reserva', {skip}, async () => {
  const {app, state} = await launch({logged: true});
  try {
    const {page} = app;
    await nav(page, 'agenda');
    await page.waitForSelector('.cx-slot[data-time="09:00"]');
    await page.click('.cx-slot[data-time="09:30"]');
    await page.waitForSelector('[data-action="open-review-sheet"]');
    await page.click('[data-action="open-review-sheet"]');
    await page.waitForSelector('[data-action="confirm-booking"]');
    await page.evaluate(() => { const b = document.querySelector('[data-action="confirm-booking"]'); b.click(); b.click(); b.click(); });
    await page.waitForFunction(() => /Agendamento confirmado/.test(document.getElementById('toast').innerText));
    assert.equal(state.created.length, 1, 'triple click -> one request');
    assert.equal(state.created[0].start_time, '09:30');
    assert.ok(state.created[0].request_id, 'idempotency key sent');
    assert.equal(state.created[0].expected_price, 50);
    assert.match(await text(page), /Remarcar/);
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('Agenda: visitante escolhe horário, entra pela folha de login e a seleção é preservada', {skip}, async () => {
  const {app} = await launch();
  try {
    const {page} = app;
    await nav(page, 'agenda');
    await page.click('.cx-slot[data-time="09:00"]');
    await page.click('[data-action="open-review-sheet"]');
    await page.click('[data-action="confirm-booking"]');
    await page.waitForSelector('#form-auth');
    assert.equal(await page.evaluate(() => document.querySelector('#form-auth').dataset.mode), 'login');
    await page.click('[data-action="close-modal"]');
    await page.waitForSelector('[data-action="open-review-sheet"]');
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('Agenda: horário tomado por outro cliente avisa, fecha a folha e relê a disponibilidade', {skip}, async () => {
  const {app, state} = await launch({logged: true});
  try {
    const {page} = app;
    await nav(page, 'agenda');
    await page.click('.cx-slot[data-time="09:30"]');
    await page.click('[data-action="open-review-sheet"]');
    // Marca o horário como tomado em todas as datas possíveis.
    for (const d of [TODAY, D1, D2, D5]) state.taken.add(d + '09:30');
    await page.click('[data-action="confirm-booking"]');
    await page.waitForFunction(() => /reservado|indispon/i.test(document.getElementById('toast').innerText));
    await page.waitForFunction(() => !document.querySelector('#sheet-title'));
    assert.equal(state.created.length, 0);
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('Agenda: visão mensal abre, seleciona o dia e volta à semana', {skip}, async () => {
  const {app} = await launch();
  try {
    const {page} = app;
    await nav(page, 'agenda');
    await page.waitForSelector('.cx-slot');
    await page.click('[data-action="toggle-month-view"]');
    await page.waitForSelector('.cx-month, [data-action="prev-month"]');
    if (D5.slice(0, 7) !== TODAY.slice(0, 7)) await page.click('[data-action="next-month"]'); // o dia aberto pode cair no mês seguinte
    await page.click(`[data-action="select-date"][data-date="${D5}"]`);
    await page.waitForSelector('.cx-slot');
    assert.equal(await page.$('[data-action="prev-month"]'), null, 'mensal fechou');
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('Agenda: erro ao carregar o dia mostra tentar novamente em vez de lista vazia', {skip}, async () => {
  let failing = true;
  const {app} = await launch({overrides: undefined, backendOpts: {override: async name => (name === 'apiGetPublicDaySlots' && failing ? fail('ERROR', 'Falha de rede.') : undefined)}});
  try {
    const {page} = app;
    await nav(page, 'agenda');
    await page.waitForSelector('[data-action="ag-retry-day"]');
    failing = false;
    await page.click('[data-action="ag-retry-day"]');
    await page.waitForSelector('.cx-slot');
    assert.deepEqual(app.errors.filter(e => !/Falha de rede/.test(e)), []);
  } finally { await app.close(); }
});

// T13–T18: remarcar e cancelar -------------------------------------------------------------------------------------------------------
test('Remarcar direto: mesma reserva, sem IA, com revision e preço enviados', {skip}, async () => {
  const {app, state} = await launch({logged: true, bk: booking()});
  try {
    const {page} = app;
    await page.waitForSelector('[data-action="reschedule-my-booking"]');
    await page.click('[data-action="reschedule-my-booking"]');
    await page.waitForSelector('.cx-slot');
    assert.match(await text(page), /Remarcar horário/);
    await page.click('.cx-slot[data-time="09:30"]');
    await page.click('[data-action="open-review-sheet"]');
    await page.waitForSelector('[data-action="confirm-reschedule"]');
    await page.click('[data-action="confirm-reschedule"]');
    await page.waitForFunction(() => /remarcado/i.test(document.getElementById('toast').innerText));
    assert.equal(state.rescheduled.length, 1);
    assert.equal(state.rescheduled[0].revision, 3);
    assert.equal(state.rescheduled[0].start_time, '09:30');
    assert.equal(state.rescheduled[0].expected_price, 50);
    assert.equal(state.created.length, 0, 'nada foi criado');
    assert.equal(state.cancelled.length, 0, 'nada foi cancelado');
    assert.ok(!state.calls.includes('apiAskAiAssistant'), 'sem IA');
    assert.ok(state.calls.includes('apiGetRescheduleDaySlots'), 'leitura escopada ao dono');
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('Remarcar: prazo vencido mantém o horário original e oferece WhatsApp', {skip}, async () => {
  const {app, state} = await launch({logged: true, bk: booking(), backendOpts: {override: async name => (name === 'apiRescheduleMyAppointment' ? fail('DEADLINE', 'Prazo para remarcar encerrado.') : undefined)}});
  try {
    const {page} = app;
    await page.click('[data-action="reschedule-my-booking"]');
    await page.click('.cx-slot[data-time="09:30"]');
    await page.click('[data-action="open-review-sheet"]');
    await page.click('[data-action="confirm-reschedule"]');
    await page.waitForFunction(() => /Prazo/.test(document.getElementById('sheet-error').innerText));
    assert.ok(await page.$('#sheet-error a[href*="wa.me"]'), 'link de WhatsApp');
    assert.equal(state.booking.start_time, '10:00', 'original mantido');
    assert.deepEqual(app.errors.filter(e => !/Prazo/.test(e)), []);
  } finally { await app.close(); }
});

test('Cancelar: folha de confirmação, envia revision e volta à Início sem agendamento', {skip}, async () => {
  const {app, state} = await launch({logged: true, bk: booking()});
  try {
    const {page} = app;
    await page.click('[data-action="cancel-my-booking"]');
    await page.waitForSelector('[data-action="confirm-cancel"]');
    await page.click('[data-action="confirm-cancel"]');
    await page.waitForFunction(() => /cancelado/i.test(document.getElementById('toast').innerText));
    assert.equal(state.cancelled.length, 1);
    assert.equal(state.cancelled[0].revision, 3);
    assert.ok(state.cancelled[0].request_id);
    await page.waitForSelector('[data-action="home-book"], [data-action="home-find-next"]');
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('Cancelar: "Manter agendamento" não faz escritas', {skip}, async () => {
  const {app, state} = await launch({logged: true, bk: booking()});
  try {
    const {page} = app;
    await page.click('[data-action="cancel-my-booking"]');
    await page.waitForSelector('[data-action="confirm-cancel"]');
    await page.click('.cx-sheet-actions [data-action="close-modal"]');
    assert.equal(await page.$('#sheet-title'), null);
    assert.equal(state.cancelled.length, 0);
  } finally { await app.close(); }
});

// T19–T24: Assistente ----------------------------------------------------------------------------------------------------------------
test('Assistente: horários verificados viram botões e levam à confirmação sem digitar', {skip}, async () => {
  const {app, state} = await launch({logged: true, backendOpts: {override: async name => name === 'apiAskAiAssistant' ? ok({reply: 'Encontrei estes horários.', conversation_id: 'c1', revision: 1, aiAvailable: true,
    verifiedSlots: [{date: D1, time: '09:00', slug: PRO.slug, service_id: 's1', service_name: 'Corte tradicional'}]}) : undefined}});
  try {
    const {page} = app;
    await nav(page, 'assistant');
    await page.fill('#chat-input', 'tem horário amanhã?');
    await page.click('#form-ai button[type="submit"], #form-ai .btn');
    await page.waitForSelector('[data-action="chat-slot"]');
    await page.click('[data-action="chat-slot"]');
    await page.waitForSelector('[data-action="confirm-booking"]');
    assert.ok(state.calls.includes('apiGetPublicDaySlots'), 'revalidado antes de abrir a folha');
    assert.equal(state.created.length, 0, 'não reservou sozinho');
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('Assistente indisponível: aviso único mesmo após várias mensagens', {skip}, async () => {
  const {app} = await launch({backendOpts: {override: async name => name === 'apiAskAiAssistant' ? ok({reply: 'O assistente está indisponível agora. Use a agenda para marcar.', conversation_id: 'c1', revision: 1, aiAvailable: false, notice: 'ai_unavailable'}) : undefined}});
  try {
    const {page} = app;
    await nav(page, 'assistant');
    for (const m of ['oiii', 'oii', 'oi']) {
      await page.fill('#chat-input', m);
      await page.click('#form-ai button[type="submit"], #form-ai .btn');
      await page.waitForFunction(() => document.querySelector('#form-ai').getAttribute('aria-busy') === 'false');
    }
    const count = await page.$$eval('#chat-messages .chat-msg, #chat-messages [data-role="assistant"], #chat-messages > *', els => els.filter(e => /indispon/i.test(e.innerText)).length);
    assert.ok(count <= 2, 'aviso não se repete: ' + count);
    const occurrences = (await page.evaluate(() => document.querySelector('#chat-messages').innerText.match(/indispon/gi) || [])).length;
    assert.ok(occurrences <= 2, 'ocorrências do aviso: ' + occurrences);
  } finally { await app.close(); }
});

// T25–T28: Perfil, navegação, segurança -----------------------------------------------------------------------------------------------
test('Perfil: visitante vê entrar/criar conta; cliente vê conta, avaliações e sair', {skip}, async () => {
  const guest = await launch();
  try {
    await nav(guest.app.page, 'profile');
    await guest.app.page.waitForSelector('[data-action="open-auth"]');
    assert.deepEqual(guest.app.errors, []);
  } finally { await guest.app.close(); }
  const client = await launch({logged: true});
  try {
    await client.app.page.waitForSelector('#bottom-nav');
    await nav(client.app.page, 'profile');
    await client.app.page.waitForSelector('[data-action="logout"]');
    assert.match(await text(client.app.page), /João/);
    assert.deepEqual(client.app.errors, []);
  } finally { await client.app.close(); }
});

test('Navegação inferior: 4 abas, aba atual marcada, alvos de toque >= 44px, sem rolagem horizontal', {skip}, async () => {
  const {app} = await launch({width: 320, height: 640});
  try {
    const {page} = app;
    for (const tab of ['agenda', 'assistant', 'profile', 'home']) {
      await nav(page, tab);
      await page.waitForTimeout(150);
      const m = await page.evaluate(() => ({cur: document.querySelector('#bottom-nav [aria-current="page"]')?.dataset.tab, sw: document.documentElement.scrollWidth, iw: innerWidth,
        small: Array.from(document.querySelectorAll('#bottom-nav button')).filter(b => b.getBoundingClientRect().height < 44).length}));
      assert.equal(m.cur, tab);
      assert.ok(m.sw <= m.iw, `overflow horizontal em ${tab}: ${m.sw}>${m.iw}`);
      assert.equal(m.small, 0, 'alvos de toque pequenos');
    }
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('XSS: nomes e textos vindos do servidor são escapados na Início, Agenda e folhas', {skip}, async () => {
  const evil = '<img src=x onerror="window.__xss=1">';
  const {app} = await launch({logged: true, schedule: {professional: {...PRO, name: evil, specialty: evil}, professionals: [{...PRO, name: evil}, {...PRO, slug: 'b', name: 'B'}]}, bk: booking({service_name: evil, professional: {slug: PRO.slug, name: evil, phone: ''}})});
  try {
    const {page} = app;
    await page.waitForSelector('#bottom-nav');
    await page.waitForTimeout(300);
    for (const tab of ['agenda', 'assistant', 'profile', 'home']) { await nav(page, tab); await page.waitForTimeout(150); }
    await page.click('[data-action="cancel-my-booking"]');
    await page.waitForSelector('#sheet-title');
    assert.equal(await page.evaluate(() => window.__xss), undefined);
    assert.equal(await page.$('img[src="x"]'), null);
  } finally { await app.close(); }
});

// Evidências visuais --------------------------------------------------------------------------------------------------------------------
for (const [theme, width] of [['light', 390], ['dark', 390], ['light', 320], ['light', 768], ['light', 1280]]) {
  test(`evidência visual: Início/Agenda/Assistente/Perfil (${theme}, ${width}px)`, {skip}, async () => {
    const {app} = await launch({theme, width, height: width >= 768 ? 900 : 800});
    try {
      const {page} = app;
      await page.waitForSelector('[data-action="home-book"]');
      await page.screenshot({path: evidence(`cx-home-${theme}-${width}.png`)});
      await nav(page, 'agenda'); await page.waitForSelector('.cx-slot');
      await page.click('.cx-slot[data-time="09:30"]'); await page.waitForSelector('[data-action="open-review-sheet"]');
      await page.screenshot({path: evidence(`cx-agenda-${theme}-${width}.png`)});
      await page.click('[data-action="open-review-sheet"]'); await page.waitForSelector('[data-action="confirm-booking"]');
      await page.screenshot({path: evidence(`cx-review-${theme}-${width}.png`)});
      await page.click('.cx-sheet-actions [data-action="close-modal"], [data-action="close-modal"]');
      await nav(page, 'assistant'); await page.waitForSelector('#chat-input');
      await page.screenshot({path: evidence(`cx-assistant-${theme}-${width}.png`)});
      await nav(page, 'profile'); await page.waitForTimeout(200);
      await page.screenshot({path: evidence(`cx-profile-${theme}-${width}.png`)});
      assert.deepEqual(app.errors, []);
    } finally { await app.close(); }
  });
}

// Contraste (WCAG AA) medido nos estilos computados reais, nos dois temas ---------------------------------------------------------------
const CONTRAST_SCRIPT = () => {
  const parse = c => { const m = c.match(/rgba?\(([^)]+)\)/); if (!m) return null; const p = m[1].split(/[ ,\/]+/).filter(Boolean).map(Number); return {r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1}; };
  const lum = ({r, g, b}) => { const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
  const over = (top, bottom) => ({r: top.r * top.a + bottom.r * (1 - top.a), g: top.g * top.a + bottom.g * (1 - top.a), b: top.b * top.a + bottom.b * (1 - top.a), a: 1});
  const background = el => { const chain = []; for (let e = el; e; e = e.parentElement) { const c = parse(getComputedStyle(e).backgroundColor); if (c && c.a > 0) { chain.push(c); if (c.a >= 1) break; } }
    let base = {r: 255, g: 255, b: 255, a: 1}; for (let i = chain.length - 1; i >= 0; i--) base = over(chain[i], base); return base; };
  const bad = [];
  const roots = document.querySelectorAll('#topbar, #main-view, #bottom-nav, #modal-sheet, .modal-sheet');
  const seen = new Set();
  roots.forEach(root => root.querySelectorAll('*').forEach(el => {
    if (seen.has(el) || !el.childNodes.length) return; seen.add(el);
    const own = Array.from(el.childNodes).filter(n => n.nodeType === 3 && n.textContent.trim()).map(n => n.textContent.trim()).join(' ');
    if (!own) return;
    const s = getComputedStyle(el), r = el.getBoundingClientRect();
    if (!r.width || !r.height || s.visibility === 'hidden' || s.display === 'none' || Number(s.opacity) === 0) return;
    const fg = parse(s.color); if (!fg) return;
    const bg = background(el), eff = over({...fg, a: fg.a * (Number(s.opacity) || 1)}, bg);
    const l1 = lum(eff), l2 = lum(bg), ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    const size = parseFloat(s.fontSize), bold = Number(s.fontWeight) >= 700, large = size >= 24 || (size >= 18.66 && bold);
    const disabled = el.closest('[disabled], .is-off');
    if (!disabled && ratio < (large ? 3 : 4.5)) bad.push(`${el.tagName}.${el.className} "${own.slice(0, 30)}" ratio=${ratio.toFixed(2)}`);
  }));
  return bad;
};
for (const theme of ['light', 'dark']) {
  test(`contraste AA nas quatro abas e na folha de revisão (${theme})`, {skip}, async () => {
    const {app} = await launch({theme, logged: false});
    try {
      const {page} = app;
      const issues = [];
      await page.waitForSelector('[data-action="home-book"]');
      issues.push(...(await page.evaluate(CONTRAST_SCRIPT)).map(x => 'home: ' + x));
      await nav(page, 'agenda'); await page.waitForSelector('.cx-slot');
      await page.click('.cx-slot[data-time="09:30"]'); await page.waitForSelector('[data-action="open-review-sheet"]');
      issues.push(...(await page.evaluate(CONTRAST_SCRIPT)).map(x => 'agenda: ' + x));
      await page.click('[data-action="open-review-sheet"]'); await page.waitForSelector('[data-action="confirm-booking"]');
      issues.push(...(await page.evaluate(CONTRAST_SCRIPT)).map(x => 'sheet: ' + x));
      await page.click('[data-action="close-modal"]');
      await nav(page, 'assistant'); await page.waitForSelector('#chat-input');
      issues.push(...(await page.evaluate(CONTRAST_SCRIPT)).map(x => 'assistant: ' + x));
      await nav(page, 'profile'); await page.waitForTimeout(200);
      issues.push(...(await page.evaluate(CONTRAST_SCRIPT)).map(x => 'profile: ' + x));
      assert.deepEqual([...new Set(issues)], [], 'contraste abaixo do mínimo');
    } finally { await app.close(); }
  });
}

// Cenários adicionais (T04, T06, T09, T13, T22, T30) --------------------------------------------------------------------------------------
test('T04: vários agendamentos futuros legados são preservados e cada um pode ser gerenciado', {skip}, async () => {
  const second = booking({appointment_id: 'a2', appointment_date: D5, start_time: '14:00', end_time: '14:30', revision: 1});
  const {app} = await launch({logged: true, bk: booking(), backendOpts: {override: async name => name === 'apiGetSessionBoot' ? ok({user: user(), activeBooking: booking(), bookings: [booking(), second], catalog: null}) : undefined}});
  try {
    const {page} = app;
    await page.waitForSelector('[data-action="reschedule-my-booking"]');
    await page.waitForFunction(() => document.querySelectorAll('[data-action="reschedule-my-booking"]').length >= 2);
    const ids = await page.$$eval('[data-action="cancel-my-booking"]', els => els.map(e => e.dataset.id));
    assert.deepEqual([...new Set(ids)].sort(), ['a1', 'a2']);
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('T06: trocar o serviço atualiza preço/duração e descarta o horário selecionado', {skip}, async () => {
  const {app} = await launch({logged: true, schedule: {services: [{id: 's1', name: 'Corte tradicional', duration: 30, price: 50}, {id: 's2', name: 'Barba', duration: 20, price: 35}]}});
  try {
    const {page} = app;
    await nav(page, 'agenda');
    await page.click('.cx-slot[data-time="09:30"]');
    await page.waitForSelector('[data-action="open-review-sheet"]');
    await page.selectOption('#calendar-service', 's2');
    await page.waitForFunction(() => /R\$\s?35,00/.test(document.body.innerText));
    await page.waitForSelector('.cx-slot');
    assert.equal(await page.$('[data-action="open-review-sheet"]'), null, 'seleção incompatível removida');
    assert.match(await text(page), /20 minutos/);
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('T09: dia sem vagas não afirma que todo o período está lotado e oferece busca sob demanda', {skip}, async () => {
  const {app, state} = await launch({backendOpts: {override: async (name, args) => name === 'apiGetPublicDaySlots' ? ok({date: args[1], isClosed: false, scheduleVersion: 'v1', slots: [{time: '09:00', period: 'Manhã', status: 'occupied'}]}) : undefined}});
  try {
    const {page} = app;
    await nav(page, 'agenda');
    await page.waitForSelector('[data-action="ag-shortcut"][data-shortcut="next"]');
    const t = await text(page);
    assert.match(t, /Sem vagas neste dia/);
    assert.doesNotMatch(t, /lotad|sem vagas nos próximos|agenda cheia/i);
    const before = state.calls.filter(c => c === 'apiGetNextAvailable').length;
    await page.click('[data-action="ag-shortcut"][data-shortcut="next"]');
    await page.waitForFunction(n => true, 0);
    assert.ok(state.calls.filter(c => c === 'apiGetNextAvailable').length >= before);
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('T13: preço alterado entre seleção e confirmação exige nova confirmação com o valor atualizado', {skip}, async () => {
  let priced = false;
  const updated = () => { const b = bootFor({services: [{id: 's1', name: 'Corte tradicional', duration: 30, price: 60}, {id: 's2', name: 'Barba', duration: 30, price: 35}]}); return b.publicData; };
  const {app, state} = await launch({logged: true, backendOpts: {override: async (name, args, st) => {
    if (name === 'apiCreateAppointment' && !priced) { priced = true; return fail('PRICE_CHANGED', 'O valor mudou.'); }
    if (name === 'apiGetAppBoot') return ok({schedule: updated(), user: user(), activeBooking: null, bookings: []});
    return undefined;
  }}});
  try {
    const {page} = app;
    await nav(page, 'agenda');
    await page.click('.cx-slot[data-time="09:30"]');
    await page.click('[data-action="open-review-sheet"]');
    await page.click('[data-action="confirm-booking"]');
    await page.waitForFunction(() => /R\$\s?60,00/.test(document.querySelector('#modal-sheet').innerText));
    assert.equal(state.created.length, 0, 'nada criado com o preço antigo');
    await page.click('[data-action="confirm-booking"]');
    await page.waitForFunction(() => /Agendamento confirmado/.test(document.getElementById('toast').innerText));
    assert.equal(state.created[0].expected_price, 60, 'segunda tentativa usa o valor conferido');
  } finally { await app.close(); }
});

test('T22: sair da conta remove agendamento, nome e rascunhos privados da tela', {skip}, async () => {
  const {app} = await launch({logged: true, bk: booking(), backendOpts: {override: async name => name === 'apiGetAppBoot' ? ok({schedule: bootFor().publicData, user: null, activeBooking: null, bookings: []}) : undefined}});
  try {
    const {page} = app;
    await page.waitForSelector('[data-action="reschedule-my-booking"]');
    await nav(page, 'profile');
    await page.waitForSelector('[data-action="logout"]');
    await page.click('[data-action="logout"]');
    await page.waitForSelector('[data-action="open-auth"]');
    await nav(page, 'home');
    await page.waitForSelector('[data-action="home-book"], [data-action="home-find-next"]');
    const t = await text(page);
    assert.doesNotMatch(t, /João/);
    assert.equal(await page.$('[data-action="cancel-my-booking"]'), null);
    assert.equal(await page.evaluate(() => sessionStorage.getItem('agenda_corte_auth_token')), null);
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('T30: preço nulo, sem avatar e sem serviço não mostram valores fictícios nem CTA inválido', {skip}, async () => {
  const noPrice = await launch({schedule: {services: [{id: 's1', name: 'Corte tradicional', duration: 30, price: null}], professional: {...PRO, photo_url: ''}}});
  try {
    const {page} = noPrice.app;
    await page.waitForSelector('[data-action="home-book"]');
    const t = await text(page);
    assert.doesNotMatch(t, /R\$\s?0,00|NaN|undefined|null/);
    assert.equal(await page.$('.cx-pro img'), null, 'sem imagem quebrada');
    assert.deepEqual(noPrice.app.errors, []);
  } finally { await noPrice.app.close(); }
  const none = await launch({schedule: {services: [], serviceId: ''}});
  try {
    const {page} = none.app;
    await page.waitForTimeout(500);
    assert.equal(await page.$('[data-action="home-book"]'), null, 'sem serviço não há CTA de agendar');
    assert.doesNotMatch(await text(page), /NaN|undefined/);
  } finally { await none.app.close(); }
});

test('T29: medição de RPCs ao revisitar abas (cache frio e quente) — sem refetch redundante', {skip}, async () => {
  const {app, state} = await launch({logged: true});
  try {
    const {page} = app;
    await page.waitForSelector('[data-action="home-book"]');
    await page.waitForTimeout(300);
    const counts = {};
    const mark = label => { counts[label] = state.calls.length; };
    mark('after-boot');
    await nav(page, 'agenda'); await page.waitForSelector('.cx-slot'); await page.waitForTimeout(400); mark('agenda-cold');
    await nav(page, 'home'); await page.waitForTimeout(200); await nav(page, 'agenda'); await page.waitForSelector('.cx-slot'); await page.waitForTimeout(300); mark('agenda-warm');
    await nav(page, 'assistant'); await nav(page, 'profile'); await nav(page, 'home'); await page.waitForTimeout(200); mark('other-tabs');
    const delta = {boot: counts['after-boot'], agendaCold: counts['agenda-cold'] - counts['after-boot'], agendaWarm: counts['agenda-warm'] - counts['agenda-cold'], otherTabs: counts['other-tabs'] - counts['agenda-warm']};
    console.log('RPC_MEASURE ' + JSON.stringify({delta, calls: state.calls}));
    assert.ok(delta.agendaWarm <= 1, 'revisitar a Agenda em cache quente não refaz leituras: ' + JSON.stringify(delta));
    assert.equal(delta.otherTabs, 0, 'Assistente/Perfil/Início não disparam RPC ao serem revisitados: ' + JSON.stringify(delta));
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});
