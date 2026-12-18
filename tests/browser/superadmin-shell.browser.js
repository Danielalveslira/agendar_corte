const test = require('node:test');
const assert = require('node:assert/strict');
const {open, ok, unavailableReason} = require('./harness');

const skip = unavailableReason() || false;
const OPEN = {template: 'SuperadminIndex', variables: {identityJson: '{"release_id":"local"}'}};
const SESSION = {agenda_superadmin_account: 'token', agenda_superadmin_session: 'admin'};
const OVERVIEW = {clients: 10, professionals: 5, published: 3, paying: 2, pending_approvals: 4, pending_reviews: 2, pending_payments: 1, pending_campaigns: 2, pending_operations: 0, monthly: [], pending_actions: []};

test('casca: contadores vêm de um único resumo, menu recolhível persiste, trilha e link direto por seção', {skip}, async () => {
  const calls = [];
  const app = await open({...OPEN, viewport: {width: 1280, height: 800}, session: SESSION,
    rpc: async name => { calls.push(name); if (name === 'apiAdminOverview') return ok(OVERVIEW); return ok({items: [], page: 1, pages: 1, total: 0}); }});
  try {
    const {page} = app;
    await page.waitForSelector('[data-badge="approvals"]:not([hidden])');
    assert.equal(await page.textContent('[data-badge="approvals"]'), '4');
    assert.equal(await page.textContent('[data-badge="advertising"]'), '3', 'pagamentos + campanhas pendentes');
    assert.equal(await page.textContent('[data-badge="reviews"]'), '2');
    assert.equal(await page.locator('[data-badge="audit"]:not([hidden])').count(), 0, 'sem pendência, sem contador');
    assert.equal(calls.filter(n => n === 'apiAdminOverview').length, 1, 'um pedido consolidado, nenhum por contador');
    assert.equal(await page.getAttribute('[data-badge="approvals"]', 'aria-label'), '4 pendente(s)');
    assert.match(await page.textContent('.sa-topbar-crumbs'), /Gestão da plataforma[\s\S]*Gestão[\s\S]*Visão geral/);
    const items = await page.$$eval('.sa-nav-label', list => list.map(el => el.textContent.trim()));
    assert.ok(items.includes('Usuários') && !items.includes('Contas'), 'Contas passa a se chamar Usuários');
    assert.deepEqual(items.length, 10);
    // navegação mantém o estado e atualiza a trilha e o endereço
    await page.locator('[data-tab="accounts"]:visible').first().click();
    assert.match(await page.textContent('.sa-topbar-crumbs'), /Usuários/);
    assert.ok(page.url().endsWith('#/usuarios'));
    const before = calls.length;
    await page.locator('[data-tab="overview"]:visible').first().click();
    await page.locator('[data-tab="accounts"]:visible').first().click();
    assert.equal(calls.length, before, 'voltar a uma seção com dados válidos não repete pedidos');
    // recolher o menu
    const wide = await page.$eval('.sa-sidebar', el => el.getBoundingClientRect().width);
    await page.click('[data-action="collapse-nav"]');
    const narrow = await page.$eval('.sa-sidebar', el => el.getBoundingClientRect().width);
    assert.ok(narrow < wide / 2, `menu recolhido (${wide} → ${narrow})`);
    assert.equal(await page.getAttribute('[data-action="collapse-nav"]', 'aria-pressed'), 'true');
    assert.equal(await page.evaluate(() => localStorage.getItem('agenda_sa_nav')), 'collapsed');
    assert.equal(await page.$eval('.sa-nav-item', el => el.getBoundingClientRect().height >= 44), true, 'alvos de 44px');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('casca: link direto abre a seção pedida e, no celular, o menu vira gaveta com fechamento', {skip}, async () => {
  const app = await open({...OPEN, viewport: {width: 390, height: 800}, touch: true, session: SESSION, hash: '#/audit',
    rpc: async name => name === 'apiAdminOverview' ? ok(OVERVIEW) : ok({items: [], page: 1, pages: 1, total: 0})});
  try {
    const {page} = app;
    await page.waitForSelector('[data-section="audit"]:not([hidden])', {timeout: 10000});
    const open1 = await page.evaluate(() => document.querySelector('.sa-shell').dataset.navOpen);
    assert.equal(open1, 'false');
    await page.click('[data-action="toggle-nav"]');
    assert.equal(await page.evaluate(() => document.querySelector('.sa-shell').dataset.navOpen), 'true');
    await page.waitForTimeout(400);
    const box = await page.$eval('.sa-sidebar', el => el.getBoundingClientRect());
    assert.ok(box.left >= 0 && box.width <= 390 * 0.9);
    await page.locator('[data-tab="reviews"]:visible').first().click();
    assert.equal(await page.evaluate(() => document.querySelector('.sa-shell').dataset.navOpen), 'false', 'escolher uma seção fecha a gaveta');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});
