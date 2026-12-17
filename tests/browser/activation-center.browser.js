/**
 * Central de ativação do profissional — REGRESSÃO do que apareceu na validação real do Apps Script:
 * conta aguardando aprovação via painel operacional + aviso "Acompanhar ativação" que não fazia nada.
 *
 * Diferente de commercial-onboarding.browser.js (resumos comerciais montados à mão), aqui o BACKEND É O REAL (todos os .gs em vm, planilhas em
 * memória) e a interface é a real, nos dois transportes:
 *   • tradicional: Index.html servido como no Apps Script, google.script.run ligado às funções api* reais;
 *   • PWA: build estático + Worker real + gateway real (transporte HTTP).
 * Os testes conferem o que foi RENDERIZADO e o resultado dos CLIQUES (foco, aba, ausência de recarga), não funções isoladas.
 * LIMITES: Chromium headless local; não é o Apps Script publicado, nem Safari/iOS/aparelho físico.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {open, unavailableReason} = require('./harness');
const {loadGatewayWorld} = require('../helpers/gateway-world');
const {mailbox} = require('../helpers/auth');
const pwa = require('./pwa-env');
const {civilToday} = require('../helpers/civil-time');

const skip = unavailableReason() || false;
const evidence = name => path.join(__dirname, 'evidence', name);
const plain = v => JSON.parse(JSON.stringify(v));
const OFFER = {regular_amount_cents: 5990, promo_enabled: true, promo_price_cents: 3999, promo_months: 3, promo_limit: 10, trial_days: 7, trial_enabled: true,
  pix_key: 'pix@agenda.test', pix_receiver_name: 'Agenda de Cortes LTDA'};
let seq = 0;
/** Período de 30 dias relativo a hoje (o backend limita a duração do período; nada de datas fixas que envelhecem). */
/* Data CIVIL no fuso do sistema (America/Sao_Paulo), a mesma que o backend usa — nunca a data UTC, que já é a de amanhã entre 21h e 0h. */
const iso = offset => civilToday(offset);
const period = (startOffset, days = 30) => ({start_date: iso(startOffset), end_date: iso(startOffset + days - 1)});

/** O superadmin real exige TOTP e sessão própria (cobertos em auth/superadmin-*); aqui só a identidade do ator é simulada, como em backend-world. */
function adminStub(w) {
  w.context.DB.appendRows('USERS', [{user_id: 'user_admin', name: 'Admin', email: 'admin@example.test', role: 'client', status: 'active', platform_role: 'superadmin', slug: '', created_at: '2026-01-01T00:00:00'}]);
  w.propsStore.SUPERADMIN_USER_ID = 'user_admin';
  w.run("AdminAuth.requireAdmin = function(){ return Users.findById('user_admin', true); };");
}

/* ------------------------------------------------------------- backend real ------------------------------------------------------------- */
function world(options = {}) {
  const w = loadGatewayWorld();
  w.propsStore.COMMERCIAL_POLICY_ACTIVE = options.policy === false ? 'false' : 'true';
  const ctx = w.context;
  adminStub(w);
  const op = (action, userId, payload = {}) => plain(w.run('PlatformCommerce.run("t","a","op_' + action + '_' + String(++seq).padStart(12, '0') + '","' + action + '","' + userId + '",' + JSON.stringify(payload) + ')'));
  const config = patch => w.run('PlatformCommerce.run("t","a","op_cfg_' + String(++seq).padStart(12, '0') + '","settings","",Object.assign({},PlatformCommerce.settings(),' + JSON.stringify(patch) + '))');
  if (options.offer !== false) config(options.offer || OFFER);
  const rpc = async (name, args) => {
    const fn = ctx[name];
    if (typeof fn !== 'function') throw new Error('operação inexistente no backend: ' + name);
    return plain(fn.apply(null, args));
  };
  return Object.assign(w, {op, config, rpc, ctx});
}
const person = (email, name = 'Michel Barbeiro') => ({role: 'professional', name, email, phone: '(84) 99888-7766', birth_date: '1990-06-15', state: 'RN', city: 'Natal',
  ibge_city_code: '2408102', specialty: 'Cortes clássicos', address: 'Av. Brigadeiro Everaldo Breves, 200', password: 'senhasegura123'});
