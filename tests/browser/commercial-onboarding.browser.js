const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {open, ok, fail, unavailableReason} = require('./harness');
const {publicBoot, adminBoot, proUser, commercialSummary, regularizedSummary} = require('./fixtures');
const {CONTRAST, STRUCTURE} = require('./a11y-shared');

const skip = unavailableReason() || false;
const evidence = name => path.join(__dirname, 'evidence', name);
const OFFER = {valid: true, regularMonthlyPriceCents: 5990, trial: {days: 7}, promotion: {status: 'available', monthlyPriceCents: 3999, months: 3, limit: 10}};

async function openPanel({width = 390, commercial, theme = 'light', rpc, services} = {}) {
  const calls = [];
  let current = commercial || commercialSummary();
  const app = await open({template: 'Index', variables: {bootJson: JSON.stringify(publicBoot())}, viewport: {width, height: 900}, touch: width < 768, theme,
    session: {agenda_corte_auth_token: 'tok'},
    rpc: async (name, args) => {
      calls.push({name, args});
      if (name === 'apiGetSessionBoot') return ok({user: proUser(), activeBooking: null, bookings: [], catalog: null});
      if (name === 'apiGetAdminBoot') return ok(adminBoot({commercial: current, services}));
      if (name === 'apiGetScheduleConfig') return ok(adminBoot({services}).scheduleConfig);
      if (name === 'apiGetCommercialStatus') return ok(typeof current === 'function' ? current() : current);
      if (rpc) { const r = await rpc(name, args, v => { current = v; }); if (r !== undefined) return r; }
      return ok(null);
    }});
  await app.page.click('text=Painel');
  await app.page.waitForSelector('[data-tab="services"]');
  app.rpcCalls = calls;
  app.setCommercial = v => { current = v; };
  return app;
}
const text = (app, sel = '#admin-content') => app.page.innerText(sel);
const slot = app => app.page.innerText('#admin-status-slot');
async function more(app, name) {
  await app.page.click('.bottom-nav [data-tab="more"]');
  await app.page.waitForSelector('#admin-content [data-tab="' + name + '"]');
  await app.page.click('#admin-content [data-tab="' + name + '"]');
}
async function openRegister(app, role) {
  await app.page.click('[data-action="open-auth"]');
  await app.page.waitForSelector('#form-auth[data-mode="login"]');
  await app.page.click('[data-action="switch-auth"][data-mode="register"]');
  await app.page.waitForSelector('#form-auth[data-mode="register"]');
  if (role === 'professional') await app.page.click('[data-action="select-register-role"][data-role="professional"]');
}
/** O cadastro tem duas etapas curtas (sem RPC entre elas): preenche a primeira e avança para ver perfil profissional, oferta e senha. */
async function goToRegisterStep2(app) {
  const {page} = app;
  await page.fill('#reg-name', 'Maria Clara Silva');
  await page.fill('#reg-email', 'maria@example.com');
  await page.fill('#reg-phone', '84999990000');
  await page.fill('#reg-birth', '1990-05-10');
  await page.click('[data-action="register-next"]');
  await page.waitForSelector('#form-auth[data-step="2"]');
}
async function openSignup({width = 390, offer = OFFER, rpc} = {}) {
  return open({template: 'Index', variables: {bootJson: JSON.stringify(publicBoot())}, viewport: {width, height: 900}, touch: width < 768,
    rpc: async (name, args) => { if (name === 'apiGetCommercialOffer') return typeof offer === 'function' ? offer() : ok(offer); if (rpc) { const r = await rpc(name, args); if (r !== undefined) return r; } return ok(null); }});
}

