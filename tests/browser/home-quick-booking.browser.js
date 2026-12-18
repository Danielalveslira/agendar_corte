/**
 * Início com reserva rápida (prompt de melhorias, §4/§5/§15/§16): dias da semana, só horários livres por período,
 * botão "Agendar às HH:mm", dois toques para reservar, rascunho preservado no login e revalidação no servidor.
 * Renderiza os templates reais; só google.script.run é simulado.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {open, ok, fail, unavailableReason} = require('./harness');
const {publicBoot, professional} = require('./fixtures');

const skip = unavailableReason() || false;
const evidence = name => path.join(__dirname, 'evidence', name);
const TZ = 'America/Sao_Paulo';
const TODAY = new Intl.DateTimeFormat('en-CA', {timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit'}).format(new Date());
const addDays = (date, n) => { const d = new Date(date + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const D1 = addDays(TODAY, 1), D2 = addDays(TODAY, 2), D3 = addDays(TODAY, 3);
const MAX = addDays(TODAY, 40);
const PRO = professional();
const client = {user_id: 'u1', role: 'client', name: 'João Silva', email: 'joao@example.com', phone: '84999990000'};

/** Janela rápida como o servidor a entrega: começa na primeira vaga (amanhã), 7 dias, só horários livres. */
function quickWindow(extra = {}) {
  const slots = ['09:00', '09:30', '11:00', '13:00', '14:30', '18:30', '19:00'];
  const days = [0, 1, 2, 3, 4, 5, 6].map(i => ({date: addDays(D1, i), slots: i === 1 ? [] : i === 2 ? ['15:00', '16:00'] : slots}));
  return {start: D1, days, serviceId: 's1', slug: PRO.slug, ...extra};
}
function bootFor(quick) {
  const b = publicBoot({today: TODAY, maxDate: MAX, selectedDate: D1, nextAvailable: {slug: PRO.slug, serviceId: 's1', date: D1, time: '09:00'}, quick: quick === undefined ? quickWindow() : quick});
  b.today = TODAY;
  return b;
}
const month = key => {
  const total = new Date(Number(key.slice(0, 4)), Number(key.slice(5, 7)), 0).getDate();
  const days = Array.from({length: total}, (_, i) => {
    const date = key + '-' + String(i + 1).padStart(2, '0');
    return {date, day: i + 1, weekday: 1, available: date >= TODAY && date <= MAX, closed: false, freeCount: 5, isPast: date < TODAY, isBeyondLimit: date > MAX};
  });
  return {monthKey: key, days, firstAvailableDate: days.find(d => d.available)?.date || null, scheduleVersion: 'v1', today: TODAY, maxDate: MAX};
};
const timeline = (date, taken = new Set()) => ({date, isClosed: false, scheduleVersion: 'v1', breakStart: '', breakEnd: '',
  slots: ['09:00', '09:30', '11:00', '13:00', '14:30', '15:00', '16:00', '18:30', '19:00'].map(t => ({time: t, endTime: t, period: t < '12:00' ? 'Manhã' : t < '18:00' ? 'Tarde' : 'Noite', status: taken.has(date + t) ? 'occupied' : 'available'}))});

function backend(opts = {}) {
  const state = {calls: [], taken: new Set(), created: [], booking: null, nextQuick: opts.nextQuick};
  const handler = async (name, args) => {
    state.calls.push(name);
    if (opts.override) { const out = await opts.override(name, args, state); if (out !== undefined) return out; }
    switch (name) {
      case 'apiGetSessionBoot': return ok({user: client, activeBooking: state.booking, bookings: state.booking ? [state.booking] : [], catalog: null});
      case 'apiGetAppBoot': return ok({schedule: bootFor().publicData, user: client, activeBooking: state.booking, bookings: state.booking ? [state.booking] : []});
      case 'apiLogin': return ok({authToken: 'tok.sig', user: client});
      case 'apiGetPublicDaySlots': return ok(timeline(args[1], state.taken));
      case 'apiGetMonthAvailability': return ok(month(args[1]));
      case 'apiGetNextAvailable': return ok(state.nextQuick === undefined ? {date: D1, time: '09:00', quick: quickWindow()} : state.nextQuick);
      case 'apiCreateAppointment': {
        const p = args[1];
        if (state.taken.has(p.date + p.start_time)) return fail('SLOT_TAKEN', 'Esse horário acabou de ser reservado.');
        const b = {appointment_id: 'new1', appointment_date: p.date, start_time: p.start_time, end_time: '10:00', status: 'scheduled', revision: 1,
          service_id: 's1', service_name: 'Corte tradicional', service_price: 50, professional: {slug: PRO.slug, name: PRO.name}};
        state.created.push(p); state.booking = b; return ok({booking: b});
      }
      default: return ok(null);
    }
  };
  return {state, handler};
}
async function launch({width = 390, height = 800, theme, logged = false, quick, backendOpts} = {}) {
  const be = backend(backendOpts);
  const app = await open({template: 'Index', variables: {bootJson: JSON.stringify(bootFor(quick))}, viewport: {width, height}, theme, touch: width < 768,
    session: logged ? {agenda_corte_auth_token: 'tok'} : undefined, rpc: be.handler});
  await app.page.waitForSelector('#bottom-nav [data-tab="home"]');
  return {app, ...be};
}
const text = page => page.evaluate(() => document.body.innerText);
const writes = calls => calls.filter(c => /^api(Create|Cancel|Reschedule)/.test(c));