const lastCode = () => (/(\d{6})/.exec(mailbox[mailbox.length - 1].body) || [])[1];
/** Cadastro profissional pela API real (e-mail verificado). Devolve token e id. */
function register(w, email, name) {
  const r = plain(w.ctx.apiRegister(person(email, name)));
  assert.equal(r.ok, true, JSON.stringify(r));
  const v = plain(w.ctx.apiVerifyEmail({email, code: lastCode()}));
  assert.equal(v.ok, true, JSON.stringify(v));
  return {token: v.data.authToken, id: v.data.user.user_id, email};
}
const patchUser = (w, who, patch) => w.ctx.DB.updateRowByKey('USERS', 'user_id', who.id, patch);
const addService = (w, who) => w.ctx.DB.appendRows('SERVICES', [{id: 'svc_' + who.id, user_id: who.id, name: 'Corte', duration: '30', enabled: 'true', price: '45', sort_order: '1', archived: 'false'}]);
const hoursOn = (w, who, on = true) => {
  const rows = w.ctx.DB.readAll('BUSINESS_HOURS').filter(r => r.user_id === who.id);
  rows.forEach(r => w.ctx.DB.updateRowByKey('BUSINESS_HOURS', 'id', r.id, {enabled: on ? 'true' : 'false'}));
  return rows.length;
};
const business = (w, who) => { addService(w, who); hoursOn(w, who, true); };
const summary = (w, who) => plain(w.ctx.apiGetCommercialStatus(who.token)).data;

/* ------------------------------------------------------------- abertura do painel ------------------------------------------------------------- */
async function openLegacy(w, who, {width = 390, theme = 'light', rpc} = {}) {
  const calls = [];
  const app = await open({template: 'Index', variables: {bootJson: JSON.stringify(plain(w.context.buildPublicBoot_({})))}, viewport: {width, height: 900}, touch: width < 768, theme,
    session: {agenda_corte_auth_token: who.token},
    rpc: async (name, args) => { calls.push(name); if (rpc) { const r = await rpc(name, args); if (r !== undefined) return r; } return w.rpc(name, args); }});
  app.rpcNames = calls;
  await app.page.click('text=Painel');
  await app.page.waitForSelector('#admin-content');
  return app;
}
const content = app => app.page.innerText('#admin-content').then(t => t.replace(/[ \t]+/g, ' '));
const slot = app => app.page.innerText('#admin-status-slot').then(t => t.trim());
const activeId = app => app.page.evaluate(() => document.activeElement && document.activeElement.id);
async function tab(app, name) {
  const nav = app.page.locator('.bottom-nav [data-tab="' + name + '"]');
  if (await nav.count()) await nav.first().click(); else { await app.page.click('.bottom-nav [data-tab="more"]'); await app.page.waitForSelector('#admin-content [data-tab="' + name + '"]'); await app.page.click('#admin-content [data-tab="' + name + '"]'); }
  await app.page.waitForSelector('#admin-content[data-route="' + name + '"]');
}
const OPERATIONAL = /Seu dia|Próximo atendimento|Agenda de hoje|Tempo livre/;
async function assertActivation(app, label) {
  await app.page.waitForSelector('.act');
  const t = await content(app);
  assert.match(t, /Bem-vindo,/, label);
  assert.match(t, /Ativação da sua conta/, label);
  assert.match(t, /Sua assinatura/, label);
  assert.match(t, /Próxima ação/, label);
  assert.match(t, /Benefícios da plataforma/, label);
  assert.doesNotMatch(t, OPERATIONAL, label + ': a central substitui o painel operacional');
  assert.equal(await app.page.locator('.pro-tiles').count(), 0, label);
  assert.equal(await slot(app), '', label + ': nada duplicado no aviso');
}