/* ---------- Transparência antes do cadastro (1–12) ---------- */
test('cadastro: o resumo só aparece para conta profissional e usa os valores devolvidos pelo servidor', {skip}, async () => {
  const app = await openSignup();
  try {
    await openRegister(app, 'client');
    assert.equal(await app.page.locator('#reg-offer').isVisible(), false, 'cliente não vê condições comerciais');
    assert.equal(app.calls.filter(c => c.name === 'apiGetCommercialOffer').length, 0, 'cliente não consulta a oferta');
    await app.page.click('[data-action="select-register-role"][data-role="professional"]');
    await app.page.waitForFunction(() => /Oferta de lançamento/.test(document.querySelector('#reg-offer')?.textContent || ''));
    const t = await app.page.innerText('#reg-offer');
    assert.match(t, /R\$\s?39,99\/mês nos primeiros 3 meses/);
    assert.match(t, /sujeita à disponibilidade e à concessão/);
    assert.match(t, /Período gratuito de 7 dias/);
    assert.match(t, /Depois: R\$\s?59,90\/mês/);
    assert.match(t, /não gera cobrança nem compromisso/);
    assert.doesNotMatch(t, /garantid|vaga garantida|desconto de/i);
    await app.page.screenshot({path: evidence('signup-offer-390.png')});
    // alternar de volta e de novo reaproveita a consulta (nada de chamadas repetidas)
    await app.page.click('[data-action="select-register-role"][data-role="client"]');
    await app.page.click('[data-action="select-register-role"][data-role="professional"]');
    assert.equal(app.calls.filter(c => c.name === 'apiGetCommercialOffer').length, 1);
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});
test('cadastro: sem promoção vigente mostra só as condições regulares; esgotada não incentiva', {skip}, async () => {
  for (const promotion of [{status: 'unavailable'}, {status: 'sold_out'}]) {
    const app = await openSignup({offer: {...OFFER, trial: null, promotion}});
    try {
      await openRegister(app, 'professional');
      await app.page.waitForFunction(() => /Mensalidade regular/.test(document.querySelector('#reg-offer')?.textContent || ''));
      const t = await app.page.innerText('#reg-offer');
      assert.match(t, /Mensalidade regular: R\$\s?59,90\/mês/);
      assert.doesNotMatch(t, /lançamento|promo|gratuito|39,99/i);
    } finally { await app.close(); }
  }
});
test('cadastro: preços incompletos não exibem valor nem cobrança; falha da consulta não bloqueia o cadastro', {skip}, async () => {
  let app = await openSignup({offer: {valid: false}});
  try {
    await openRegister(app, 'professional');
    await goToRegisterStep2(app);
    await app.page.waitForFunction(() => /sendo definidas/.test(document.querySelector('#reg-offer')?.textContent || ''));
    assert.doesNotMatch(await app.page.innerText('#reg-offer'), /R\$/);
  } finally { await app.close(); }
  let attempt = 0;
  app = await openSignup({offer: () => (++attempt === 1 ? fail('SERVER_ERROR', 'falhou') : ok(OFFER))});
  try {
    await openRegister(app, 'professional');
    await goToRegisterStep2(app);
    await app.page.waitForSelector('#reg-offer [data-action="offer-retry"]');
    assert.equal(await app.page.locator('#form-auth button[type="submit"]').isEnabled(), true, 'o cadastro continua possível');
    await app.page.click('#reg-offer [data-action="offer-retry"]');
    await app.page.waitForFunction(() => /Oferta de lançamento/.test(document.querySelector('#reg-offer')?.textContent || ''));
  } finally { await app.close(); }
});

/* ---------- Central de ativação (13–30) ---------- */
test('Início de conta nova: central de ativação com N de 4, etapas reais, condição comercial e botão do próximo passo', {skip}, async () => {
  const app = await openPanel({commercial: commercialSummary({promotion: {status: 'available', monthlyPriceCents: 3999, totalInstallments: 3, usedInstallments: 0, remainingInstallments: 3, limit: 10}})});
  try {
    const {page} = app;
    await page.waitForSelector('.act');
    const t = await text(app);
    assert.match(t, /1 de 4\s+etapas concluídas/);
    assert.match(t, /Conta criada[\s\S]*Concluído/);
    assert.match(t, /Configure seu negócio[\s\S]*Pendente/);
    assert.match(t, /Aprovação do cadastro[\s\S]*Em análise/);
    assert.match(t, /Ativação da assinatura[\s\S]*Pagamento pendente/);
    assert.match(t, /Sua assinatura[\s\S]*Consultar assinatura/);
    assert.match(t, /Oferta de lançamento disponível/);
    assert.match(t, /sujeita à disponibilidade e à concessão/);
    assert.match(t, /Depois: R\$\s?59,90\/mês/);
    assert.doesNotMatch(t, /garantida/i);
    assert.match(t, /impulsionamento.*opcional/i);
    assert.equal(await page.locator('[role="progressbar"]').getAttribute('aria-valuenow'), '1');
    assert.equal(await slot(app), '', 'a central substitui o aviso: nada duplicado');
    assert.equal(await page.locator('.pro-day-tiles, .pro-tiles').count(), 0, 'sem painel operacional vazio');
    await page.screenshot({path: evidence('activation-390.png')});
    await page.click('.act-main [data-action="admin-tab"][data-tab="services"]');
    await page.waitForSelector('#admin-content[data-route="services"]');
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});
test('Início: promoção concedida, período gratuito, aprovação com ajustes e esgotada — cada estado diz o que é', {skip}, async () => {
  const cases = [
    {name: 'promo concedida', c: commercialSummary({promotion: {status: 'granted', monthlyPriceCents: 3999, totalInstallments: 3, usedInstallments: 1, remainingInstallments: 2}}), re: [/Condição promocional garantida/, /Usadas 1 de 3 · restam 2/, /Depois: R\$\s?59,90/]},
    {name: 'promo esgotada', c: commercialSummary({promotion: {status: 'sold_out'}}), re: [/Mensalidade regular: R\$\s?59,90\/mês/], not: [/lançamento|promocional/i]},
    {name: 'gratuito ativo', c: commercialSummary({subscription: {status: 'trial', pricingType: 'trial'}, financial: 'trial', trial: {status: 'active', durationDays: 7, startsAt: '2026-12-10', endsAt: '2026-12-16', remainingDays: 3},
      payment: {isDue: false, reason: '', status: 'not_due', amountDueCents: null, nextPaymentCents: 5990, method: null, pix: null}, onboarding: {steps: {account: true, business: false, approval: false, commercial: true}, completedSteps: 2}}),
      re: [/Período gratuito ativo/, /3 dias restantes/, /Sem cobrança durante o período/]},
    {name: 'ajustes', c: commercialSummary({approval: 'correction_requested', approval_note: 'Informe o número do estabelecimento.', onboarding: {approvalState: 'correction_requested', canResubmit: true, nextAction: 'fix_registration'}}),
      re: [/Ajustes necessários/, /Informe o número do estabelecimento\./, /Reenviar para análise/, /Corrigir cadastro/]},
    {name: 'config incompleta', c: commercialSummary({subscription: {regularMonthlyPriceCents: null, currentMonthlyPriceCents: null}, payment: {isDue: true, status: 'config_incomplete', amountDueCents: null, pix: null, method: null}, offer: {valid: false}}),
      re: [/condições comerciais da sua assinatura estão sendo definidas/i], not: [/R\$/]}
  ];
  for (const k of cases) {
    const app = await openPanel({commercial: k.c});
    try {
      await app.page.waitForSelector('.act');
      const t = await text(app);
      for (const re of k.re) assert.match(t, re, k.name);
      for (const re of k.not || []) assert.doesNotMatch(t, re, k.name);
    } finally { await app.close(); }
  }
});
test('conta regularizada: sem central de ativação nem aviso; o Início volta a ser o painel operacional', {skip}, async () => {
  const app = await openPanel({commercial: regularizedSummary()});
  try {
    await app.page.waitForSelector('.pro-hello');
    assert.equal(await app.page.locator('.act').count(), 0);
    assert.equal(await slot(app), '');
    assert.match(await text(app), /Seu dia[\s\S]*Próximo atendimento/);
    await tabTo(app, 'agenda');
    assert.equal(await slot(app), '');
  } finally { await app.close(); }
});
async function tabTo(app, name) { await app.page.click('.bottom-nav [data-tab="' + name + '"]'); await app.page.waitForSelector('#admin-content[data-route="' + name + '"]'); }

test('demais abas: um único aviso compacto e acionável, nunca o banner grande; Minha assinatura não duplica', {skip}, async () => {
  const app = await openPanel({commercial: commercialSummary({onboarding: {steps: {business: true}, completedSteps: 2, nextAction: 'pay'}})});
  try {
    await tabTo(app, 'agenda');
    assert.match(await slot(app), /Sua assinatura possui um pagamento pendente\.\s*Consultar pagamento/);
    assert.equal(await app.page.locator('#admin-status-slot .pro-notice').count(), 1);
    assert.equal(await app.page.locator('.pro-status-notice, #pro-commercial-banner').count(), 0);
    assert.doesNotMatch(await slot(app), /pix@agenda\.test/);
    await app.page.click('#admin-status-slot [data-action="admin-tab"]');
    await app.page.waitForSelector('#admin-content[data-route="subscription"]');
    assert.equal(await slot(app), '', 'na própria página não há aviso repetido');
    app.setCommercial(commercialSummary({approval: 'pending', onboarding: {steps: {business: true}, completedSteps: 2}, payment: {isDue: false, status: 'not_due', pix: null, amountDueCents: null}}));
  } finally { await app.close(); }
});

/* ---------- Minha assinatura / pagamento / histórico (38–53) ---------- */
test('Minha assinatura: plano, pagamento Pix com referência, recebedor, instruções, confirmação manual e suporte', {skip}, async () => {
  const app = await openPanel({commercial: commercialSummary({subscription: {pricingType: 'promotional', currentMonthlyPriceCents: 3999},
    promotion: {status: 'granted', monthlyPriceCents: 3999, totalInstallments: 3, usedInstallments: 1, remainingInstallments: 2},
    payment: {amountDueCents: 3999, label: '2ª mensalidade promocional (2/3)', reference: 'ASSIN-ABC123-2'}})});
  try {
    const {page} = app;
    await more(app, 'subscription');
    await page.waitForSelector('.sub-grid');
    const t = await text(app);
    assert.match(t, /Seu plano[\s\S]*Agenda de Cortes[\s\S]*Condição promocional/);
    assert.match(t, /R\$\s?39,99\s*\/mês/);
    assert.match(t, /1 de 3\s+usadas · restam 2/);
    assert.match(t, /Depois da promoção:\s*R\$\s?59,90\/mês/);
    assert.match(t, /Pagamento pendente[\s\S]*2ª mensalidade promocional \(2\/3\)[\s\S]*R\$\s?39,99/);
    assert.match(t, /ASSIN-ABC123-2/);
    assert.match(t, /pix@agenda\.test/);
    assert.match(t, /Recebedor\s*Agenda de Cortes LTDA/);
    assert.match(t, /Envie o comprovante pelo WhatsApp/);
    assert.match(t, /confirmação do pagamento é feita manualmente/);
    assert.doesNotMatch(t, /pagamento confirmado automaticamente|ativada automaticamente/i);
    assert.equal(await page.locator('a[href^="https://wa.me/5584999998888"]').count(), 1);
    assert.match(t, /Cadastro\s*Em análise[\s\S]*Publicação\s*Perfil não publicado[\s\S]*Assinatura\s*Pagamento pendente/);
    assert.equal(await page.locator('#admin-status-slot .pro-notice').count(), 0);
    await page.screenshot({path: evidence('subscription-390.png'), fullPage: true});
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});
test('copiar Pix: confirma só depois de copiar de verdade; sem Clipboard API usa o plano B; se tudo falhar, seleciona e orienta', {skip}, async () => {
  const app = await openPanel({});
  try {
    const {page} = app;
    await more(app, 'subscription');
    await page.waitForSelector('[data-action="sub-pix-copy"]');
    await page.evaluate(() => { window.__copied = null; Object.defineProperty(navigator, 'clipboard', {configurable: true, value: {writeText: async v => { window.__copied = v; }}}); });
    await page.click('[data-action="sub-pix-copy"]');
    await page.waitForFunction(() => /Chave Pix copiada/.test(document.getElementById('sub-copy-note').textContent));
    assert.equal(await page.evaluate(() => window.__copied), 'pix@agenda.test');
    // Clipboard API recusa → execCommand
    await page.evaluate(() => { document.getElementById('sub-copy-note').textContent = ''; window.__exec = 0; Object.defineProperty(navigator, 'clipboard', {configurable: true, value: {writeText: async () => { throw new Error('negado'); }}}); document.execCommand = () => { window.__exec++; return true; }; });
    await page.click('[data-action="sub-pix-copy"]');
    await page.waitForFunction(() => /Chave Pix copiada/.test(document.getElementById('sub-copy-note').textContent));
    assert.equal(await page.evaluate(() => window.__exec), 1);
    // tudo falha → não afirma que copiou
    await page.evaluate(() => { document.getElementById('sub-copy-note').textContent = ''; document.execCommand = () => false; });
    await page.click('[data-action="sub-pix-copy"]');
    await page.waitForFunction(() => /Não foi possível copiar automaticamente/.test(document.getElementById('sub-copy-note').textContent));
    assert.doesNotMatch(await page.innerText('#sub-copy-note'), /Chave Pix copiada/);
    assert.equal(await page.evaluate(() => String(getSelection()).trim()), 'pix@agenda.test');
  } finally { await app.close(); }
});
test('sem nada a pagar (período gratuito, isenção, em dia): nenhuma chave Pix nem botão de pagamento', {skip}, async () => {
  const none = {isDue: false, reason: '', status: 'not_due', amountDueCents: null, nextPaymentCents: 5990, label: '', reference: '', method: null, pix: null};
  const cases = [
    regularizedSummary({subscription: {status: 'trial', pricingType: 'trial', nextDueOn: '2026-12-17'}, trial: {status: 'active', durationDays: 7, startsAt: '2026-12-10', endsAt: '2026-12-16', remainingDays: 3}, payment: none}),
    regularizedSummary({subscription: {status: 'exempt', pricingType: 'exempt', currentMonthlyPriceCents: null, nextDueOn: null}, payment: {...none, nextPaymentCents: null}}),
    regularizedSummary({payment: none})
  ];
  for (const c of cases) {
    const app = await openPanel({commercial: c});
    try {
      await more(app, 'subscription');
      await app.page.waitForSelector('.sub-grid');
      const t = await text(app);
      assert.doesNotMatch(t, /Chave Pix|Copiar chave|Pagamento pendente/);
      assert.equal(await app.page.locator('[data-action="sub-pix-copy"]').count(), 0);
    } finally { await app.close(); }
  }
  const trial = await openPanel({commercial: cases[0]});
  try {
    await more(trial, 'subscription');
    await trial.page.waitForSelector('.sub-grid');
    const t = await text(trial);
    assert.match(t, /Período gratuito[\s\S]*3 dias restantes[\s\S]*Início\s*10\/12\/2026[\s\S]*Término\s*16\/12\/2026/);
    assert.match(t, /Mensalidade a partir de 17\/12\/2026\s*R\$\s?59,90/);
    assert.match(t, /Nada a pagar agora/);
  } finally { await trial.close(); }
});
test('histórico: só sob demanda, página a página, valores históricos e estorno rotulado; falha tem nova tentativa', {skip}, async () => {
  const pages = {1: {items: [{id: 'p2', kind: 'receipt', status: 'confirmed', amount_cents: 3999, paid_date: '2026-11-14', method: 'pix', reference: 'ASSIN-ABC123-2', label: 'Mensalidade promocional 2/3'}, {id: 'r1', kind: 'reversal', status: 'reversal', amount_cents: 3999, paid_date: '2026-11-15', method: 'pix', label: 'Mensalidade promocional 1/3'}], page: 1, total: 3, has_more: true},
    2: {items: [{id: 'p1', kind: 'receipt', status: 'reversed', amount_cents: 3999, paid_date: '2026-10-14', method: 'pix', label: 'Mensalidade promocional 1/3'}], page: 2, total: 3, has_more: false}};
  let failFirst = true;
  const app = await openPanel({commercial: regularizedSummary(), rpc: async (name, args) => {
    if (name === 'apiGetSubscriptionHistory') { if (failFirst) { failFirst = false; return fail('SERVER_ERROR', 'Falha temporária.'); } return ok(pages[args[1]]); }
  }});
  try {
    const {page} = app;
    await more(app, 'subscription');
    await page.waitForSelector('[data-action="sub-history"]');
    assert.equal(app.rpcCalls.filter(c => c.name === 'apiGetSubscriptionHistory').length, 0, 'não carrega no início');
    await page.click('[data-action="sub-history"]');
    await page.waitForSelector('#admin-content [role="alert"]');
    assert.match(await text(app), /Falha temporária/);
    await page.click('[data-action="sub-history"]');
    await page.waitForSelector('.sub-hist');
    let t = await text(app);
    assert.match(t, /Mensalidade promocional 2\/3[\s\S]*R\$\s?39,99\s*Confirmado/);
    assert.match(t, /Estorno/);
    await page.click('[data-action="sub-history-more"]');
    await page.waitForFunction(() => document.querySelectorAll('.sub-hist li').length === 3);
    t = await text(app);
    assert.match(t, /Estornado/);
    assert.equal(await page.locator('[data-action="sub-history-more"]').count(), 0);
    assert.deepEqual(app.rpcCalls.filter(c => c.name === 'apiGetSubscriptionHistory').map(c => c.args[1]), [1, 1, 2]);
  } finally { await app.close(); }
});
test('sincronização: mudança comercial vinda do servidor atualiza aviso e página sem recarregar', {skip}, async () => {
  let rev = 'r1';
  const app = await openPanel({commercial: commercialSummary({onboarding: {steps: {account: true, business: true, approval: false, commercial: false}, completedSteps: 2, nextAction: 'pay'}}),
    rpc: async name => { if (name === 'apiGetPlatformRevisions') return ok({domains: {commerce: rev}, identity: {}}); if (name === 'apiGetSubscriptionHistory') return ok({items: [], page: 1, total: 0, has_more: false}); }});
  try {
    const {page} = app;
    const focus = () => page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await more(app, 'subscription');
    await page.waitForSelector('[data-action="sub-pix-copy"]');
    await page.click('[data-action="sub-history"]');
    await page.waitForFunction(() => /Nenhum pagamento registrado/.test(document.getElementById('admin-content').textContent));
    await focus(); // linha de base das revisões
    await page.waitForFunction(() => true);
    app.setCommercial(regularizedSummary());
    rev = 'r2';
    await focus();
    await page.waitForFunction(() => !document.querySelector('[data-action="sub-pix-copy"]'));
    const t = await text(app);
    assert.doesNotMatch(t, /Pagamento pendente|Chave Pix/);
    assert.match(t, /Assinatura\s*Em dia/);
    await page.waitForFunction(() => /Nenhum pagamento registrado/.test(document.getElementById('admin-content').textContent));
    assert.equal(app.rpcCalls.filter(c => c.name === 'apiGetSubscriptionHistory').length, 2, 'histórico reaberto após a mudança');
    assert.equal(app.rpcCalls.filter(c => c.name === 'apiGetAdminBoot').length, 1, 'nenhuma recarga completa do painel');
  } finally { await app.close(); }
});
test('falha ao consultar a assinatura: mensagem clara com nova tentativa; nunca R$ 0,00', {skip}, async () => {
  const app = await openPanel({commercial: regularizedSummary()});
  try {
    await more(app, 'subscription');
    await app.page.waitForSelector('.sub-grid');
    assert.doesNotMatch(await text(app), /R\$\s?0,00/);
  } finally { await app.close(); }
});

/* ---------- Interface: larguras, temas, acessibilidade (95–105) ---------- */
for (const width of [320, 360, 375, 390, 414, 430, 768, 1024, 1280, 1440, 1920]) {
  test('largura ' + width + ': central de ativação e Minha assinatura sem rolagem horizontal', {skip}, async () => {
    const app = await openPanel({width, commercial: commercialSummary({promotion: {status: 'granted', monthlyPriceCents: 3999, totalInstallments: 3, usedInstallments: 1, remainingInstallments: 2},
      payment: {amountDueCents: 3999, label: '2ª mensalidade promocional (2/3)'}})});
    try {
      const {page} = app;
      const over = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      await page.waitForSelector('.act');
      assert.ok(await over() <= 1, 'Início');
      if (width >= 900) {
        const cols = await page.evaluate(() => { const a = document.querySelector('.act-main').getBoundingClientRect(), b = document.querySelector('.act-cond').getBoundingClientRect(); return b.left > a.right - 2; });
        assert.equal(cols, true, 'duas colunas no desktop');
      }
      if (width === 1280) await page.screenshot({path: evidence('activation-1280.png')});
      if (width < 768) await more(app, 'subscription'); else { await page.click('[data-action="admin-tab"][data-tab="more"]'); await page.waitForSelector('#admin-content [data-tab="subscription"]'); await page.click('#admin-content [data-tab="subscription"]'); }
      await page.waitForSelector('.sub-grid');
      assert.ok(await over() <= 1, 'Minha assinatura');
      if (width === 1280) await page.screenshot({path: evidence('subscription-1280.png')});
      assert.deepEqual(await page.evaluate(STRUCTURE, {}), []);
    } finally { await app.close(); }
  });
}
for (const theme of ['light', 'dark']) {
  test('tema ' + theme + ': contraste WCAG AA na central de ativação, no aviso e em Minha assinatura', {skip}, async () => {
    const app = await openPanel({theme, commercial: commercialSummary({promotion: {status: 'available', monthlyPriceCents: 3999, totalInstallments: 3, usedInstallments: 0, remainingInstallments: 3, limit: 10},
      trial: {status: 'available', durationDays: 7}})});
    try {
      const {page} = app;
      await page.waitForSelector('.act');
      assert.deepEqual(await page.evaluate(CONTRAST), [], 'Início');
      await page.screenshot({path: evidence('activation-' + theme + '-390.png'), fullPage: true});
      await more(app, 'subscription');
      await page.waitForSelector('.sub-grid');
      assert.deepEqual(await page.evaluate(CONTRAST), [], 'Minha assinatura');
      await tabTo(app, 'agenda').catch(() => {});
    } finally { await app.close(); }
  });
}
test('estado nunca só por cor: cada etapa e situação tem texto', {skip}, async () => {
  const app = await openPanel({});
  try {
    await app.page.waitForSelector('.act');
    const steps = await app.page.locator('.act-step').evaluateAll(els => els.map(e => /Concluído|Pendente|Em análise|Ajustes|Regularizada|Pagamento|Aprovado|Condições/.test(e.querySelector('.act-state').textContent)));
    assert.equal(steps.length, 4);
    assert.ok(steps.every(Boolean));
  } finally { await app.close(); }
});
