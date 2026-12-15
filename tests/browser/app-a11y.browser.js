// Regressão de acessibilidade das telas do cliente e do superadmin (contraste AA, nomes acessíveis, ids únicos, rolagem horizontal).
// Mesmas verificações do painel profissional (a11y-shared.js). Automático e emulado: não substitui leitor de tela nem aparelhos reais.
const test = require('node:test');
const assert = require('node:assert/strict');
const {open, ok, unavailableReason} = require('./harness');
const {publicBoot} = require('./fixtures');
const {CONTRAST, STRUCTURE} = require('./a11y-shared');

const skip = unavailableReason() || false;
const clientUser = {user_id: 'u1', role: 'client', name: 'João Silva', email: 'joao@example.com', phone: '84999990000'};

async function openClient({theme, width, logged}) {
  return open({template: 'Index', variables: {bootJson: JSON.stringify(publicBoot())}, viewport: {width, height: 800}, theme, touch: width < 768,
    session: logged ? {agenda_corte_auth_token: 'tok'} : undefined,
    rpc: async name => name === 'apiGetSessionBoot' ? ok({user: clientUser, activeBooking: null, bookings: [], catalog: null}) : ok(null)});
}

for (const theme of ['light', 'dark']) {
  for (const width of [360, 1024]) {
    test(`a11y cliente: telas Início/Agenda/Assistente/Perfil sem violações automáticas (${width}px, ${theme})`, {skip}, async () => {
      for (const logged of [false, true]) {
        const app = await openClient({theme, width, logged});
        try {
          const {page} = app, issues = [];
          await page.waitForSelector('#bottom-nav [data-tab="home"], #bottom-nav [data-tab="profile"]');
          for (const tab of ['home', 'agenda', 'assistant', 'profile']) {
            const button = page.locator(`#bottom-nav [data-tab="${tab}"]:visible`).first();
            if (await button.count()) { await button.click(); await page.waitForTimeout(250); }
            issues.push(...(await page.evaluate(CONTRAST)).map(x => `${logged ? 'logado' : 'visitante'}/${tab} contraste: ${x}`));
            issues.push(...(await page.evaluate(STRUCTURE)).filter(x => !/^h1 visíveis: [01]$/.test(x)).map(x => `${logged ? 'logado' : 'visitante'}/${tab} ${x}`));
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${tab}: rolagem horizontal`);
          }
          assert.deepEqual([...new Set(issues)], []);
          assert.deepEqual(app.errors, []);
        } finally { await app.close(); }
      }
    });
  }
}

const professional = {user_id: 'u1', name: 'Ana Souza', email: 'ana@example.com', role: 'professional', account_status: 'active',
  approval_status: 'pending', financial_status: 'pending', created_at: '2026-12-01T10:00:00', city: 'Natal', state: 'RN'};
const SA_TABS = ['overview', 'approvals', 'accounts', 'finance', 'advertising', 'reviews', 'insights', 'settings', 'audit'];
for (const theme of ['light', 'dark']) {
  test(`a11y superadmin: todas as seções sem violações automáticas de contraste/nomes/ids (${theme})`, {skip}, async () => {
    const app = await open({template: 'SuperadminIndex', variables: {identityJson: '{"release_id":"local"}'}, theme, viewport: {width: 1280, height: 800},
      session: {agenda_superadmin_account: 't', agenda_superadmin_session: 'a'},
      rpc: async name => name === 'apiAdminAccounts' ? ok({items: [professional], page: 1, pages: 1, total: 1, queue_counts: {}}) : ok({items: [], page: 1, pages: 1, total: 0})});
    try {
      const {page} = app, issues = [];
      await page.waitForSelector('text=Visão geral');
      for (const tab of SA_TABS) {
        await page.locator(`[data-tab="${tab}"]:visible`).first().click();
        await page.waitForTimeout(300);
        issues.push(...(await page.evaluate(CONTRAST, '.sa-content *, .sa-nav *, .sa-topbar *')).map(x => `${tab} contraste: ${x}`));
        issues.push(...(await page.evaluate(STRUCTURE, {roots: '.sa-content, .sa-nav', main: '.sa-content'})).filter(x => !/^h1 visíveis: [01]$/.test(x)).map(x => `${tab} ${x}`));
      }
      assert.deepEqual([...new Set(issues)], []);
      assert.deepEqual(app.errors, []);
    } finally { await app.close(); }
  });
}