/* ============================================================ 1. ativação (backend real, transporte tradicional) ============================================================ */
test('recém-cadastrado: central de ativação completa — saudação, 1 de 4, etapas, assinatura com valores reais, próxima ação e benefícios; sem painel operacional', {skip}, async () => {
  const w = world(); const who = register(w, 'novo@example.test');
  const app = await openLegacy(w, who);
  try {
    await assertActivation(app, 'recém-cadastrado');
    const t = await content(app);
    assert.match(t, /Bem-vindo, Michel!/);
    assert.match(t, /Vamos preparar seu negócio para receber clientes\./);
    assert.match(t, /Conta criada[\s\S]*Concluído/);
    assert.match(t, /Aprovação do cadastro[\s\S]*Em análise/);
    assert.match(t, /Oferta de lançamento disponível[\s\S]*R\$\s?39,99\/mês[\s\S]*3 meses/, 'promoção DISPONÍVEL, nunca como concedida');
    assert.doesNotMatch(t, /Condição promocional garantida/);
    assert.match(t, /Depois: R\$\s?59,90\/mês/);
    assert.match(t, /Aprovação\s*Em análise/); assert.match(t, /Publicação\s*Perfil não publicado/);
    for (const b of ['Agenda online', 'Assistente com IA', 'Controle financeiro', 'Avaliações', 'Modo TV', 'Notificações']) assert.match(t, new RegExp(b));
    const steps = summary(w, who).onboarding;
    assert.equal(steps.phase, 'activation');
    assert.equal(await app.page.locator('[role="progressbar"]').getAttribute('aria-valuenow'), String(steps.completedSteps));
    await app.page.screenshot({path: evidence('activation-real-390.png')});
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('profissional ANTIGO ainda pendente (coorte anterior à política, política ativa) também vê a central, independentemente da data da conta', {skip}, async () => {
  const w = world({offer: false}); const who = register(w, 'antigo@example.test', 'Carlos Antigo');   // sem preço configurado: a próxima ação é acompanhar a aprovação
  patchUser(w, who, {commercial_cohort: '', approval_status: 'pending', created_at: '2024-01-10T09:00:00'});
  business(w, who);
  const app = await openLegacy(w, who);
  try {
    await assertActivation(app, 'antigo pendente');
    const t = await content(app);
    assert.match(t, /Bem-vindo, Carlos!/);
    assert.match(t, /Aprovação do cadastro[\s\S]*Em análise/);
    assert.match(t, /Ver detalhes da ativação/, 'aprovação pendente → detalhes da ativação');
  } finally { await app.close(); }
});

test('"Acompanhar ativação": em outra aba leva à central e foca a etapa; na própria central só foca (sem recarregar nem refazer a consulta)', {skip}, async () => {
  const w = world({offer: false}); const who = register(w, 'acomp@example.test');   // sem preço: o aviso das demais abas é o da aprovação
  business(w, who);
  const app = await openLegacy(w, who);
  try {
    const {page} = app;
    await assertActivation(app, 'início');
    await tab(app, 'agenda');
    const notice = await slot(app);
    assert.match(notice, /Sua conta está aguardando aprovação\.\s*Acompanhar ativação/);
    assert.equal(await page.locator('#admin-status-slot .pro-notice').count(), 1);
    await page.evaluate(() => { window.__keep = 'mesma-pagina'; });
    await page.click('#admin-status-slot [data-action="activation-focus"]');
    await page.waitForSelector('#admin-content[data-route="overview"] .act');
    await page.waitForFunction(() => document.activeElement && document.activeElement.id === 'act-step-approval');
    assert.equal(await page.evaluate(() => window.__keep), 'mesma-pagina', 'sem recarregar a página');
    assert.equal(await slot(app), '', 'na central o aviso some (não há duplicidade)');
    // já na central: o botão da próxima ação (aprovação pendente) só leva o foco, sem nova navegação
    await page.evaluate(() => { document.getElementById('act-h').focus(); window.scrollTo(0, 0); });
    const before = app.rpcNames.length;
    await page.click('.act-next [data-action="activation-focus"]');
    await page.waitForFunction(() => document.activeElement && document.activeElement.id === 'act-step-approval');
    assert.equal(app.rpcNames.length, before, 'nenhuma chamada nova ao servidor');
    assert.equal(await page.getAttribute('#admin-content', 'data-route'), 'overview');
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('"Continuar configuração" vai para a próxima pendência real: perfil → serviços → horários; depois da configuração, aprovação pendente', {skip}, async () => {
  const w = world(); const who = register(w, 'config@example.test');
  const goes = async (expected) => {
    const app = await openLegacy(w, who);
    try {
      await app.page.waitForSelector('.act-next');
      assert.match(await app.page.innerText('.act-next'), /Continuar configuração|Ver detalhes da ativação/);
      if (expected === 'approval') { assert.match(await app.page.innerText('.act-next'), /Ver detalhes da ativação/); return; }
      await app.page.click('.act-next [data-action="admin-tab"]');
      await app.page.waitForSelector('#admin-content[data-route="' + expected + '"]');
    } finally { await app.close(); }
  };
  patchUser(w, who, {city: ''});
  assert.equal(summary(w, who).onboarding.nextAction, 'configure_profile');
  await goes('profile');
  patchUser(w, who, {city: 'Natal'});
  hoursOn(w, who, true);
  assert.equal(summary(w, who).onboarding.nextAction, 'configure_services');
  await goes('services');
  addService(w, who); hoursOn(w, who, false);
  assert.equal(summary(w, who).onboarding.nextAction, 'configure_hours');
  await goes('hours');
  hoursOn(w, who, true);
  assert.equal(summary(w, who).onboarding.nextAction, 'pay', 'negócio pronto + cobrança exigível → pagamento');
});

test('condições comerciais: promoção concedida, período gratuito, pagamento devido com Pix, isenção — cada estado diz o que é e só cobra o que é exigível', {skip}, async () => {
  const cases = [
    {name: 'promoção concedida', setup: (w, who) => { patchUser(w, who, {approval_status: 'approved'}); w.op('reserve_promotion', who.id); },
      has: [/Condição promocional garantida/, /R\$\s?39,99\/mês por 3 meses/, /Usadas 0 de 3 · restam 3/, /Depois: R\$\s?59,90/], not: [/Oferta de lançamento disponível/]},
    {name: 'período gratuito ativo (Minha assinatura)', setup: (w, who) => { patchUser(w, who, {approval_status: 'approved'}); w.op('grant_trial', who.id); },
      has: [/Período gratuito/, /Sem cobrança durante o período/, /Próximo pagamento/, /\d{2}\/\d{2}\/\d{4}/], not: [/Pagamento pendente/, /Chave Pix/]},
    {name: 'pagamento pendente', setup: (w, who) => { patchUser(w, who, {approval_status: 'approved'}); },
      has: [/Pagamento pendente/, /Valor devido agora: R\$\s?59,90/], not: [/Isenção/]},
    {name: 'isenta', setup: (w, who) => { patchUser(w, who, {approval_status: 'approved'}); w.op('exempt', who.id, {start_date: iso(-5), end_date: '', reason: 'Parceria comercial'}); },
      has: [/Isenção/, /isenta de mensalidade/], not: [/Valor devido/, /Pagamento pendente/, /pix@agenda\.test/]}
  ];
  for (const k of cases) {
    const w = world(); const who = register(w, 'cond' + (++seq) + '@example.test');
    if (k.business !== false) business(w, who);
    k.setup(w, who);
    const app = await openLegacy(w, who);
    try {
      const t = await content(app);
      // aprovada + negócio pronto: a central só existe enquanto a assinatura inicial não estiver regularizada
      if (!/Bem-vindo/.test(t)) { await tab(app, 'more'); await app.page.click('#admin-content [data-tab="subscription"]'); await app.page.waitForSelector('#admin-content[data-route="subscription"]'); }
      const body = await content(app);
      for (const re of k.has) assert.match(body, re, k.name);
      for (const re of k.not || []) assert.doesNotMatch(body, re, k.name);
      assert.doesNotMatch(body, /R\$\s?0,00/, k.name);
    } finally { await app.close(); }
  }
});

test('Minha assinatura é uma página comercial completa (plano, promoção, pagamento Pix, situação, histórico), não uma lista de estados', {skip}, async () => {
  const w = world(); const who = register(w, 'assin@example.test');
  business(w, who); patchUser(w, who, {approval_status: 'approved'}); w.op('reserve_promotion', who.id);
  const app = await openLegacy(w, who);
  try {
    await app.page.waitForSelector('.act');
    await app.page.click('.act-cond [data-action="admin-tab"][data-tab="subscription"]');   // botão "Consultar assinatura"
    await app.page.waitForSelector('#admin-content[data-route="subscription"] .sub-grid');
    const t = await content(app);
    assert.match(t, /Seu plano/); assert.match(t, /Mensalidades promocionais:\s*0 de 3/); assert.match(t, /Depois da promoção:\s*R\$\s?59,90/);
    assert.match(t, /Pagamento pendente/); assert.match(t, /Pagar com Pix/); assert.match(t, /pix@agenda\.test/); assert.match(t, /Referência/);
    assert.match(t, /Situação da conta/); assert.match(t, /Histórico de pagamentos/);
    assert.ok(await app.page.locator('.sub-plan-name').count());
    await app.page.screenshot({path: evidence('subscription-real-390.png')});
  } finally { await app.close(); }
});

test('conta regularizada mostra o painel operacional; conta antiga com assinatura VENCIDA recebe orientação de renovação sem reiniciar o onboarding', {skip}, async () => {
  const w = world(); const ok = register(w, 'regular@example.test');
  business(w, ok); patchUser(w, ok, {approval_status: 'approved'});
  w.op('confirm_payment', ok.id, Object.assign({amount_cents: 5990, method: 'pix', modality: 'period'}, period(-5)));
  let app = await openLegacy(w, ok);
  try {
    await app.page.waitForSelector('.pro-hello');
    assert.equal(await app.page.locator('.act').count(), 0);
    assert.match(await content(app), /Olá, Michel!/);
    assert.match(await content(app), /Seu dia/);
    assert.equal(await slot(app), '');
    assert.doesNotMatch(await content(app), /Bem-vindo|Ativação da sua conta/);
  } finally { await app.close(); }

  const old = register(w, 'vencida@example.test', 'Paulo Veterano');
  business(w, old); patchUser(w, old, {approval_status: 'approved', created_at: '2024-02-01T09:00:00'});
  w.op('confirm_payment', old.id, Object.assign({amount_cents: 5990, method: 'pix', modality: 'period'}, period(-70)));
  assert.equal(summary(w, old).onboarding.phase, 'renewal');
  app = await openLegacy(w, old);
  try {
    await app.page.waitForSelector('.pro-hello');
    assert.equal(await app.page.locator('.act').count(), 0, 'a central de ativação inicial não reaparece');
    assert.match(await content(app), /Olá, Paulo!/);
    assert.match(await slot(app), /Sua assinatura venceu em \d{2}\/\d{2}\/\d{4}\. Renove para continuar recebendo agendamentos\.\s*Consultar pagamento/);
    await app.page.click('#admin-status-slot [data-action="admin-tab"]');
    await app.page.waitForSelector('#admin-content[data-route="subscription"]');
    assert.match(await content(app), /Valor|Pagamento pendente|Próximo pagamento/);
  } finally { await app.close(); }
});

test('política comercial desligada: conta anterior a ela segue operando (sem central) — comportamento de migração preservado', {skip}, async () => {
  const w = world({policy: false}); const who = register(w, 'legado@example.test', 'Lia Legada');
  patchUser(w, who, {commercial_cohort: '', approval_status: ''});
  const app = await openLegacy(w, who);
  try {
    await app.page.waitForSelector('.pro-hello');
    assert.equal(await app.page.locator('.act').count(), 0);
    assert.match(await content(app), /Seu dia/);
    assert.equal(await slot(app), '');
  } finally { await app.close(); }
  // …mas um cadastro NOVO nasce na política: com a política desligada ele continua vendo a central
  const fresh = register(w, 'novo-sem-politica@example.test');
  const app2 = await openLegacy(w, fresh);
  try { await assertActivation(app2, 'novo com política desligada'); } finally { await app2.close(); }
});

/* ============================================================ 2. resumo ausente / incompleto: nunca o painel como atalho ============================================================ */
test('resumo comercial ausente (consulta falhou): falha recuperável com "Tentar novamente" — nunca o painel operacional — e recupera sozinho depois', {skip}, async () => {
  const w = world(); const who = register(w, 'falha@example.test');
  let failing = true;
  const app = await openLegacy(w, who, {rpc: async name => {
    if (name === 'apiGetAdminBoot' && failing) { const real = plain(await w.rpc(name, [who.token])); real.data.commercial = null; real.data.sectionErrors = Object.assign({}, real.data.sectionErrors, {commercial: 'Não foi possível consultar sua assinatura.'}); return real; }
    if (name === 'apiGetCommercialStatus' && failing) return {ok: false, error: {code: 'INTERNAL_ERROR', message: 'Falha.', correlation_id: 'x'}};
  }});
  try {
    const {page} = app;
    await page.waitForSelector('[data-action="retry-commercial"]');
    const t = await content(app);
    assert.match(t, /Não foi possível consultar sua assinatura/);
    assert.doesNotMatch(t, OPERATIONAL, 'sem dados comerciais o painel operacional não é o plano B');
    assert.equal(await page.locator('.act').count(), 0);
    await page.click('[data-action="retry-commercial"]');
    await page.waitForFunction(() => /Falha|Não foi possível consultar sua assinatura agora/.test(document.getElementById('toast').innerText || ''));
    assert.equal(await page.locator('[data-action="retry-commercial"]').count(), 1, 'continua oferecendo nova tentativa');
    failing = false;
    await page.click('[data-action="retry-commercial"]');
    await page.waitForSelector('.act');
    assert.match(await content(app), /Ativação da sua conta/);
  } finally { await app.close(); }
});

test('bootstrap/resumo INCOMPLETO (contrato antigo do servidor, sem onboarding): aviso claro com nova tentativa em Início e Minha assinatura; nada de painel, aviso por palpite ou lista administrativa', {skip}, async () => {
  const w = world(); const who = register(w, 'incompleto@example.test');
  const old = () => { const c = summary(w, who); delete c.onboarding; return c; };   // o que um Apps Script desatualizado devolveria
  const app = await openLegacy(w, who, {rpc: async name => {
    if (name === 'apiGetAdminBoot') { const real = plain(await w.rpc(name, [who.token])); real.data.commercial = old(); return real; }
    if (name === 'apiGetCommercialStatus') return {ok: true, data: old()};
  }});
  try {
    const {page} = app;
    await page.waitForSelector('[data-action="retry-commercial"]');
    let t = await content(app);
    assert.match(t, /chegaram incompletas/);
    assert.doesNotMatch(t, OPERATIONAL);
    assert.equal(await slot(app), '', 'sem aviso inventado a partir de dados parciais');
    await tab(app, 'agenda');
    assert.equal(await slot(app), '');
    await tab(app, 'more'); await page.click('#admin-content [data-tab="subscription"]');
    await page.waitForSelector('#admin-content[data-route="subscription"] [data-action="retry-commercial"]');
    t = await content(app);
    assert.doesNotMatch(t, /Cadastro\s*Em análise|Publicação\s*Perfil/, 'não cai na lista simples de estados administrativos');
  } finally { await app.close(); }
});

/* ============================================================ 3. atualização administrativa ============================================================ */
test('atualização administrativa: aprovação e pagamento confirmados pela administração trocam a central pelo painel, sem recarregar a página', {skip}, async () => {
  const w = world(); const who = register(w, 'sync@example.test');
  business(w, who);
  const app = await openLegacy(w, who);
  try {
    const {page} = app;
    await assertActivation(app, 'antes');
    await page.evaluate(() => { window.__keep = 'mesma-pagina'; });
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));   // linha de base das revisões
    await page.waitForTimeout(200);
    patchUser(w, who, {approval_status: 'approved'});
    w.op('confirm_payment', who.id, Object.assign({amount_cents: 5990, method: 'pix', modality: 'period'}, period(-5)));
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await page.waitForFunction(() => !document.querySelector('.act') && /Seu dia/.test(document.getElementById('admin-content').innerText), null, {timeout: 15000});
    assert.equal(await page.evaluate(() => window.__keep), 'mesma-pagina');
    assert.match(await content(app), /Olá, Michel!/);
  } finally { await app.close(); }
});

/* ============================================================ 4. layout ============================================================ */
for (const width of [390, 768, 1280]) {
  test('layout ' + width + 'px: ordem e colunas da central, sem rolagem horizontal', {skip}, async () => {
    const w = world(); const who = register(w, 'layout' + width + '@example.test');
    business(w, who);
    const app = await openLegacy(w, who, {width});
    try {
      const {page} = app;
      await page.waitForSelector('.act');
      const box = sel => page.evaluate(s => { const r = document.querySelector(s).getBoundingClientRect(); return {l: r.left, r: r.right, t: r.top, b: r.bottom}; }, sel);
      const [main, cond, next, ben, hello] = await Promise.all(['.act-main', '.act-cond', '.act-next', '.act-ben', '.pro-hello'].map(box));
      assert.ok(hello.t < main.t, 'saudação primeiro');
      if (width >= 900) {
        assert.ok(cond.l > main.r - 2, 'assinatura à direita da central');
        assert.ok(next.t >= main.b - 2 && next.l < cond.l, 'próxima ação sob a central');
        assert.ok(ben.t >= Math.max(main.b, cond.b, next.b) - 2, 'benefícios abaixo, em largura total');
        const cols = await page.evaluate(() => new Set([...document.querySelectorAll('.act-ben .act-benefits li')].map(li => Math.round(li.getBoundingClientRect().left))).size);
        assert.equal(cols, 3, 'benefícios em 3 colunas');
      } else {
        assert.ok(main.t < cond.t && cond.t < next.t && next.t < ben.t, 'ordem móvel: central → assinatura → próxima ação → benefícios');
        assert.ok(Math.abs(main.l - cond.l) < 2, 'uma coluna');
      }
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth) <= 1, 'sem rolagem horizontal');
      await page.screenshot({path: evidence('activation-real-' + width + '.png'), fullPage: true});
      assert.deepEqual(app.errors, []);
    } finally { await app.close(); }
  });
}

/* ============================================================ 5. transporte HTTP (PWA): backend real + Worker real ============================================================ */
let browser, dist;
const ENVS = [];
test.before(async () => { if (skip) return; dist = pwa.buildTo('activation'); browser = await pwa.launchBrowser(); });
test.after(async () => {
  for (const e of ENVS) await e.stop().catch(() => {});
  if (browser) await browser.close().catch(() => {});
  if (dist) { fs.rmSync(dist, {recursive: true, force: true}); fs.rmSync(dist + '-meta', {recursive: true, force: true}); }
});
async function httpPanel(configure, width = 390, offer = OFFER) {
  const e = await pwa.startPwaEnv({dist}); ENVS.push(e);
  const ctx = await browser.newContext({viewport: {width, height: 900}, serviceWorkers: 'block'});
  const page = await ctx.newPage();
  const problems = [];
  page.on('pageerror', err => problems.push(err.message));
  e.world.propsStore.COMMERCIAL_POLICY_ACTIVE = 'true';
  const w = e.world; w.ctx = w.context; adminStub(w);
  if (offer) w.run('PlatformCommerce.run("t","a","op_cfg_' + String(++seq).padStart(12, '0') + '","settings","",Object.assign({},PlatformCommerce.settings(),' + JSON.stringify(offer) + '))');
  w.op = (action, id, payload = {}) => plain(w.run('PlatformCommerce.run("t","a","op_' + action + '_' + String(++seq).padStart(12, '0') + '","' + action + '","' + id + '",' + JSON.stringify(payload) + ')'));
  await page.goto(e.url + '/', {waitUntil: 'load'});
  await page.waitForFunction(() => window.__BOOT__ && document.getElementById('topbar') && document.getElementById('topbar').children.length > 0, null, {timeout: 20000});
  const email = 'http' + (++seq) + '@example.test';
  await page.evaluate(async p => { const r = await AgendaTransport.invoke('apiRegister', [p]); if (!r.ok) throw new Error(r.error.code); }, person(email));
  const code = lastCode();
  await page.evaluate(async d => { const r = await AgendaTransport.invoke('apiVerifyEmail', [d]); if (!r.ok) throw new Error(r.error.code); }, {email, code});
  const row = w.context.DB.readAll('USERS').find(u => u.email === email);
  const who = {id: row.user_id, email};
  if (configure) configure(w, who);
  await page.reload();
  await page.waitForSelector('[data-action="go-admin"]', {timeout: 20000});
  await page.click('[data-action="go-admin"]');
  await page.waitForSelector('#admin-content', {timeout: 20000});
  return {page, w, who, problems, close: () => ctx.close()};
}
test('transporte HTTP (PWA, backend real): recém-cadastrado vê a central; "Acompanhar ativação" leva à etapa; o pacote profissional só é pedido ao abrir o painel', {skip}, async () => {
  const h = await httpPanel((w, who) => { addService(w, who); hoursOn(w, who, true); }, 390, null);   // sem preço configurado
  try {
    const {page} = h;
    await page.waitForSelector('.act');
    const t = (await page.innerText('#admin-content')).replace(/[ \t]+/g, ' ');
    assert.match(t, /Bem-vindo, Michel!/); assert.match(t, /Ativação da sua conta/); assert.match(t, /Sua assinatura/); assert.match(t, /Próxima ação/); assert.match(t, /Benefícios da plataforma/);
    assert.match(t, /condições comerciais da sua assinatura estão sendo definidas/); assert.doesNotMatch(t, /Seu dia|Próximo atendimento/);
    assert.equal(await page.evaluate(() => typeof ProUI), 'object', 'pacote profissional carregado sob demanda pelo painel');
    await page.click('.bottom-nav [data-tab="agenda"]');
    await page.waitForSelector('#admin-content[data-route="agenda"]');
    assert.match(await page.innerText('#admin-status-slot'), /Sua conta está aguardando aprovação\.\s*Acompanhar ativação/);
    await page.evaluate(() => { window.__keep = 'mesma-pagina'; });
    await page.click('#admin-status-slot [data-action="activation-focus"]');
    await page.waitForSelector('#admin-content[data-route="overview"] .act');
    await page.waitForFunction(() => document.activeElement && document.activeElement.id === 'act-step-approval');
    assert.equal(await page.evaluate(() => window.__keep), 'mesma-pagina');
    await page.screenshot({path: evidence('activation-http-390.png'), fullPage: true});
    assert.deepEqual(h.problems, []);
  } finally { await h.close(); }
});
test('transporte HTTP (PWA, backend real): conta regularizada vê o painel operacional, sem central', {skip}, async () => {
  const h = await httpPanel((w, who) => {
    addService(w, who); hoursOn(w, who, true);
    w.ctx.DB.updateRowByKey('USERS', 'user_id', who.id, {approval_status: 'approved'});
    w.op('confirm_payment', who.id, Object.assign({amount_cents: 5990, method: 'pix', modality: 'period'}, period(-5)));
  });
  try {
    await h.page.waitForSelector('.pro-hello');
    assert.equal(await h.page.locator('.act').count(), 0);
    assert.match(await h.page.innerText('#admin-content'), /Seu dia/);
    assert.equal((await h.page.innerText('#admin-status-slot')).trim(), '');
    assert.deepEqual(h.problems, []);
  } finally { await h.close(); }
});
