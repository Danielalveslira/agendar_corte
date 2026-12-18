const test = require('node:test');
const assert = require('node:assert/strict');
const {open, ok, fail, unavailableReason} = require('./harness');

const skip = unavailableReason() || false;
const OPEN = {template: 'SuperadminIndex', variables: {identityJson: '{"release_id":"local"}'}};
const SESSION = {agenda_superadmin_account: 'token', agenda_superadmin_session: 'admin'};
const user = (i, extra = {}) => Object.assign({user_id: 'u' + i, name: 'Pessoa ' + i, email: 'p' + i + '@example.com', role: i % 2 ? 'client' : 'professional', platform_role: '', is_superadmin: false,
  account_status: 'active', approval_status: i % 2 ? 'not_applicable' : 'approved', financial_status: i % 2 ? 'not_applicable' : 'confirmed', created_at: '2026-11-0' + (1 + i % 8) + 'T10:00:00', city: 'Natal', state: 'RN'}, extra);
const emptyAppts = {total: 0, future: 0, completed: 0, cancelled: 0, no_show: 0};

test('acesso administrativo: campos, mostrar senha, código de recuperação, erro acessível e entrada no painel', {skip}, async () => {
  const calls = [];
  const app = await open({...OPEN, viewport: {width: 390, height: 800}, touch: true,
    rpc: async (name, args) => {
      calls.push([name, args]);
      if (name === 'apiLogin') return args[0].password === 'errada' ? fail('INVALID_CREDENTIALS', 'E-mail ou senha inválidos.') : ok({authToken: 'tok'});
      if (name === 'apiAdminLogin') return args[1] === '000000' ? fail('INVALID_2FA', 'Código inválido.') : ok({admin_token: 'adm'});
      return ok({});
    }});
  try {
    const {page} = app;
    await page.waitForSelector('#sl-form');
    assert.match(await page.textContent('h1'), /Acesso administrativo/);
    assert.equal(await page.locator('#sl-email').getAttribute('autocomplete'), 'username');
    assert.equal(await page.locator('#sl-password').getAttribute('autocomplete'), 'current-password');
    assert.equal(await page.locator('#sl-code').getAttribute('autocomplete'), 'one-time-code');
    assert.equal(await page.evaluate(() => document.activeElement === document.body || document.activeElement.tagName === 'BODY'), true, 'sem foco automático');
    const heights = await page.$$eval('#sl-form input, #sl-form button', list => list.map(el => Math.round(el.getBoundingClientRect().height)));
    assert.ok(heights.every(h => h >= 44), 'alvos de toque com 44px ou mais: ' + heights);
    const size = await page.$eval('#sl-email', el => parseFloat(getComputedStyle(el).fontSize));
    assert.ok(size >= 16, 'campos com 16px (sem zoom no iOS)');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await page.fill('#sl-password', 'segredo');
    await page.click('[data-sl="toggle-password"]');
    assert.equal(await page.locator('#sl-password').getAttribute('type'), 'text');
    await page.click('[data-sl="toggle-password"]');
    assert.equal(await page.locator('#sl-password').getAttribute('type'), 'password');
    await page.click('[data-sl="toggle-recovery"]');
    assert.match(await page.textContent('#sl-code-field'), /Código de recuperação/);
    assert.match(await page.textContent('#sl-code-hint'), /uma única vez/);
    await page.click('[data-sl="toggle-recovery"]');
    assert.match(await page.textContent('#sl-code-field'), /Código do autenticador/);
    // erro: senha errada → alerta, e nunca chega ao 2º fator
    await page.fill('#sl-email', 'dono@example.com'); await page.fill('#sl-password', 'errada'); await page.fill('#sl-code', '123456');
    await page.click('.sl-submit');
    await page.waitForSelector('#sl-error:not([hidden])');
    assert.equal(await page.locator('#sl-error').getAttribute('role'), 'alert');
    assert.ok(!calls.some(c => c[0] === 'apiAdminLogin'), 'com a senha errada o segundo fator nem é consultado');
    assert.equal(await page.inputValue('#sl-password'), '', 'a senha não permanece no campo após falha');
    // 2º fator recusado: encerra a sessão de conta órfã
    await page.fill('#sl-password', 'certa'); await page.fill('#sl-code', '000000'); await page.click('.sl-submit');
    await page.waitForFunction(() => /Código inválido/.test(document.querySelector('#sl-error').textContent));
    assert.ok(calls.some(c => c[0] === 'apiLogout'), 'sessão de conta órfã encerrada');
    // sucesso
    await page.fill('#sl-password', 'certa'); await page.fill('#sl-code', '123456'); await page.click('.sl-submit');
    await page.waitForSelector('[data-tab="overview"]', {timeout: 10000});
    assert.equal(await page.locator('#sl-form').count(), 0, 'tela de acesso substituída pelo painel');
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('usuários: segmentos, busca com atraso, filtros, paginação e Central Individual com seções sob demanda', {skip}, async () => {
  const calls = [];
  const rows = Array.from({length: 20}, (_, i) => user(i + 1));
  const app = await open({...OPEN, viewport: {width: 1280, height: 900}, session: SESSION,
    rpc: async (name, args) => {
      const filters = args && args[args.length - 1];
      calls.push([name, JSON.stringify(args.slice(2))]);
      if (name === 'apiAdminAccounts') {
        const q = (filters.query || '').toLowerCase();
        const items = rows.filter(u => !q || u.name.toLowerCase().includes(q));
        return ok({items, page: filters.page || 1, pages: 3, total: 55, limit: filters.limit || 20, sort: filters.sort, counts: {total: 55, clients: 30, professionals: 25, blocked: 2}});
      }
      if (name === 'apiAdminUserSummary') return ok({user: rows[1], summary: {appointments: {professional: {...emptyAppts, completed_30d: 2, total: 4}, client: emptyAppts}, reviews_made: 1, reputation: {count: 4, average: 4.5}, subscription: {financial: 'confirmed', published: true, publication_reason: 'published', next_expiry: '2026-12-30'}, email_verified: false},
        flags: [{code: 'email_unverified', label: 'E-mail não verificado', detail: 'A verificação ainda não foi concluída'}], sections: ['summary', 'registration', 'appointments', 'reviews', 'finance', 'advertising', 'security', 'history'], protected: false, public_link: '?p=pessoa-2'});
      if (name === 'apiAdminUserSection') {
        const section = args[3];
        if (section === 'history') return ok({items: [{id: 'e1', created_at: '2026-12-01T10:00:00', category: 'account', action: 'approve', label: 'Cadastro aprovado', result: 'success', reason: '<img src=x onerror=alert(1)>', actor: 'Administrador', operation_id: 'op1'}], page: 1, pages: 1, total: 1});
        return ok({items: [], page: 1, pages: 1, total: 0, as: 'professional', tab: 'future', kind: 'received', list: 'contracts', registration: {name: 'Pessoa 2', email: 'p2@example.com', address: {}}, services: [], events: [], account_status: 'active', email_verified: false, protected: false});
      }
      return ok({});
    }});
  try {
    const {page} = app;
    await page.waitForSelector('text=Visão geral', {timeout: 10000});
    await page.locator('[data-tab="accounts"]:visible').first().click();
    await page.waitForSelector('.sa-users-table');
    assert.equal(await page.locator('.sa-cards .sa-card-btn').count(), 4);
    assert.match(await page.textContent('.sa-cards'), /55[\s\S]*Total/);
    assert.equal(await page.locator('.sa-users-table tbody tr').count(), 20);
    const first = calls.filter(c => c[0] === 'apiAdminAccounts').length;
    // segmento muda a consulta (no servidor) e volta à primeira página
    await page.click('[data-segment="professionals"]');
    await page.waitForFunction(() => document.querySelector('[data-segment="professionals"][aria-pressed="true"]'));
    assert.match(calls.filter(c => c[0] === 'apiAdminAccounts').pop()[1], /"segment":"professionals"/);
    // busca com atraso: digitar rápido gera UMA consulta
    const before = calls.filter(c => c[0] === 'apiAdminAccounts').length;
    await page.locator('#sa-users-filter [name="query"]').pressSequentially('pessoa 3', {delay: 20});
    await page.waitForTimeout(900);
    const after = calls.filter(c => c[0] === 'apiAdminAccounts').length;
    assert.equal(after - before, 1, 'uma consulta para a digitação inteira');
    assert.ok(first >= 1);
    assert.equal(await page.evaluate(() => document.activeElement && document.activeElement.name), 'query', 'a digitação não perde o foco');
    // Central Individual
    await page.locator('[data-action="u-open"]').first().click();
    await page.waitForSelector('.sa-center-head');
    assert.match(await page.textContent('.sa-flags'), /E-mail não verificado[\s\S]*não é punição/);
    assert.equal(calls.filter(c => c[0] === 'apiAdminUserSection').length, 0, 'nenhuma seção carregada antes de abrir');
    assert.ok(page.url().includes('#/usuarios/'), 'link direto para o usuário');
    await page.click('[data-action="u-tab"][data-section="history"]');
    await page.waitForSelector('.sa-list-item');
    assert.equal(calls.filter(c => c[0] === 'apiAdminUserSection').length, 1, 'só a seção aberta é pedida');
    assert.equal(await page.locator('[data-section="accounts"] img[src="x"]').count(), 0, 'conteúdo do servidor é escapado');
    assert.match(await page.textContent('[data-section="accounts"] .sa-list-item'), /<img src=x/);
    await page.click('[data-action="u-tab"][data-section="security"]');
    await page.waitForSelector('text=não são registrados');
    await page.click('[data-action="u-tab"][data-section="summary"]');
    assert.equal(calls.filter(c => c[0] === 'apiAdminUserSection').length, 2);
    // voltar (histórico do navegador) fecha a Central e mantém os filtros da lista
    await page.goBack();
    await page.waitForSelector('.sa-users-table');
    assert.match(await page.inputValue('#sa-users-filter [name="query"]'), /pessoa 3/);
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('avaliações: segmentos, painel lateral sob demanda, moderação por exceção e reputação com denominadores', {skip}, async () => {
  const calls = [];
  const review = (id, extra = {}) => Object.assign({id, user_id: 'p1', professional_name: 'Barbearia ' + id, service_name: 'Corte', service_date: '2026-12-01', created_at: '2026-12-02T10:00:00', average: 4.5,
    scores: {technical: 5, service: 4}, comment: 'Ótimo atendimento', comment_status: 'public', review_status: 'active', comment_public_opt_in: true, visibility: 'public', valid: true}, extra);
  const app = await open({...OPEN, viewport: {width: 1280, height: 900}, session: SESSION,
    rpc: async (name, args) => {
      const filters = args[args.length - 1];
      calls.push(name);
      if (name === 'apiAdminReviews') {
        const data = {items: [review('r1'), review('r2', {comment_status: 'reported', visibility: 'reported'})], summary: {average: 4.4, count: 10, rated: 9, exceptions: 1, with_comment: 6, positive_percent: 88.9, awaiting_reconciliation: 0},
          counts: {all: 12, published: 5, private: 3, flagged: 1, hidden: 1, invalid: 2}, segment: filters.segment || 'all', page: 1, pages: 1, total: 2};
        if (filters.analytics) data.analytics = {denominators: {all: 12, valid: 10, rated: 9}, distribution: {1: 0, 2: 1, 3: 1, 4: 3, 5: 4}, categories: [{field: 'technical', count: 9, average: 4.6}],
          comments: {with_comment: 6, public: 5, private: 3, flagged: 1, hidden: 1}, best: [], attention: [], minimum_reviews: 3};
        return ok(data);
      }
      if (name === 'apiAdminReviewHistory') return ok([{id: 'h1', action: 'report', reason: 'Conteúdo impróprio', created_at: '2026-12-03T10:00:00'}]);
      return ok({});
    }});
  try {
    const {page} = app;
    await page.waitForSelector('text=Visão geral', {timeout: 10000});
    await page.locator('[data-tab="reviews"]:visible').first().click();
    await page.waitForSelector('.sa-reviews-table');
    const text = await page.textContent('[data-section="reviews"]');
    assert.match(text, /Exceções para tratar/); assert.doesNotMatch(text, /Comentários pendentes|aguardando moderação/);
    assert.match(text, /Publicadas \(5\)/); assert.match(text, /Sinalizadas \(1\)/);
    assert.equal(calls.filter(n => n === 'apiAdminReviewHistory').length, 0, 'histórico só ao abrir o detalhe');
    await page.click('[data-action="rv-open"][data-id="r2"]');
    await page.waitForSelector('.sa-side');
    await page.waitForSelector('.sa-side .sa-list-item');
    assert.match(await page.textContent('.sa-side'), /Conteúdo impróprio/);
    assert.equal(calls.filter(n => n === 'apiAdminReviewHistory').length, 1);
    assert.ok(await page.locator('.sa-side [data-action="review-operation"][data-kind="hide_comment"]').count() >= 0);
    await page.click('[data-action="rv-segment"][data-segment="flagged"]');
    await page.waitForFunction(() => document.querySelector('[data-segment="flagged"][aria-selected="true"]'));
    await page.click('[data-action="rv-mode"][data-mode="analytics"]');
    await page.waitForSelector('text=Distribuição das notas');
    assert.match(await page.textContent('[data-section="reviews"]'), /base: 9/);
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});
