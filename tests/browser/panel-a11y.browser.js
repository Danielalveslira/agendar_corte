// Acessibilidade do painel profissional (WCAG 2.2 AA como referência), medida nos estilos computados reais e no DOM.
// Automático: contraste de texto, nome acessível, rótulos de campos, ids duplicados, um único h1, alvos de toque, foco visível,
// diálogos (role, foco, Esc, retorno de foco), movimento reduzido. Não substitui teste manual com leitor de tela.
const test = require('node:test');
const assert = require('node:assert/strict');
const {open, ok, unavailableReason} = require('./harness');
const {publicBoot, adminBoot, proUser, appt} = require('./fixtures');

const skip = unavailableReason() || false;
const ANN = {unreadCount: 2, total: 3, featured: {id: 'an1', title: 'Novidades na Agenda de Cortes', summary: 'Agora ficou mais fácil.', type: 'important', published_at: '2026-12-14T10:00:00', read: false}};
const REVIEWS = {summary: {count: 5, average: 4.6, distribution: {1: 0, 2: 0, 3: 1, 4: 1, 5: 3}, categories: {technical: {average: 4.8, count: 5}, service: {average: 4.4, count: 5}}},
  items: [{id: 'r1', date: '2026-12-12', average: 5, service_name: 'Corte', comment: 'Excelente atendimento.'}], page: 1, total: 1, has_more: false};
const ANALYTICS = {filters: {period: 'month', start: '2026-12-01', end: '2026-12-31'}, metrics: {completed: 3, received: {value: 12000, count: 3}, ticket: 4000, weekday: [{day: 1, count: 2}]},
  series: [{label: '2026-12-01', received: 12000}, {label: '2026-12-02', received: 5000}], previousSeries: [], services: [{id: 's1', name: 'Corte', count: 3}], servicesTotal: 3,
  reputation: {count: 5, average: 4.6}, deltas: {received: 10}};
const AGENDA = {date: '2026-12-14', plan: null, appointments: [appt('a1', '09:00', '09:40', 'confirmed', {started: true}), appt('a2', '10:00', '10:40', 'completed', {payment: {amount: '50.00', method: 'pix', date: '2026-12-14'}, started: true}), appt('a3', '14:00', '14:40', 'scheduled')]};

async function openPanel({theme = 'light', width = 390} = {}) {
  const app = await open({template: 'Index', variables: {bootJson: JSON.stringify(publicBoot())}, viewport: {width, height: 844}, touch: width < 768, theme, session: {agenda_corte_auth_token: 'tok'},
    rpc: async name => {
      if (name === 'apiGetSessionBoot') return ok({user: proUser(), activeBooking: null, bookings: [], catalog: null});
      if (name === 'apiGetAdminBoot') return ok(adminBoot({announcements: ANN, support: {whatsapp_url: 'https://wa.me/5584999998888?text=Ola'}, advertising: {state: 'none', can_contract: true, whatsapp_url: 'https://wa.me/5584999998888?text=Ola', whatsapp_status: 'valid', campaign: null}, todayAgenda: AGENDA}));
      if (name === 'apiGetAdminDayAgenda') return ok(AGENDA);
      if (name === 'apiGetScheduleConfig') return ok(adminBoot().scheduleConfig);
      if (name === 'apiGetAnalytics') return ok(ANALYTICS);
      if (name === 'apiGetProfessionalReviews') return ok(REVIEWS);
      if (name === 'apiGetProfessionalAnnouncements') return ok({items: [{id: 'an1', title: 'Novidades', summary: 'x', type: 'important', published_at: '2026-12-14T10:00:00', read: false}], page: 1, totalPages: 1, total: 1, unreadCount: 1});
      if (name === 'apiGetEstablishment') return ok({members: [{user_id: 'p1', name: 'Ana Cortes', owner: true, visible: true}], visible: true, canInvite: true, canJoin: false});
      return ok(null);
    }});
  await app.page.click('text=Painel');
  await app.page.waitForSelector('.bottom-nav [data-tab="services"]');
  return app;
}
const MAIN = ['overview', 'agenda', 'services', 'analytics', 'more'];
async function go(page, name) {
  const via = name === 'blocks' || name === 'rules' ? 'hours' : null;
  if (via) await go(page, via);
  else if (!MAIN.includes(name)) await go(page, 'more');
  if (MAIN.includes(name)) await page.click('.bottom-nav [data-tab="' + name + '"]');
  else { const sel = name === 'announcements' ? '#admin-content [data-action="ann-list"]' : '#admin-content [data-tab="' + name + '"]'; await page.waitForSelector(sel); await page.click(sel); }
  await page.waitForTimeout(250);
}
const ROUTES = ['overview', 'agenda', 'services', 'analytics', 'reviews', 'more', 'hours', 'blocks', 'rules', 'team', 'advertising', 'tv', 'announcements', 'profile'];
async function goRoute(page, name) {
  if (name === 'reviews') { await go(page, 'analytics'); await page.waitForSelector('.analytics-reviews-link'); await page.click('.analytics-reviews-link'); await page.waitForTimeout(250); }
  else await go(page, name);
}

const {CONTRAST, STRUCTURE} = require('./a11y-shared');

for (const theme of ['light', 'dark']) {
  test(`a11y painel: contraste AA, nomes acessíveis, ids únicos e um h1 em todas as telas (${theme})`, {skip}, async () => {
    const app = await openPanel({theme});
    try {
      const {page} = app, issues = [];
      await page.waitForSelector('.bottom-nav [data-tab="services"]');
      for (const name of ROUTES) {
        try { await goRoute(page, name); } catch (e) { throw new Error('rota ' + name + ': ' + String(e.message).split('\n')[0]); }
        issues.push(...(await page.evaluate(CONTRAST)).map(x => name + ' contraste: ' + x));
        issues.push(...(await page.evaluate(STRUCTURE)).map(x => name + ' ' + x));
      }
      assert.deepEqual([...new Set(issues)], []);
    } finally { await app.close(); }
  });
}

