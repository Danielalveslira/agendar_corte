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
      if (name === 'apiAdminDetail') return ok({user: root, contracts: [], payments: [], history: []});
      return ok({});
    }});
  try {
    const {page} = app;
    await page.waitForSelector('text=Visão geral', {timeout: 10000});
    await page.locator('[data-tab="accounts"]:visible').first().click();
    await page.waitForSelector('.sa-accounts-table');
    const rows = await page.$$eval('.sa-accounts-table tbody tr', list => list.map(tr => ({type: tr.querySelector('[data-label="Tipo"]').textContent.trim(), status: tr.querySelector('[data-label="Situação cadastral"]').textContent.trim()})));
    assert.match(rows[0].type, /^Superadmin/, 'a conta administrativa mostra o selo Superadmin (não "Cliente")');
    assert.equal(rows[1].type, 'Cliente');
    assert.doesNotMatch(rows.map(r => r.status).join(' '), /Pendente/i, 'nenhum "Cadastro pendente" para cliente/superadmin');
    assert.ok(await page.locator('select[name="role"] option[value="superadmin"]').count(), 'filtro de tipo inclui Superadmin');
    // detalhe
    await page.locator('.sa-menu-trigger:visible').first().click();
    await page.locator('button[data-action="detail"]:visible, [data-action="detail"]:visible').first().click();
    await page.waitForSelector('#sa-account-detail');
    const detail = await page.textContent('#sa-account-detail');
    assert.match(detail, /Superadmin/); assert.match(detail, /Segundo fator[\s\S]*Ativo/);
    const metrics = await page.$$eval('#sa-account-detail .sa-grid', list => list.map(n => n.textContent).join(' '));
    assert.doesNotMatch(metrics + ' ' + detail, /Pendente|Contratações|Pagamentos da plataforma|Publicação:/, 'sem estados comerciais para conta administrativa');
    assert.doesNotMatch(metrics, /Cadastro|Contratação|Pagamento/, 'sem métricas de cadastro/contratação/pagamento');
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