test('QB1: Início mostra título, profissional com Trocar, serviço com Alterar, dias, horários por período e "Agendar às"', {skip}, async () => {
  const {app, state} = await launch();
  try {
    const {page} = app;
    await page.waitForSelector('[data-action="home-book"]');
    const t = await text(page);
    assert.match(t, /Agende seu corte/);
    assert.match(t, /Ana Cortes/);
    assert.match(t, /Trocar/);
    assert.match(t, /Alterar/);
    assert.match(t, /Calendário completo/);
    assert.match(t, /Prefere outro horário\?/);
    assert.equal(await page.$$eval('.cx-homeweek .cx-day', els => els.length), 7);
    assert.equal(await page.$$eval('.cx-homeweek .cx-day:disabled', els => els.length), 1, 'o dia sem vagas fica desabilitado');
    const heads = await page.$$eval('.cx-quick .cx-slot-head strong', els => els.map(e => e.textContent));
    assert.deepEqual(heads, ['Manhã', 'Tarde', 'Noite']);
    assert.equal(await page.$$eval('.cx-quick .cx-slot.is-off', els => els.length), 0, 'só horários livres');
    assert.equal((await page.textContent('[data-action="home-book"]')).trim(), 'Agendar às 09:00', 'recomenda o primeiro horário, sem agendar sozinho');
    assert.equal(writes(state.calls).length, 0);
    assert.ok(!state.calls.includes('apiGetNextAvailable'), 'a janela vem do bootstrap: nenhuma chamada extra');
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('QB2: trocar dia e horário é local (zero RPC) e o botão acompanha a escolha', {skip}, async () => {
  const {app, state} = await launch();
  try {
    const {page} = app;
    await page.waitForSelector('[data-action="home-book"]');
    const before = state.calls.length;
    await page.click('.cx-homeweek .cx-day[data-date="' + D3 + '"]');
    assert.equal((await page.textContent('[data-action="home-book"]')).trim(), 'Agendar às 15:00');
    await page.click('.cx-slot[data-time="16:00"]');
    assert.equal((await page.textContent('[data-action="home-book"]')).trim(), 'Agendar às 16:00');
    assert.equal(await page.getAttribute('.cx-slot[data-time="16:00"]', 'aria-pressed'), 'true');
    assert.equal(state.calls.length, before, 'sem chamadas de rede ao trocar dia/horário');
    assert.equal(await page.evaluate(() => document.activeElement && document.activeElement.dataset.time), '16:00', 'o foco continua no horário escolhido');
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('QB3: cliente logado reserva em dois toques, com uma escrita e sem novo bootstrap', {skip}, async () => {
  const {app, state} = await launch({logged: true});
  try {
    const {page} = app;
    await page.waitForSelector('[data-action="home-book"]');
    const before = state.calls.length;
    await page.click('.cx-slot[data-time="09:30"]');              // escolher (não conta como toque de reserva: a recomendação já existe)
    await page.click('[data-action="home-book"]');                // toque 1
    await page.waitForSelector('#sheet-title');
    assert.match(await text(page), /Revise seu agendamento/);
    assert.match(await text(page), /09:30/);
    assert.equal(state.calls.slice(before).filter(c => c !== 'apiGetSessionBoot').length, 0, 'a revisão abre da disponibilidade carregada, sem RPC');
    await page.click('[data-action="confirm-booking"]');          // toque 2
    await page.waitForSelector('.cx-next-cut');
    assert.equal(state.created.length, 1);
    assert.deepEqual({date: state.created[0].date, time: state.created[0].start_time}, {date: D1, time: '09:30'});
    assert.ok(state.created[0].request_id, 'idempotência: request_id enviado');
    assert.equal(writes(state.calls).length, 1, 'uma única RPC de escrita');
    assert.ok(!state.calls.slice(before).includes('apiGetAppBoot'), 'a confirmação usa a resposta do servidor, sem bootstrap completo');
    assert.match(await text(page), /Próximo corte/);
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('QB4: "Agendar às" com o botão do recomendado (sem escolher nada) já abre a revisão com o primeiro horário', {skip}, async () => {
  const {app} = await launch({logged: true});
  try {
    const {page} = app;
    await page.click('[data-action="home-book"]');
    await page.waitForSelector('#sheet-title');
    assert.match(await page.innerText('#sheet-title'), /Revise/);
    assert.match(await text(page), /09:00/);
    await page.click('[data-action="close-modal"]');
    await page.waitForSelector('[data-action="home-book"]');
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('QB5: visitante revisa, entra e o rascunho (dia, horário, serviço) é preservado até a confirmação', {skip}, async () => {
  const {app, state} = await launch();
  try {
    const {page} = app;
    await page.click('.cx-homeweek .cx-day[data-date="' + D3 + '"]');
    await page.click('.cx-slot[data-time="16:00"]');
    await page.click('[data-action="home-book"]');
    await page.waitForSelector('#sheet-title');
    assert.match(await text(page), /Entrar para confirmar/);
    await page.click('[data-action="confirm-booking"]');
    await page.waitForSelector('#form-auth[data-mode="login"]');
    await page.fill('#login-email', 'joao@example.com');
    await page.fill('#login-password', 'senhasegura123');
    const beforeLogin = state.calls.length;
    await page.click('#form-auth button[type="submit"]');
    await page.waitForSelector('#sheet-title');
    const afterLogin = state.calls.slice(beforeLogin);
    assert.equal(afterLogin.filter(n => n === 'apiGetSessionBoot').length, 1, 'uma única consulta privada após o login: ' + afterLogin);
    assert.equal(afterLogin.filter(n => /^apiGet(AppBoot|PublicCatalog|NextAvailable)$/.test(n)).length, 0, 'sem refazer catálogo, serviços ou próximo horário: ' + afterLogin);
    assert.ok(afterLogin.filter(n => n === 'apiGetPublicDaySlots').length <= 1, 'só a revalidação do horário escolhido (proteção contra SLOT_TAKEN): ' + afterLogin);
    assert.equal(afterLogin.filter(n => /ReviewOverview/.test(n)).length, 0, 'sem leitura duplicada de avaliações: ' + afterLogin);
    const t = await text(page);
    assert.match(t, /Revise seu agendamento/);
    assert.match(t, /16:00/);
    assert.equal(state.created.length, 0, 'logar não cria a reserva sozinho');
    await page.click('[data-action="confirm-booking"]');
    await page.waitForSelector('.cx-next-cut');
    assert.deepEqual({date: state.created[0].date, time: state.created[0].start_time}, {date: D3, time: '16:00'});
    assert.equal(state.created.length, 1);
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('QB6: horário tomado no servidor fecha a revisão, avisa e a Início relê a janela sem oferecer o horário', {skip}, async () => {
  const gone = {date: D1, time: '09:30', quick: quickWindow({days: quickWindow().days.map(d => ({...d, slots: d.slots.filter(t => t !== '09:30')}))})};
  const {app, state} = await launch({logged: true, backendOpts: {nextQuick: gone}});
  try {
    const {page} = app;
    state.taken.add(D1 + '09:30');
    await page.click('.cx-slot[data-time="09:30"]');
    await page.click('[data-action="home-book"]');
    await page.waitForSelector('#sheet-title');
    await page.click('[data-action="confirm-booking"]');
    await page.waitForFunction(() => /reservado/i.test(document.getElementById('toast').innerText));
    await page.waitForFunction(() => !document.querySelector('#sheet-title'));
    await page.waitForFunction(() => !document.querySelector('.cx-slot[data-time="09:30"]'));
    assert.equal(state.created.length, 0);
    assert.ok(state.calls.includes('apiGetNextAvailable'), 'releu a disponibilidade');
    assert.notEqual((await page.textContent('[data-action="home-book"]')).trim(), 'Agendar às 09:30');
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('QB7: horário que já passou hoje não é oferecido e boot sem "quick" usa só a primeira vaga conhecida', {skip}, async () => {
  const stale = quickWindow({start: TODAY, days: [{date: TODAY, slots: ['00:00', '00:01']}, {date: D1, slots: ['10:00']}]});
  const {app, state} = await launch({quick: stale});
  try {
    const {page} = app;
    await page.waitForSelector('[data-action="home-book"]');
    assert.equal((await page.textContent('[data-action="home-book"]')).trim(), 'Agendar às 10:00');
    assert.equal(await page.$$eval('.cx-homeweek .cx-day:disabled', els => els.length), 1, 'hoje ficou sem horários futuros');
    assert.equal(state.calls.includes('apiGetNextAvailable'), false);
  } finally { await app.close(); }
  const old = await launch({quick: null});
  try {
    await old.app.page.waitForSelector('[data-action="home-book"]');
    assert.equal(await old.app.page.$$eval('.cx-homeweek .cx-day', els => els.length), 1, 'servidor antigo: só a primeira vaga é conhecida');
    assert.equal(old.state.calls.filter(c => c === 'apiGetNextAvailable').length, 0);
  } finally { await old.app.close(); }
});

test('QB8: sem conexão a Início avisa e não permite confirmar; ao voltar a conexão libera', {skip}, async () => {
  const {app} = await launch({logged: true});
  try {
    const {page} = app;
    await page.waitForSelector('[data-action="home-book"]');
    await page.evaluate(() => { Object.defineProperty(navigator, 'onLine', {configurable: true, get: () => false}); window.dispatchEvent(new Event('offline')); });
    await page.waitForSelector('.cx-offline');
    assert.equal(await page.$eval('[data-action="home-book"]', el => el.disabled), true);
    await page.evaluate(() => { Object.defineProperty(navigator, 'onLine', {configurable: true, get: () => true}); window.dispatchEvent(new Event('online')); });
    await page.waitForFunction(() => !document.querySelector('.cx-offline') && !document.querySelector('[data-action="home-book"]').disabled);
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('QB9: trocar o serviço busca uma nova janela e descarta o horário escolhido', {skip}, async () => {
  const {app, state} = await launch({logged: true});
  try {
    const {page} = app;
    await page.waitForSelector('[data-action="home-book"]');
    await page.click('.cx-slot[data-time="11:00"]');
    await page.selectOption('#home-service', 's2');
    await page.waitForFunction(() => /Barba/.test(document.querySelector('.cx-svcrow').innerText));
    await page.waitForSelector('[data-action="home-book"]');
    assert.equal(state.calls.filter(c => c === 'apiGetNextAvailable').length, 1);
    assert.equal((await page.textContent('[data-action="home-book"]')).trim(), 'Agendar às 09:00', 'volta à recomendação do novo serviço');
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('QB10: nomes do servidor continuam escapados e nada de HTML vira marcação na Início', {skip}, async () => {
  const quick = quickWindow();
  const b = bootFor(quick);
  b.publicData.services[0].name = '<img src=x onerror="window.__xss=1">Corte';
  const be = backend();
  const app = await open({template: 'Index', variables: {bootJson: JSON.stringify(b)}, viewport: {width: 390, height: 800}, touch: true, rpc: be.handler});
  try {
    await app.page.waitForSelector('[data-action="home-book"]');
    assert.equal(await app.page.evaluate(() => window.__xss), undefined);
    assert.equal(await app.page.$('.cx-svcrow img'), null);
  } finally { await app.close(); }
});

// Larguras de celular e temas: sem rolagem horizontal, alvos ≥44px, botão principal 48–52px, campos ≥16px.
for (const theme of ['light', 'dark']) {
  for (const width of [320, 360, 390, 430]) {
    test(`QB-layout ${theme} ${width}px: sem rolagem horizontal, alvos de toque e fontes dentro do mínimo`, {skip}, async () => {
      const {app} = await launch({width, theme});
      try {
        const {page} = app;
        await page.waitForSelector('[data-action="home-book"]');
        await page.waitForTimeout(150);
        const r = await page.evaluate(() => {
          const rect = el => { const b = el.getBoundingClientRect(); return {w: b.width, h: b.height}; };
          const small = [...document.querySelectorAll('.cx-quick button, .cx-prorow button, .cx-svcrow select, .cx-ask button')].filter(el => { const b = el.getBoundingClientRect(); return b.width < 44 || b.height < 44; }).map(el => (el.dataset.action || el.id || el.className) + ' ' + Math.round(el.getBoundingClientRect().width) + 'x' + Math.round(el.getBoundingClientRect().height));
          const ctaEl = document.querySelector('[data-action="home-book"]');
          const cta = rect(ctaEl);
          const navTop = document.getElementById('bottom-nav').getBoundingClientRect().top;
          const ctaBottom = ctaEl.getBoundingClientRect().bottom;
          const visible = ctaBottom <= navTop + 1;
          const input = parseFloat(getComputedStyle(document.getElementById('home-ask')).fontSize);
          const select = parseFloat(getComputedStyle(document.getElementById('home-service')).fontSize);
          const tiny = [...document.querySelectorAll('.cx-quick *, .cx-prorow *, .cx-svcrow *')].filter(el => el.children.length === 0 && el.textContent.trim() && !el.closest('[aria-hidden="true"]') && parseFloat(getComputedStyle(el).fontSize) < 13.9).map(el => el.textContent.trim().slice(0, 20));
          return {visible, ctaBottom, navTop, vh: window.innerHeight, sy: window.scrollY, pos: getComputedStyle(ctaEl.parentElement).position, overflow: document.documentElement.scrollWidth - window.innerWidth, small, cta, input, select, tiny, blur: getComputedStyle(document.querySelector('.cx-quick')).backdropFilter};
        });
        assert.ok(r.visible, 'o botão principal fica visível acima da navegação, sem rolar: ' + JSON.stringify(r));
        assert.ok(r.overflow <= 0, 'rolagem horizontal: ' + r.overflow);
        assert.deepEqual(r.small, [], 'alvos menores que 44px');
        assert.ok(r.cta.h >= 48 && r.cta.h <= 52 + 0.5, 'altura do botão principal: ' + r.cta.h);
        assert.ok(r.input >= 16 && r.select >= 16, 'campos ≥16px: ' + r.input + '/' + r.select);
        assert.deepEqual(r.tiny, [], 'texto auxiliar abaixo de 14px');
        assert.ok(!r.blur || r.blur === 'none');
        if (width === 390 || width === 320) await page.screenshot({path: evidence(`home-quick-${theme}-${width}.png`)});
        assert.deepEqual(app.errors, []);
      } finally { await app.close(); }
    });
  }
}

/* ---------- Robustez (prompt de continuação, §8/§13): respostas atrasadas, troca de conta e backend antigo ---------- */
const nav = (page, tab) => page.locator('#bottom-nav [data-tab="' + tab + '"]').first().evaluate(el => el.click());
const sheetSlot = (time, label = 'Manhã') => ({time, endTime: time, period: label, status: 'available'});

test('RS1: trocar de dia rapidamente descarta a resposta atrasada do dia anterior', {skip}, async () => {
  const {app, state} = await launch({logged: true, backendOpts: {override: async (name, args, st) => {
    if (name !== 'apiGetPublicDaySlots' || !st.stale) return undefined;
    const date = args[1];
    if (date === st.stale.slow) { await new Promise(r => setTimeout(r, 900)); return ok({...timeline(date), slots: [sheetSlot('10:10')]}); }
    if (date === st.stale.fast) return ok({...timeline(date), slots: [sheetSlot('10:20')]});
    return undefined;
  }}});
  try {
    const {page} = app;
    await nav(page, 'agenda');
    await page.waitForSelector('.cx-slot');
    const dates = await page.$$eval('#week-strip .cx-day:not(:disabled)[aria-pressed="false"]', els => els.map(e => e.dataset.date));
    assert.ok(dates.length >= 2, 'há dois dias livres na semana: ' + dates);
    state.stale = {slow: dates[0], fast: dates[1]};
    await page.click('#week-strip .cx-day[data-date="' + dates[0] + '"]');
    await page.click('#week-strip .cx-day[data-date="' + dates[1] + '"]');
    await page.waitForSelector('.cx-slot[data-time="10:20"]');
    await page.waitForTimeout(1200);                                   // a resposta lenta do primeiro dia chega depois
    const slots = await page.$$eval('.cx-slot', els => els.map(e => e.dataset.time));
    assert.deepEqual(slots, ['10:20'], 'só os horários do último dia escolhido: ' + slots);
    assert.equal(await page.$eval('#week-strip .cx-day[aria-pressed="true"]', e => e.dataset.date), dates[1]);
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('RS2: trocar de conta não deixa dados da conta anterior (agendamento, nome, avaliações) na tela nem no storage', {skip}, async () => {
  const maria = {user_id: 'u2', role: 'client', name: 'Maria Souza', email: 'maria@example.com', phone: '84988880000'};
  const joaoBooking = {appointment_id: 'apt_joao', appointment_date: D2, start_time: '15:00', end_time: '15:30', status: 'scheduled', revision: 1, service_id: 's1',
    service_name: 'Corte do João', service_price: 50, professional: {slug: PRO.slug, name: PRO.name}};
  let current = 'joao';
  const {app, state} = await launch({logged: true, backendOpts: {override: async name => {
    if (name === 'apiGetSessionBoot') return current === 'joao' ? ok({user: client, activeBooking: joaoBooking, bookings: [joaoBooking], catalog: null, reviewSummary: {pending: 3, history: 1}})
      : ok({user: maria, activeBooking: null, bookings: [], catalog: null, reviewSummary: {pending: 0, history: 0}});
    if (name === 'apiLogin') { current = 'maria'; return ok({authToken: 'tok2.sig', user: maria}); }
    if (name === 'apiLogout') { current = 'visitante'; return ok({}); }
    if (name === 'apiGetAppBoot') return ok({schedule: bootFor().publicData, user: current === 'maria' ? maria : current === 'joao' ? client : null, activeBooking: null, bookings: []});
    return undefined;
  }}});
  try {
    const {page} = app;
    await page.waitForSelector('[data-action="reschedule-my-booking"]');
    assert.match(await text(page), /Corte do João/);
    await nav(page, 'profile');
    await page.waitForSelector('[data-action="logout"]');
    await page.click('[data-action="logout"]');
    await page.waitForSelector('[data-action="open-auth"]');
    await page.click('[data-action="open-auth"]');
    await page.waitForSelector('#form-auth[data-mode="login"]');
    await page.fill('#login-email', 'maria@example.com');
    await page.fill('#login-password', 'senhasegura123');
    await page.click('#form-auth button[type="submit"]');
    await page.waitForSelector('#form-auth', {state: 'detached'});
    await nav(page, 'home');
    await page.waitForSelector('[data-action="home-book"], [data-action="home-find-next"]');
    for (const tab of ['home', 'agenda', 'profile']) {
      await nav(page, tab); await page.waitForTimeout(150);
      const t = await text(page);
      assert.doesNotMatch(t, /João|Corte do João/, 'nada da conta anterior na aba ' + tab);
    }
    assert.equal(await page.$('[data-action="cancel-my-booking"]'), null);
    await nav(page, 'profile');
    assert.match(await text(page), /Maria/);
    const dump = await page.evaluate(() => JSON.stringify([Object.entries(localStorage), Object.entries(sessionStorage)]));
    assert.ok(!/João|apt_joao|joao@example/.test(dump), 'sem dados da conta anterior no storage: ' + dump.slice(0, 200));
    assert.equal(writes(state.calls).length, 0);
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('RS3: frontend novo com backend antigo (sem apiGetSessionBoot) ainda entra, pelo bootstrap completo', {skip}, async () => {
  const {app, state} = await launch({backendOpts: {override: async name => name === 'apiGetSessionBoot' ? fail('NOT_FOUND', 'Função não encontrada: apiGetSessionBoot') : undefined}});
  try {
    const {page} = app;
    await nav(page, 'profile');
    await page.waitForSelector('[data-action="open-auth"]');
    await page.click('[data-action="open-auth"]');
    await page.waitForSelector('#form-auth[data-mode="login"]');
    await page.fill('#login-email', 'joao@example.com');
    await page.fill('#login-password', 'senhasegura123');
    const before = state.calls.length;
    await page.click('#form-auth button[type="submit"]');
    await page.waitForSelector('#form-auth', {state: 'detached'});
    await page.waitForFunction(() => /Bem-vindo, João/.test(document.getElementById('toast').innerText));
    await nav(page, 'profile');
    await page.waitForSelector('[data-action="logout"]');
    const after = state.calls.slice(before);
    assert.ok(after.includes('apiGetSessionBoot') && after.includes('apiGetAppBoot'), 'tenta a consulta privada e, sem suporte, cai no bootstrap completo: ' + after);
    assert.match(await text(page), /João/);
    assert.deepEqual(app.errors.filter(e => !/NOT_FOUND|Função não encontrada/.test(e)), []);
  } finally { await app.close(); }
});