test('a11y painel: folhas (detalhe, concluir, serviço, dia) em ambos os temas têm contraste e nomes', {skip}, async () => {
  for (const theme of ['light', 'dark']) {
    const app = await openPanel({theme});
    try {
      const {page} = app, issues = [];
      await go(page, 'agenda'); await page.waitForSelector('.pro-appt');
      await page.click('.pro-appt[data-id="a1"]'); await page.waitForSelector('[data-action="appt-complete"]');
      issues.push(...(await page.evaluate(CONTRAST)).map(x => 'detalhe: ' + x), ...(await page.evaluate(STRUCTURE)).map(x => 'detalhe ' + x));
      await page.click('[data-action="appt-complete"]'); await page.waitForSelector('#form-pro-complete');
      issues.push(...(await page.evaluate(CONTRAST)).map(x => 'concluir: ' + x), ...(await page.evaluate(STRUCTURE)).map(x => 'concluir ' + x));
      await page.keyboard.press('Escape'); await page.waitForSelector('#form-pro-complete', {state: 'detached'});
      await go(page, 'services'); await page.waitForSelector('[data-action="svc-open"]'); await page.click('[data-action="svc-open"]'); await page.waitForSelector('#form-pro-service');
      issues.push(...(await page.evaluate(CONTRAST)).map(x => 'serviço: ' + x), ...(await page.evaluate(STRUCTURE)).map(x => 'serviço ' + x));
      assert.deepEqual([...new Set(issues)].map(x => theme + ' ' + x), []);
    } finally { await app.close(); }
  }
});

test('a11y painel: alvos de toque >= 44px nos controles principais e >= 24px em todos (WCAG 2.5.8)', {skip}, async () => {
  const app = await openPanel({width: 360});
  try {
    const {page} = app, small = [];
    await page.waitForSelector('.bottom-nav [data-tab="services"]');
    for (const name of ['overview', 'agenda', 'services', 'more', 'hours']) {
      await go(page, name);
      small.push(...await page.evaluate(() => {
        const out = [], visible = el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden'; };
        document.querySelectorAll('.bottom-nav button, #main-view button, #main-view a.btn, #main-view .pro-row, #main-view input[type=checkbox], #main-view input[type=radio]').forEach(el => {
          if (!visible(el)) return;
          const r = el.getBoundingClientRect(), main = el.matches('.bottom-nav button, .pro-row, .btn, .pro-chip, .pro-back, .pro-row-hit, .pro-switch input');
          if (r.height < (main ? 44 : 24) - 0.5 || r.width < 24) out.push(el.tagName + '.' + el.className + ' ' + Math.round(r.width) + 'x' + Math.round(r.height));
        });
        return out;
      }));
    }
    assert.deepEqual([...new Set(small)], []);
  } finally { await app.close(); }
});

test('a11y painel: teclado — foco visível, diálogo com role/aria-modal, Esc fecha e o foco volta ao botão de origem', {skip}, async () => {
  const app = await openPanel({width: 1280});
  try {
    const {page} = app;
    await page.waitForSelector('.bottom-nav [data-tab="services"]');
    await go(page, 'agenda'); await page.waitForSelector('.pro-appt');
    await page.focus('.bottom-nav [data-tab="overview"]');
    await page.keyboard.press('Tab');
    const ring = await page.evaluate(() => { const s = getComputedStyle(document.activeElement); return {outline: s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0, shadow: s.boxShadow !== 'none'}; });
    assert.ok(ring.outline || ring.shadow, 'foco visível ao navegar por Tab');
    await page.focus('.pro-appt[data-id="a1"]');
    await page.keyboard.press('Enter');
    await page.waitForSelector('#modal-sheet [data-action="appt-complete"]');
    const dialog = await page.evaluate(() => { const d = document.getElementById('modal-backdrop'); return {role: d.getAttribute('role'), modal: d.getAttribute('aria-modal'), inside: document.getElementById('modal-sheet').contains(document.activeElement), title: !!document.getElementById('sheet-title')}; });
    assert.deepEqual(dialog, {role: 'dialog', modal: 'true', inside: true, title: true});
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.getElementById('modal-backdrop').classList.contains('hidden'));
    assert.equal(await page.evaluate(() => document.activeElement && document.activeElement.dataset && document.activeElement.dataset.id), 'a1', 'foco volta ao item que abriu o diálogo');
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('a11y painel: movimento reduzido desliga animações e o estado não depende só de cor', {skip}, async () => {
  const app = await openPanel();
  try {
    const {page} = app;
    await page.emulateMedia({reducedMotion: 'reduce'});
    await page.waitForSelector('.bottom-nav [data-tab="services"]');
    await go(page, 'agenda'); await page.waitForSelector('.pro-appt');
    const anim = await page.evaluate(() => Array.from(document.querySelectorAll('#main-view *')).filter(el => { const s = getComputedStyle(el); return s.animationName !== 'none' && parseFloat(s.animationDuration) > 0.05; }).length);
    assert.equal(anim, 0, 'sem animações com prefers-reduced-motion');
    const chips = await page.$$eval('.pro-appt .pro-appt-state', els => els.map(e => e.textContent.trim()));
    assert.ok(chips.length >= 3 && chips.every(Boolean), 'cada atendimento comunica o estado em texto, não só por cor');
    assert.equal(await page.evaluate(() => document.querySelector('.bottom-nav [aria-current="page"]') !== null), true, 'aba atual marcada por atributo, não só por cor');
  } finally { await app.close(); }
});
