const test = require('node:test');
const assert = require('node:assert/strict');
const {open, ok, unavailableReason} = require('./harness');

const skip = unavailableReason() || false;
const root = {user_id: 'root', name: 'Dono da Plataforma', email: 'dono@example.com', role: 'client', platform_role: 'superadmin', is_superadmin: true,
  two_factor_enabled: true, account_status: 'active', approval_status: 'not_applicable', financial_status: 'not_applicable', payment_status: 'not_applicable',
  created_at: '2026-01-01T10:00:00', city: 'Natal', state: 'RN'};
const client = {user_id: 'c1', name: 'Cliente Comum', email: 'cli@example.com', role: 'client', platform_role: '', is_superadmin: false, two_factor_enabled: null,
  account_status: 'active', approval_status: 'not_applicable', financial_status: 'not_applicable', payment_status: 'not_applicable', created_at: '2026-02-01T10:00:00'};

test('superadmin: selo próprio na lista, filtro "Superadmin" e detalhe sem Cadastro/Contratação pendentes', {skip}, async () => {
  const calls = [];
  const app = await open({template: 'SuperadminIndex', variables: {identityJson: '{"release_id":"local"}'}, viewport: {width: 1280, height: 800},
    session: {agenda_superadmin_account: 'token', agenda_superadmin_session: 'admin'},
    rpc: async (name, args) => {
      if (name === 'apiAdminOverview') return ok({});
      if (name === 'apiAdminAccounts') { calls.push(args); const f = args && args[args.length - 1] || {}; const items = f.role === 'superadmin' ? [root] : [root, client]; return ok({items, page: 1, pages: 1, total: items.length}); }
      if (name === 'apiAdminUserSummary') return ok({user: root, summary: {appointments: {professional: {total: 0, future: 0, completed: 0, cancelled: 0, no_show: 0, completed_30d: 0}, client: {total: 0, future: 0, completed: 0, cancelled: 0, no_show: 0}}, reviews_made: 0, reputation: null, subscription: null, email_verified: true}, flags: [], sections: ['summary', 'registration', 'security', 'history'], protected: true, public_link: ''});
      return ok({});
    }});
  try {
    const {page} = app;
    await page.waitForSelector('text=Visão geral', {timeout: 10000});
    await page.locator('[data-tab="accounts"]:visible').first().click();
    await page.waitForSelector('.sa-users-table');
    const rows = await page.$$eval('.sa-users-table tbody tr', list => list.map(tr => ({type: tr.querySelector('[data-label="Tipo"]').textContent.trim(), status: tr.querySelector('[data-label="Situação"]').textContent.trim()})));
    assert.match(rows[0].type, /^Superadmin/, 'a conta administrativa mostra o selo Superadmin (não "Cliente")');
    assert.equal(rows[1].type, 'Cliente');
    assert.doesNotMatch(rows.map(r => r.status).join(' '), /Pendente/i, 'nenhum "Cadastro pendente" para cliente/superadmin');
    assert.ok(await page.locator('select[name="role"] option[value="superadmin"]').count(), 'filtro de tipo inclui Superadmin');
    // Central Individual
    await page.locator('[data-action="u-open"]').first().click();
    await page.waitForSelector('.sa-center-head');
    const detail = await page.textContent('[data-section="accounts"]');
    assert.match(detail, /Superadmin/); assert.match(detail, /Segundo fator: ativo/);
    assert.match(detail, /Conta administrativa protegida/);
    assert.equal(await page.locator('.sa-center-head [data-action="account-operation"]').count(), 0, 'conta protegida não oferece operações');
    assert.doesNotMatch(detail, /Pendente|Contratações|Pagamentos da plataforma|Publicação:/, 'sem estados comerciais para conta administrativa');
    assert.equal(await page.locator('[data-action="u-tab"][data-section="finance"]').count(), 0, 'sem seção financeira para conta que não é profissional');
    await page.screenshot({path: require('node:path').join(__dirname, 'evidence', 'superadmin-identity-1280.png')});
  } finally { await app.close(); }
});

test('superadmin: sair revoga a sessão administrativa E a da conta; falha de rede não afirma que saiu', {skip}, async () => {
  const log = [];
  let network = false;
  const app = await open({template: 'SuperadminIndex', variables: {identityJson: '{"release_id":"local"}'}, viewport: {width: 1280, height: 800},
    session: {agenda_superadmin_account: 'token', agenda_superadmin_session: 'admin'},
    rpc: async (name) => {
      if (name === 'apiAdminLogout' || name === 'apiLogout') { log.push(name + (network ? ':falha' : ':ok')); if (network) throw new Error('rede'); return ok({logged_out: true}); }
      return ok({});
    }});
  try {
    const {page} = app;
    await page.waitForSelector('text=Visão geral', {timeout: 10000});
    await page.locator('[data-tab="settings"]:visible').first().click();
    const logout = page.locator('button[data-action="logout"]:visible').first();
    await logout.waitFor();
    await page.waitForTimeout(1200);   // deixa a aba terminar de carregar (ela limpa o aviso da seção ao concluir)
    network = true;
    await logout.click();
    await page.waitForSelector('.sa-section-status.error:not([hidden])', {timeout: 10000});
    assert.match(await page.textContent('.sa-section-status.error:not([hidden])'), /continua conectado/);
    assert.equal(await page.locator('#sa-main').isVisible(), true, 'continua dentro da administração (nada foi apagado sem confirmação)');
    network = false; log.length = 0;
    await page.locator('button[data-action="logout"]:visible').first().click();
    await page.waitForSelector('#sa-main', {state: 'hidden', timeout: 10000}).catch(() => {});
    assert.deepEqual(log, ['apiAdminLogout:ok', 'apiLogout:ok'], 'revoga separadamente a sessão administrativa e a da conta');
  } finally { await app.close(); }
});
