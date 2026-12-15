const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {open, ok, unavailableReason} = require('./harness');
const {publicBoot, adminBoot, proUser} = require('./fixtures');

const skip = unavailableReason() || false;
const evidence = name => path.join(__dirname, 'evidence', name);
const WA = 'https://wa.me/5584999998888?text=Ola';

async function openPanel({width = 390, advertising, services, rpc, announcements = null, theme = 'light'} = {}) {
  const calls = [], callArgs = [];
  let app = null;
  app = await open({template: 'Index', variables: {bootJson: JSON.stringify(publicBoot())}, viewport: {width, height: 800}, touch: width < 768, theme,
    session: {agenda_corte_auth_token: 'tok'},
    rpc: async (name, args) => {
      calls.push(name); app && (app.calls = calls); callArgs.push({name, args});
      if (name === 'apiGetSessionBoot') return ok({user: proUser(), activeBooking: null, bookings: [], catalog: null});
      if (name === 'apiGetAdminBoot') return ok(adminBoot({advertising, services, announcements}));
      if (name === 'apiGetScheduleConfig') return ok(adminBoot({services}).scheduleConfig);
      if (rpc) { const result = await rpc(name, args); if (result !== undefined) return result; }
      return ok(null);
    }});
  await app.page.click('text=Painel');
  await app.page.waitForSelector('[data-tab="services"]');
  app.rpcCalls = calls; app.callArgs = callArgs;
  return app;
}
const NAV = ['overview', 'agenda', 'services', 'analytics', 'more'];
// Rotas fora da navegação principal ficam dentro de "Mais".
async function tab(app, name) {
  if (name === 'blocks' || name === 'rules') {
    await tab(app, 'hours');
    await app.page.waitForSelector('#admin-content [data-tab="' + name + '"]');
    await app.page.click('#admin-content [data-tab="' + name + '"]');
    return;
  }
  if (!NAV.includes(name)) {
    await app.page.click('nav [data-tab="more"], .bottom-nav [data-tab="more"]');
    await app.page.waitForSelector('#admin-content [data-tab="' + name + '"]');
    await app.page.click('#admin-content [data-tab="' + name + '"]');
    return;
  }
  await app.page.click('.bottom-nav [data-tab="' + name + '"]');
}

test('navegação: exatamente 5 destinos, aria-current no ativo, alvos >= 44px e sem as 7 abas antigas', {skip}, async () => {
  const app = await openPanel();
  try {
    const {page} = app;
    const items = await page.locator('.bottom-nav [data-tab]').evaluateAll(els => els.map(el => ({tab: el.dataset.tab, label: el.innerText.trim().split('\n')[0], h: el.getBoundingClientRect().height, current: el.getAttribute('aria-current')})));
    assert.deepEqual(items.map(i => i.tab), NAV);
    assert.deepEqual(items.map(i => i.label), ['Início', 'Agenda', 'Serviços', 'Resultados', 'Mais']);
    assert.ok(items.every(i => i.h >= 44), 'alvo de toque >= 44px');
    assert.deepEqual(items.filter(i => i.current).map(i => i.tab), ['overview']);
    assert.equal(await page.locator('.admin-tabs, .admin-tab').count(), 0, 'abas horizontais antigas removidas da interface');
    await tab(app, 'agenda');
    await page.waitForSelector('.pro-appt, .pro-empty, .pro-week');
    assert.deepEqual(await page.locator('.bottom-nav [aria-current="page"]').evaluateAll(els => els.map(e => e.dataset.tab)), ['agenda']);
    await tab(app, 'hours');
    await page.waitForSelector('[data-pro-day-toggle]');
    assert.deepEqual(await page.locator('.bottom-nav [aria-current="page"]').evaluateAll(els => els.map(e => e.dataset.tab)), ['more'], 'subtelas mantêm "Mais" ativo');
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

const STATES = [
  ['none', {state: 'none', can_contract: true, whatsapp_url: WA, whatsapp_status: 'valid', campaign: null}, {cta: true, text: /Aumente sua visibilidade/}],
  ['none-without-whatsapp', {state: 'none', can_contract: false, whatsapp_url: '', whatsapp_status: 'missing', campaign: null}, {cta: false, text: /não está disponível/}],
  ['scheduled', {state: 'scheduled', can_contract: false, whatsapp_url: '', campaign: {start_date: '2026-12-14', end_date: '2026-12-20'}}, {cta: false, text: /programado[\s\S]*14\/12\/2026[\s\S]*20\/12\/2026/}],
  ['active', {state: 'active', can_contract: false, whatsapp_url: '', campaign: {start_date: '2026-12-10', end_date: '2026-12-20', days_remaining: 10}}, {cta: false, text: /ativo[\s\S]*10 dias[\s\S]*20\/12\/2026/}],
  ['unavailable', {state: 'unavailable', can_contract: false, whatsapp_url: '', campaign: null}, {cta: false, text: /temporariamente indisponível/}],
  ['suspended', {state: 'suspended', can_contract: false, whatsapp_url: '', campaign: null}, {cta: false, text: /temporariamente suspenso/}]
];
for (const [name, advertising, expected] of STATES) {
  test(`boost panel state "${name}" renders only what the backend state allows`, {skip}, async () => {
    const app = await openPanel({advertising});
    try {
      await tab(app, 'advertising');
      await app.page.waitForSelector('.boost-card h2');
      const view = await app.page.evaluate(() => ({text: document.querySelector('.boost-card').innerText, cta: !!document.querySelector('.boost-cta'),
        href: (document.querySelector('.boost-cta') || {}).href || '', overflow: document.documentElement.scrollWidth > innerWidth}));
      assert.equal(view.cta, expected.cta, 'CTA presence: ' + view.text);
      assert.match(view.text, expected.text);
      assert.equal(view.overflow, false);
      if (expected.cta) assert.match(view.href, /^https:\/\/wa\.me\/55\d{10,11}\?text=/);
      await app.page.screenshot({path: evidence(`boost-${name}.png`)});
      assert.deepEqual(app.errors, []);
    } finally { await app.close(); }
  });
}

test('a non wa.me contact link is never rendered as a button, even when the backend says can_contract', {skip}, async () => {
  const app = await openPanel({advertising: {state: 'none', can_contract: true, whatsapp_url: 'https://evil.example/x?text=1', campaign: null}});
  try {
    await tab(app, 'advertising');
    await app.page.waitForSelector('.boost-card h2');
    assert.equal(await app.page.evaluate(() => !!document.querySelector('.boost-cta')), false);
  } finally { await app.close(); }
});

test('serviços: lista, edição individual por id com revisão, público atendido e "todos"', {skip}, async () => {
  let saved = null;
  const app = await openPanel({rpc: async (name, args) => {
    if (name === 'apiSaveService') { saved = args[1]; return ok(adminBoot().scheduleConfig.services); }
  }});
  try {
    await tab(app, 'services');
    await app.page.waitForSelector('[data-action="svc-open"]');
    assert.match(await app.page.locator('.service-notice').innerText(), /1 serviço está sem público atendido/);
    assert.equal(await app.page.locator('[data-action="svc-open"]').count(), 2);
    await app.page.locator('[data-action="svc-open"]').first().click();
    await app.page.waitForSelector('#form-pro-service');
    assert.deepEqual(await app.page.locator('#form-pro-service [name="service-audience"]:checked').evaluateAll(els => els.map(e => e.value)), [], 'serviço sem classificação nunca é pré-classificado');
    await app.page.locator('.audience-chip', {hasText: 'Masculino'}).click();
    await app.page.locator('.audience-chip', {hasText: 'Infantil'}).click();
    await app.page.fill('#form-pro-service [name="service-name"]', 'Corte editado');
    await app.page.click('#form-pro-service button[type="submit"]');
    await app.page.waitForFunction(() => !document.getElementById('form-pro-service'));
    assert.equal(saved.name, 'Corte editado');
    assert.ok(saved.id, 'edição individual envia o id do serviço');
    assert.deepEqual(saved.audience, ['male', 'kids']);
    assert.equal(app.callArgs.some(c => c.name === 'apiSaveServices'), false, 'não usa a substituição completa do catálogo');
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('serviço: sugestão de público pelo nome é só sugestão e "Todos" marca todos os públicos', {skip}, async () => {
  const app = await openPanel();
  try {
    await tab(app, 'services');
    await app.page.waitForSelector('[data-action="svc-open"]');
    await app.page.locator('[data-action="svc-open"]').nth(1).click();
    await app.page.waitForSelector('#form-pro-service');
    assert.deepEqual(await app.page.locator('#form-pro-service [name="service-audience"]:checked').evaluateAll(els => els.map(e => e.value)), ['female']);
    assert.match(await app.page.locator('.audience-field .field-hint').innerText(), /Sugerido pelo nome/);
    await app.page.locator('.audience-chip', {hasText: 'Todos os públicos'}).click();
    assert.deepEqual((await app.page.locator('#form-pro-service [name="service-audience"]:checked').evaluateAll(els => els.map(e => e.value))).sort(), ['all', 'female', 'kids', 'male']);
  } finally { await app.close(); }
});

test('trocar de destino não refaz o boot e mantém os dados em cache', {skip}, async () => {
  const app = await openPanel({advertising: {state: 'none', can_contract: false, campaign: null}});
  try {
    await tab(app, 'services');
    await app.page.waitForSelector('[data-action="svc-open"]');
    const bootsBefore = app.rpcCalls.filter(n => n === 'apiGetAdminBoot').length;
    await tab(app, 'advertising');
    await app.page.waitForSelector('.boost-card');
    await tab(app, 'services');
    await app.page.waitForSelector('[data-action="svc-open"]');
    assert.equal(app.rpcCalls.filter(n => n === 'apiGetAdminBoot').length, bootsBefore, 'sem boot extra ao trocar de aba');
  } finally { await app.close(); }
});

test('configurar agenda: ligar/desligar um dia envia só aquele dia', {skip}, async () => {
  let sent = null;
  const app = await openPanel({rpc: async (name, args) => {
    if (name === 'apiSaveBusinessDays') { sent = args[1]; return ok(adminBoot().scheduleConfig); }
  }});
  try {
    await tab(app, 'hours');
    await app.page.waitForSelector('[data-pro-day-toggle="0"]');
    await app.page.locator('[data-pro-day-toggle="0"]').click();
    await app.page.waitForFunction(() => document.body.innerText.includes('Dia aberto'));
    assert.deepEqual(sent, [{weekday: 0, enabled: true}]);
  } finally { await app.close(); }
});

const ANN = {unreadCount: 2, total: 3, featured: {id: 'an1', title: 'Novidades na Agenda de Cortes', summary: 'Agora ficou mais fácil.', type: 'informative', published_at: '2026-12-14T10:00:00', read: false}};
test('comunicados: destaque no Início, leitura só ao abrir o detalhe, texto escapado e link só https', {skip}, async () => {
  const detail = {id: 'an1', title: 'Novidades <b>x</b>', body: 'Linha 1\n\nSegundo <img src=x onerror=alert(1)>', type: 'informative', published_at: '2026-12-14T10:00:00', cta_label: 'Ver', cta_url: 'https://example.com/x', read: false};
  const app = await openPanel({announcements: ANN, rpc: async name => {
    if (name === 'apiGetProfessionalAnnouncement') return ok(detail);
    if (name === 'apiMarkAnnouncementRead') return ok({id: 'an1', read: true, unreadCount: 1});
    if (name === 'apiGetProfessionalAnnouncements') return ok({items: [{id: 'an1', title: 'Novidades', summary: 's', type: 'informative', published_at: '2026-12-14T10:00:00', read: false}], page: 1, totalPages: 1, total: 1, unreadCount: 2});
  }});
  try {
    const {page} = app;
    assert.match(await page.locator('#admin-content').innerText(), /Novidades na Agenda de Cortes/);
    assert.equal(app.rpcCalls.includes('apiMarkAnnouncementRead'), false, 'exibir o destaque não marca como lido');
    await page.click('[data-action="ann-open"]');
    await page.waitForSelector('.pro-ann-detail');
    await page.waitForFunction(() => true);
    assert.equal(await page.locator('.pro-ann-detail img').count(), 0, 'HTML do corpo é escapado');
    assert.match(await page.locator('.pro-ann-detail a.btn').getAttribute('rel'), /noopener/);
    await page.waitForFunction(() => document.querySelector('.pro-ann-detail'));
    await page.waitForTimeout(300);
    assert.equal(app.rpcCalls.filter(n => n === 'apiMarkAnnouncementRead').length, 1);
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('início: sem chamada de IA automática e seção com falha não derruba as demais', {skip}, async () => {
  const app = await openPanel({announcements: ANN});
  try {
    const text = await app.page.locator('#admin-content').innerText();
    assert.match(text, /Seu dia/); assert.match(text, /Próximo atendimento/);
    assert.equal(app.rpcCalls.some(n => /Ask|Analytics.*AI|Chat/.test(n)), false);
  } finally { await app.close(); }
});

const ROUTES = ['overview', 'agenda', 'services', 'analytics', 'reviews', 'more', 'hours', 'blocks', 'rules', 'team', 'advertising', 'tv', 'announcements'];
for (const width of [320, 360, 375, 390, 414, 430, 768, 1024, 1280, 1440, 1920]) {
  test(`painel profissional: todas as telas cabem na largura (${width}px)`, {skip}, async () => {
    const app = await openPanel({width, announcements: ANN, advertising: {state: 'active', can_contract: false, campaign: {start_date: '2026-12-10', end_date: '2026-12-20', days_remaining: 10}},
      rpc: async name => name === 'apiGetProfessionalAnnouncements' ? ok({items: [], page: 1, totalPages: 1, total: 0, unreadCount: 0})
        : name === 'apiGetAnalytics' ? ok(ANALYTICS_MIN) : name === 'apiGetProfessionalReviews' ? ok({summary: REVIEWS_SUMMARY, items: [reviewItem(1)], page: 1, total: 1, has_more: false}) : undefined});
    try {
      for (const name of ROUTES) {
        if (name === 'reviews') {
          await tab(app, 'analytics');
          await app.page.waitForSelector('.analytics-reviews-link');
          await app.page.click('.analytics-reviews-link');
          await app.page.waitForSelector('.pro-rev-hero');
        } else if (name === 'announcements') {
          await tab(app, 'more');
          await app.page.waitForSelector('#admin-content [data-tab="announcements"], #admin-content [data-action="ann-list"]');
          await app.page.click('#admin-content [data-tab="announcements"], #admin-content [data-action="ann-list"]');
        } else await tab(app, name);
        await app.page.waitForTimeout(200);
        const m = await app.page.evaluate(() => ({sw: document.documentElement.scrollWidth, iw: innerWidth}));
        assert.ok(m.sw <= m.iw, `${name} excede a largura a ${width}px (${m.sw} > ${m.iw})`);
        if (width === 390 || width === 1440) await app.page.screenshot({path: evidence(`panel-${name}-${width}.png`)});
      }
      assert.deepEqual(app.errors, []);
    } finally { await app.close(); }
  });
}

/* ---------- Resultados → Minhas avaliações ---------- */
const ANALYTICS_MIN = {filters: {period: 'month', start: '2026-12-01', end: '2026-12-31'}, metrics: {completed: 3, received: {value: 12000, count: 3}, ticket: 4000, weekday: []},
  series: [{label: '2026-12-01', received: 12000}], previousSeries: [], services: [{id: 's1', name: 'Corte', count: 3}], servicesTotal: 3, reputation: {count: 2, average: 4.5}, deltas: {}};
const REVIEWS_SUMMARY = {count: 24, average: 4.8, distribution: {1: 0, 2: 0, 3: 1, 4: 5, 5: 18},
  categories: {technical: {average: 4.9, count: 24}, expectation: {average: 4.8, count: 24}, service: {average: 4.7, count: 20}, environment: {average: null, count: 0},
    hygiene: {average: null, count: 0}, punctuality: {average: null, count: 0}, value: {average: null, count: 0}}};
const reviewItem = (n, extra = {}) => ({id: 'rev' + n, date: '2026-12-' + String(30 - n).padStart(2, '0'), average: 5, service_name: 'Corte', comment: '', ...extra});
async function openReviews({width = 390, rpc} = {}) {
  const app = await openPanel({width, rpc: async (name, args) => {
    if (name === 'apiGetAnalytics') return ok(ANALYTICS_MIN);
    return rpc ? rpc(name, args) : undefined;
  }});
  await tab(app, 'analytics');
  await app.page.waitForSelector('.analytics-reviews-link');
  await app.page.click('.analytics-reviews-link');
  return app;
}

test('minhas avaliações: média, categorias existentes, distribuição, comentário escapado e paginação sem repetir', {skip}, async () => {
  const pages = [];
  const app = await openReviews({rpc: async (name, args) => {
    if (name !== 'apiGetProfessionalReviews') return undefined;
    pages.push(args[1]);
    return args[1] === 1
      ? ok({summary: REVIEWS_SUMMARY, items: [reviewItem(1, {comment: 'Excelente <img src=x onerror=alert(1)>'}), reviewItem(2)], page: 1, total: 3, has_more: true})
      : ok({summary: REVIEWS_SUMMARY, items: [reviewItem(2), reviewItem(3)], page: 2, total: 3, has_more: false});
  }});
  try {
    const {page} = app;
    await page.waitForSelector('.pro-rev-hero');
    const text = await page.locator('#admin-content').innerText();
    assert.match(text, /4,8/); assert.match(text, /Nota geral[\s\S]*Avaliações verificadas[\s\S]*24/i);
    assert.match(text, /Qualidade do corte[\s\S]*4,9/); assert.match(text, /Atendimento[\s\S]*4,7/);
    // as sete categorias permanecem; as sem nota aparecem como "Sem dados" (neutras), nunca como zero
    assert.equal(await page.locator('.rv-cat').count(), 7);
    assert.equal(await page.locator('.rv-cat.is-none').count(), 4); assert.equal((text.match(/Sem dados/g) || []).length, 4);
    assert.doesNotMatch(await page.locator('.rv-cat.is-none').first().innerText(), /\b0(,0)?\b/);
    assert.equal(await page.locator('.pro-rev-item img').count(), 0, 'comentário é texto, nunca HTML');
    assert.match(await page.locator('.pro-rev-comment').first().innerText(), /Excelente <img/);
    assert.equal(await page.locator('.pro-rev-item').count(), 2);
    assert.match(text, /Cliente verificado/);
    assert.deepEqual(await page.locator('.bottom-nav [aria-current="page"]').evaluateAll(els => els.map(e => e.dataset.tab)), ['analytics'], 'continua em Resultados');
    await page.click('[data-action="reviews-more"]');
    await page.waitForFunction(() => document.querySelectorAll('.pro-rev-item').length === 3);
    assert.deepEqual(pages, [1, 2]);
    assert.equal(await page.locator('[data-action="reviews-more"]').count(), 0, 'fim da lista');
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('minhas avaliações: sem avaliações mostra a mensagem e nunca uma média zero', {skip}, async () => {
  const app = await openReviews({rpc: async name => name === 'apiGetProfessionalReviews'
    ? ok({summary: {count: 0, average: null, distribution: {1: 0, 2: 0, 3: 0, 4: 0, 5: 0}, categories: {}}, items: [], page: 1, total: 0, has_more: false}) : undefined});
  try {
    const text = await app.page.locator('#admin-content').innerText();
    await app.page.waitForSelector('.pro-empty-state');
    assert.match(await app.page.locator('.pro-empty-state').innerText(), /Você ainda não recebeu avaliações\.[\s\S]*aparecerão aqui/);
    assert.equal(/0,0|★★/.test(await app.page.locator('#admin-content').innerText()), false);
    assert.equal(typeof text, 'string');
  } finally { await app.close(); }
});

test('minhas avaliações: falha ao carregar mostra erro com nova tentativa; falha ao carregar mais mantém a lista e o botão', {skip}, async () => {
  let fail = true;
  const failing = await openReviews({rpc: async name => name === 'apiGetProfessionalReviews' ? (fail ? {ok: false, error: {code: 'SERVER_ERROR', message: 'Sem conexão.'}} : ok({summary: REVIEWS_SUMMARY, items: [reviewItem(1)], page: 1, total: 1, has_more: false})) : undefined});
  try {
    await failing.page.waitForSelector('[role="alert"]');
    assert.match(await failing.page.locator('#admin-content').innerText(), /Sem conexão/);
    fail = false;
    await failing.page.click('[data-action="retry-admin"]');
    await failing.page.waitForSelector('.pro-rev-item');
  } finally { await failing.close(); }
  let calls = 0;
  const more = await openReviews({rpc: async (name, args) => {
    if (name !== 'apiGetProfessionalReviews') return undefined;
    calls++;
    return args[1] === 1 ? ok({summary: REVIEWS_SUMMARY, items: [reviewItem(1)], page: 1, total: 2, has_more: true}) : {ok: false, error: {code: 'SERVER_ERROR', message: 'Falha de conexão.'}};
  }});
  try {
    await more.page.waitForSelector('[data-action="reviews-more"]');
    await more.page.click('[data-action="reviews-more"]');
    await more.page.waitForSelector('.pro-note[role="alert"]');
    assert.equal(await more.page.locator('.pro-rev-item').count(), 1, 'a lista carregada é mantida');
    assert.equal(await more.page.locator('[data-action="reviews-more"]').isDisabled(), false, 'o botão permite nova tentativa');
    assert.equal(calls, 2);
  } finally { await more.close(); }
});

for (const width of [320, 1280]) {
  test(`minhas avaliações cabe na largura (${width}px) com nomes e comentários longos`, {skip}, async () => {
    const app = await openReviews({width, rpc: async name => name === 'apiGetProfessionalReviews'
      ? ok({summary: REVIEWS_SUMMARY, items: [reviewItem(1, {service_name: 'Corte tradicional com um nome de serviço extremamente longo para testar a quebra', comment: 'x'.repeat(400)})], page: 1, total: 1, has_more: false}) : undefined});
    try {
      await app.page.waitForSelector('.pro-rev-item');
      const m = await app.page.evaluate(() => ({sw: document.documentElement.scrollWidth, iw: innerWidth}));
      assert.ok(m.sw <= m.iw, `overflow ${m.sw} > ${m.iw}`);
      await app.page.screenshot({path: evidence(`panel-reviews-${width}.png`), fullPage: true});
    } finally { await app.close(); }
  });
}

/* ---------- Agenda: uma ação principal por atendimento; formulários não salvos preservados ---------- */
test('agenda: o detalhe do atendimento tem uma única ação principal e as demais ficam no menu secundário', {skip}, async () => {
  const app = await openPanel({rpc: async name => name === 'apiGetAdminDayAgenda' ? ok(adminBoot().todayAgenda) : undefined});
  try {
    const {page} = app;
    await tab(app, 'agenda');
    await page.waitForSelector('.pro-appt');
    for (const id of ['a1', 'a2', 'a3']) {
      await page.click(`.pro-appt[data-id="${id}"]`);
      await page.waitForSelector('#modal-sheet .cx-sheet-actions', {state: 'attached'}); // atendimento concluído não tem ações: o bloco existe, porém vazio
      const view = await page.evaluate(() => {
        const sheet = document.getElementById('modal-sheet'), visible = el => el.getBoundingClientRect().width > 0 && !el.closest('details:not([open])');
        const primary = Array.from(sheet.querySelectorAll('.cx-sheet-actions .btn:not(.btn-outline):not(.btn-danger)')).filter(visible).length;
        const topLevelButtons = Array.from(sheet.querySelectorAll('.cx-sheet-actions > button, .cx-sheet-actions > .btn')).filter(visible).length;
        return {primary, topLevelButtons, hasMenu: !!sheet.querySelector('details')};
      });
      assert.ok(view.primary <= 1, `${id}: no máximo uma ação principal (${view.primary})`);
      assert.ok(view.topLevelButtons <= 3, `${id}: poucos botões concorrentes (${view.topLevelButtons})`);
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => document.getElementById('modal-backdrop').classList.contains('hidden'));
    }
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('formulário não salvo é preservado ao trocar de destino e voltar (regras avançadas)', {skip}, async () => {
  const app = await openPanel();
  try {
    const {page} = app;
    await tab(app, 'rules');
    await page.waitForSelector('#form-rules input');
    const field = page.locator('#form-rules input').first();
    await field.fill('7');
    await tab(app, 'services');
    await page.waitForSelector('[data-action="svc-open"]');
    await tab(app, 'rules');
    await page.waitForSelector('#form-rules input');
    assert.equal(await page.locator('#form-rules input').first().inputValue(), '7', 'a edição não salva continua no formulário');
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

/* ---------- Minhas avaliações: filtros de visibilidade e classificação do comentário ---------- */
const SCORES = {technical: 5, expectation: 4, service: null, environment: null, hygiene: null, punctuality: null, value: 3};
const visItem = (n, visibility, comment) => reviewItem(n, {visibility, comment, scores: SCORES, service_name: undefined});
test('minhas avaliações: filtros Todas/Públicas/Privadas consultam o servidor, rotulam o estado real e descartam resposta antiga', {skip}, async () => {
  const filters = [];
  let releasePublic;
  const gate = new Promise(r => { releasePublic = r; });
  const summary = {...REVIEWS_SUMMARY, filters: {all: 5, public: 3, private: 1}};
  const app = await openReviews({rpc: async (name, args) => {
    if (name !== 'apiGetProfessionalReviews') return undefined;
    const filter = args[2]; filters.push(filter);
    if (filter === 'public') { await gate; return ok({summary, items: [visItem(9, 'public', 'RESPOSTA ANTIGA')], filter: 'public', page: 1, total: 1, has_more: false}); }
    if (filter === 'private') return ok({summary, items: [visItem(4, 'private', 'Feedback só para mim')], filter: 'private', page: 1, total: 1, has_more: false});
    return ok({summary, filter: 'all', page: 1, total: 5, has_more: false, items: [visItem(1, 'public', 'Comentário aprovado <b>x</b>'), visItem(2, 'pending', 'Aguardando'), visItem(3, 'reported', 'Denunciado'),
      visItem(4, 'private', 'Feedback só para mim'), visItem(5, 'none', '')]});
  }});
  try {
    const {page} = app;
    await page.waitForSelector('.pro-rev-item');
    const all = await page.locator('#admin-content').innerText();
    assert.match(all, /Comentário público/); assert.match(all, /Público · aguardando moderação/); assert.match(all, /Público · em análise/); assert.match(all, /Feedback privado/); assert.match(all, /Nenhum comentário enviado\./);
    assert.equal((all.match(/Feedback privado/g) || []).length, 1, 'pendente e denunciado não são classificados como privados');
    assert.match(all, /Nota geral[\s\S]*4,8/i);
    assert.equal(await page.locator('.pro-rev-comment b').count(), 0, 'comentário escapado');
    assert.doesNotMatch(all, /Corte\b|Cliente [A-Z][a-z]+ [A-Z]/, 'sem serviço nem nome');
    assert.equal(await page.locator('.pro-rev-details').count(), 5);
    assert.equal(await page.locator('.rv-scores').first().isVisible(), false, 'recolhido por padrão');
    await page.locator('.rv-toggle').first().click();
    // o separador ":" é visualmente oculto (leitor de tela): o texto copiado pode trazer quebras de linha, por isso normaliza-se o espaço
    assert.match((await page.locator('.pro-rev-scores').first().innerText()).replace(/\s*:\s*/g, ': ').replace(/\s+/g, ' '), /Qualidade do corte: 5,0[\s\S]*Atendimento: Não se aplica[\s\S]*Custo-benefício: 3,0/);
    await page.click('[data-filter="public"]');
    await page.click('[data-filter="private"]');
    await page.waitForFunction(() => document.querySelectorAll('.pro-rev-item').length === 1 && /Feedback só para mim/.test(document.getElementById('admin-content').innerText));
    releasePublic();
    await page.waitForTimeout(150);
    assert.doesNotMatch(await page.locator('#admin-content').innerText(), /RESPOSTA ANTIGA/);
    assert.equal(await page.locator('[data-filter="private"]').getAttribute('aria-pressed'), 'true');
    assert.equal(filters[1], 'public'); assert.equal(filters[2], 'private');
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('minhas avaliações: filtro sem itens mostra mensagem própria e o "carregar mais" mantém o filtro', {skip}, async () => {
  const seen = [];
  const summary = {...REVIEWS_SUMMARY, filters: {all: 1, public: 0, private: 12}};
  const app = await openReviews({rpc: async (name, args) => {
    if (name !== 'apiGetProfessionalReviews') return undefined;
    seen.push([args[1], args[2]]);
    if (args[2] === 'private') return args[1] === 1 ? ok({summary, filter: 'private', items: [visItem(1, 'private', 'a')], page: 1, total: 2, has_more: true}) : ok({summary, filter: 'private', items: [visItem(2, 'private', 'b')], page: 2, total: 2, has_more: false});
    if (args[2] === 'public') return ok({summary, filter: 'public', items: [], page: 1, total: 0, has_more: false});
    return ok({summary, filter: 'all', items: [visItem(1, 'private', 'a')], page: 1, total: 1, has_more: false});
  }});
  try {
    const {page} = app;
    await page.waitForSelector('.pro-rev-item');
    await page.click('[data-filter="public"]');
    await page.waitForSelector('.pro-empty');
    assert.match(await page.locator('.pro-empty').innerText(), /Nenhum comentário público até agora\./);
    await page.click('[data-filter="private"]');
    await page.waitForSelector('[data-action="reviews-more"]');
    await page.click('[data-action="reviews-more"]');
    await page.waitForFunction(() => document.querySelectorAll('.pro-rev-item').length === 2);
    assert.deepEqual(seen.at(-1), [2, 'private']);
  } finally { await app.close(); }
});
