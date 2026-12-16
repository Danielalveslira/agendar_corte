/**
 * Reformulação do perfil público e das avaliações: perfil compacto, página pública de avaliações, formulário com privacidade e
 * controle posterior do cliente. Somente google.script.run é simulado (testes locais de navegador, não do Apps Script implantado).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {open, ok, fail, unavailableReason} = require('./harness');
const {publicBoot, professional} = require('./fixtures');
const {CONTRAST, STRUCTURE} = require('./a11y-shared');

const skip = unavailableReason() || false;
const evidence = name => path.join(__dirname, 'evidence', name);
const TODAY = new Intl.DateTimeFormat('en-CA', {timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit'}).format(new Date());
const addDays = (date, n) => { const d = new Date(date + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const BIO = 'Barbeiro há 10 anos.\nEspecialista em degradê e barba.\nAtendo com hora marcada.\nAmbiente climatizado e café por conta da casa. Trabalho com produtos de alta qualidade e atendimento sem pressa para todos os clientes.';
const REP = {count: 3, average: 3.7, distribution: {1: 0, 2: 1, 3: 0, 4: 1, 5: 1},
  categories: {technical: {average: 4.0, count: 3}, expectation: {average: 3.7, count: 3}, service: {average: 4.3, count: 3}, environment: {average: 3.0, count: 3},
    hygiene: {average: 5.0, count: 3}, punctuality: {average: 2.5, count: 2}, value: {average: null, count: 0}}};
const PRO = professional({bio: BIO, address: 'Rua das Flores, 100 - Natal/RN', maps_url: 'https://maps.example.com/x', reputation: REP});
const comment = (n, extra = {}) => ({id: 'rv' + n, date: '2026-12-' + String(Math.max(1, 28 - n)).padStart(2, '0'), average: 4, text: 'Comentário número ' + n, ...extra});
const pageData = (items, {total = items.length, page = 1, has_more = false, sort = 'recent', state = 'ok', summary = REP} = {}) =>
  ok({professional: {slug: PRO.slug, name: PRO.name, specialty: PRO.specialty}, summary, comments: {items, total, page, has_more, sort}, state});

async function launch({width = 390, height = 800, theme, pro = PRO, handlers = {}} = {}) {
  const calls = [];
  const boot = publicBoot({today: TODAY, maxDate: addDays(TODAY, 40), selectedDate: TODAY, professional: pro, professionals: [pro]});
  boot.today = TODAY;
  const app = await open({template: 'Index', variables: {bootJson: JSON.stringify(boot)}, viewport: {width, height}, theme, touch: width < 768,
    rpc: async (name, args) => {
      calls.push({name, args});
      if (handlers[name]) return handlers[name](args);
      return ok(null);
    }});
  await app.page.waitForSelector('[data-action="open-pro-details"]');
  return {app, calls};
}
const profile = async ctx => { await ctx.app.page.click('[data-action="open-pro-details"]'); await ctx.app.page.waitForSelector('.cx-repcard'); };
const reviewsPage = async ctx => { await profile(ctx); await ctx.app.page.click('[data-action="open-pro-reviews"]'); await ctx.app.page.waitForSelector('.cx-pr-card, .cx-pr-empty'); };
const sheetText = page => page.locator('#modal-sheet').innerText();
const FIVE = [1, 2, 3, 4, 5].map(n => comment(n));

test('RV01 perfil compacto: bio com "Ler mais", reputação com estrelas proporcionais, sem comentários nem categorias nem denúncia', {skip}, async () => {
  const ctx = await launch();
  try {
    const {page} = ctx.app;
    await profile(ctx);
    const t = await sheetText(page);
    assert.match(t, /Perfil profissional/); assert.match(t, /3,7/); assert.match(t, /3 avaliações verificadas/); assert.match(t, /Ver todas as avaliações/);
    assert.match(t, /Como chegar/); assert.match(t, /Agendar atendimento/);
    assert.doesNotMatch(t, /Qualidade do corte|Denunciar|Comentário número/);
    assert.equal(await page.locator('.cx-starmeter').first().getAttribute('aria-label'), 'Nota 3,7 de 5 estrelas');
    assert.equal(await page.locator('.cx-starmeter').first().getAttribute('style'), '--pct:74.0%', '3,7 não vira 5 estrelas cheias');
    assert.ok(!ctx.calls.some(c => c.name === 'apiGetPublicReviews'), 'o perfil não carrega comentários');
    const more = page.locator('.cx-more');
    assert.equal(await more.getAttribute('aria-expanded'), 'false');
    assert.equal(await page.locator('#pro-bio').evaluate(el => getComputedStyle(el).whiteSpace), 'pre-line', 'quebras de linha preservadas');
    await more.click();
    assert.equal(await more.getAttribute('aria-expanded'), 'true'); assert.equal((await more.innerText()).trim(), 'Ler menos');
    assert.deepEqual(ctx.app.errors, []);
  } finally { await ctx.app.close(); }
});

test('RV02 perfil sem avaliações: mensagem própria, sem link e sem "0"', {skip}, async () => {
  const ctx = await launch({pro: {...PRO, reputation: {count: 0, average: null}, bio: 'Curta.'}});
  try {
    await profile(ctx);
    const t = await sheetText(ctx.app.page);
    assert.match(t, /Este profissional ainda não recebeu avaliações\./);
    assert.doesNotMatch(t, /Ver todas as avaliações|0,0|★/);
    assert.equal(await ctx.app.page.locator('.cx-more').count(), 0, 'bio curta não tem "Ler mais"');
  } finally { await ctx.app.close(); }
});

test('RV03 página pública: resumo, distribuição, 7 categorias, cartões anônimos, sem dados pessoais e voltar ao perfil', {skip}, async () => {
  const ctx = await launch({handlers: {apiGetPublicReviews: () => pageData(FIVE, {total: 5})}});
  try {
    const {page} = ctx.app;
    await reviewsPage(ctx);
    const call = ctx.calls.find(c => c.name === 'apiGetPublicReviews');
    assert.deepEqual(call.args, [PRO.slug, 'recent', 1]);
    const t = await sheetText(page);
    for (const label of ['Qualidade do corte', 'Resultado esperado', 'Atendimento', 'Ambiente', 'Higiene', 'Pontualidade', 'Custo-benefício', 'Desempenho por categoria', 'Distribuição das notas', 'Comentários públicos'])
      assert.ok(t.includes(label), label);
    assert.equal(await page.locator('.cx-cats li').count(), 7);
    assert.equal(await page.locator('.cx-dist li').count(), 5);
    assert.equal(await page.locator('.cx-pr-card').count(), 5);
    assert.equal(await page.locator('.cx-pr-card strong', {hasText: 'Cliente verificado'}).count(), 5);
    assert.match(t, /Todos os comentários disponíveis foram exibidos\./);
    assert.equal(await page.locator('[data-action="pro-reviews-more"]').count(), 0);
    assert.doesNotMatch(t, /@|\+55|u1\b|João/);
    await page.screenshot({path: evidence('reviews-page-390.png')});
    await page.click('[data-action="pro-reviews-back"]');
    await page.waitForSelector('.cx-repcard');
    assert.equal(await page.evaluate(() => document.activeElement && document.activeElement.dataset.action), 'open-pro-reviews', 'o foco volta ao link de origem');
    assert.deepEqual(ctx.app.errors, []);
  } finally { await ctx.app.close(); }
});

test('RV04 estados vazios distintos na página pública', {skip}, async () => {
  const none = await launch({handlers: {apiGetPublicReviews: () => pageData([], {state: 'no_reviews', summary: {count: 0, average: null, distribution: {}, categories: {}}})}});
  try {
    await reviewsPage(none);
    assert.match(await sheetText(none.app.page), /Este profissional ainda não recebeu avaliações\./);
  } finally { await none.app.close(); }
  const some = await launch({handlers: {apiGetPublicReviews: () => pageData([], {state: 'no_public_comments'})}});
  try {
    await reviewsPage(some);
    const t = await sheetText(some.app.page);
    assert.match(t, /possui avaliações verificadas, mas ainda não há comentários públicos disponíveis\./);
    assert.match(t, /3,7/);
  } finally { await some.app.close(); }
});

test('RV05 "Carregar mais": 5 por vez, sem duplicar, sem requisições concorrentes, preserva a rolagem e termina com mensagem', {skip}, async () => {
  let release;
  const gate = new Promise(r => { release = r; });
  const pages = [];
  const ctx = await launch({height: 600, handlers: {apiGetPublicReviews: async args => {
    pages.push(args[2]);
    if (args[2] === 1) return pageData([1, 2, 3, 4, 5].map(n => comment(n)), {total: 8, has_more: true});
    await gate;
    return pageData([5, 6, 7, 8].map(n => comment(n)), {total: 8, page: 2, has_more: false});
  }}});
  try {
    const {page} = ctx.app;
    await reviewsPage(ctx);
    assert.equal(await page.locator('.cx-pr-card').count(), 5);
    await page.locator('[data-action="pro-reviews-more"]').scrollIntoViewIfNeeded();
    const before = await page.evaluate(() => document.getElementById('modal-sheet').scrollTop || window.scrollY);
    await page.click('[data-action="pro-reviews-more"]');
    await page.waitForSelector('[data-action="pro-reviews-more"][disabled]');
    await page.evaluate(() => document.querySelector('[data-action="pro-reviews-more"]').removeAttribute('disabled'));
    await page.evaluate(() => document.querySelector('[data-action="pro-reviews-more"]').click());
    release();
    await page.waitForFunction(() => document.querySelectorAll('.cx-pr-card').length === 8);
    assert.deepEqual(pages, [1, 2], 'uma única consulta para a página 2');
    const ids = await page.$$eval('.cx-pr-card', els => els.map(e => e.dataset.review));
    assert.equal(new Set(ids).size, 8, 'sem duplicatas (a resposta repetia o item 5)');
    const after = await page.evaluate(() => document.getElementById('modal-sheet').scrollTop || window.scrollY);
    assert.ok(Math.abs(after - before) < 200, 'rolagem preservada ' + before + ' → ' + after);
    assert.match(await sheetText(page), /Todos os comentários disponíveis foram exibidos\./);
    assert.deepEqual(ctx.app.errors, []);
  } finally { await ctx.app.close(); }
});

test('RV06 ordenação no servidor: troca de ordem consulta a página 1 e descarta resposta antiga atrasada', {skip}, async () => {
  let releaseOld;
  const slow = new Promise(r => { releaseOld = r; });
  const ctx = await launch({handlers: {apiGetPublicReviews: async args => {
    if (args[1] === 'recent') return pageData([comment(1, {text: 'Mais recente'})], {sort: 'recent'});
    if (args[1] === 'high') { await slow; return pageData([comment(2, {text: 'Resposta ATRASADA de maior nota', average: 5})], {sort: 'high'}); }
    return pageData([comment(3, {text: 'Menor nota', average: 1})], {sort: 'low'});
  }}});
  try {
    const {page} = ctx.app;
    await reviewsPage(ctx);
    assert.match(await sheetText(page), /Mais recente/);
    await page.selectOption('#pr-sort', 'high');
    await page.selectOption('#pr-sort', 'low');
    await page.waitForFunction(() => /Menor nota/.test(document.getElementById('pr-list').innerText));
    releaseOld();
    await page.waitForTimeout(150);
    const t = await page.locator('#pr-list').innerText();
    assert.doesNotMatch(t, /ATRASADA/, 'resposta de outra ordenação não pode sobrescrever a lista');
    assert.equal(await page.locator('#pr-sort').inputValue(), 'low');
    assert.deepEqual(ctx.calls.filter(c => c.name === 'apiGetPublicReviews').map(c => c.args[1] + ':' + c.args[2]), ['recent:1', 'high:1', 'low:1']);
  } finally { await ctx.app.close(); }
});

test('RV07 menu ⋮ por teclado: abre, foca "Denunciar", Esc fecha e devolve o foco; Esc sem menu volta ao perfil', {skip}, async () => {
  const ctx = await launch({handlers: {apiGetPublicReviews: () => pageData([comment(1)])}});
  try {
    const {page} = ctx.app;
    await reviewsPage(ctx);
    const button = page.locator('.cx-menu-btn').first();
    await button.focus();
    await page.keyboard.press('Enter');
    assert.equal(await button.getAttribute('aria-expanded'), 'true');
    assert.equal(await page.evaluate(() => document.activeElement.getAttribute('role')), 'menuitem');
    await page.keyboard.press('Escape');
    assert.equal(await button.getAttribute('aria-expanded'), 'false');
    assert.equal(await page.evaluate(() => document.activeElement === document.querySelector('.cx-menu-btn')), true);
    assert.equal(await page.locator('.cx-pr-title').count(), 1, 'ainda na página de avaliações');
    await page.keyboard.press('Escape');
    await page.waitForSelector('.cx-repcard');
    assert.deepEqual(ctx.app.errors, []);
  } finally { await ctx.app.close(); }
});

test('RV08 denunciar: visitante é orientado a entrar e nenhuma denúncia é enviada', {skip}, async () => {
  const ctx = await launch({handlers: {apiGetPublicReviews: () => pageData([comment(1), comment(2)], {total: 2})}});
  try {
    const {page} = ctx.app;
    await reviewsPage(ctx);
    await page.locator('.cx-menu-btn').first().click();
    await page.click('.cx-menu-pop:not([hidden]) [data-action="report-review"]');
    await page.waitForFunction(() => /Entre na sua conta para denunciar/.test(document.body.innerText));
    assert.ok(!ctx.calls.some(c => c.name === 'apiReportReview'));
  } finally { await ctx.app.close(); }
});

test('RV09 texto do comentário é sempre texto: HTML injetado não executa e "Ler mais" aparece em comentários longos', {skip}, async () => {
  const long = 'Atendimento excelente. '.repeat(30);
  const ctx = await launch({handlers: {apiGetPublicReviews: () => pageData([comment(1, {text: '<img src=x onerror="window.__xss=1"><b>negrito</b>'}), comment(2, {text: long})], {total: 2})}});
  try {
    const {page} = ctx.app;
    await reviewsPage(ctx);
    assert.equal(await page.evaluate(() => window.__xss), undefined);
    assert.equal(await page.locator('.cx-pr-card img, .cx-pr-card b').count(), 0);
    assert.match(await page.locator('.cx-pr-card').first().innerText(), /<img src=x/);
    assert.equal(await page.locator('.cx-pr-card .cx-more').count(), 1);
    await page.locator('.cx-pr-card .cx-more').click();
    assert.equal(await page.locator('.cx-pr-card .cx-more').getAttribute('aria-expanded'), 'true');
  } finally { await ctx.app.close(); }
});

test('RV10 falha ao carregar: mensagem com nova tentativa que funciona', {skip}, async () => {
  let failing = true;
  const ctx = await launch({handlers: {apiGetPublicReviews: () => failing ? fail('SERVER_ERROR', 'x') : pageData([comment(1)])}});
  try {
    const {page} = ctx.app;
    await profile(ctx);
    await page.click('[data-action="open-pro-reviews"]');
    await page.waitForSelector('[data-action="pro-reviews-retry"]');
    assert.match(await sheetText(page), /Não foi possível carregar as avaliações/);
    failing = false;
    await page.click('[data-action="pro-reviews-retry"]');
    await page.waitForSelector('.cx-pr-card');
  } finally { await ctx.app.close(); }
});

for (const width of [320, 360, 375, 390, 414, 430, 768, 1024, 1280, 1440, 1920]) {
  test(`RV11 sem rolagem horizontal no perfil e na página de avaliações (${width}px)`, {skip}, async () => {
    const ctx = await launch({width, height: width < 768 ? 800 : 900, handlers: {apiGetPublicReviews: () => pageData([...FIVE, comment(6, {text: 'Palavra'.repeat(60)})], {total: 6})}});
    try {
      const {page} = ctx.app;
      await profile(ctx);
      const overflow = () => page.evaluate(() => ({doc: document.documentElement.scrollWidth - innerWidth, sheet: (() => { const s = document.getElementById('modal-sheet'); return s.scrollWidth - s.clientWidth; })()}));
      let m = await overflow(); assert.ok(m.doc <= 0 && m.sheet <= 0, 'perfil ' + JSON.stringify(m));
      if (width === 390 || width === 1280) await page.screenshot({path: evidence('profile-compact-' + width + '.png')});
      await page.click('[data-action="open-pro-reviews"]'); await page.waitForSelector('.cx-pr-card');
      m = await overflow(); assert.ok(m.doc <= 0 && m.sheet <= 0, 'avaliações ' + JSON.stringify(m));
      if (width === 1280) {
        assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.cx-pr-grid')).gridTemplateColumns.split(' ').length), 2, 'duas colunas no desktop');
      }
      if (width === 320) assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.cx-pr-grid')).gridTemplateColumns.split(' ').length), 1, 'uma coluna no celular');
      if (width === 390 || width === 1280) await page.screenshot({path: evidence('reviews-page-' + width + '.png')});
      assert.deepEqual(ctx.app.errors, []);
    } finally { await ctx.app.close(); }
  });
}

for (const theme of ['light', 'dark']) {
  test(`RV12 acessibilidade (${theme}): contraste AA, nomes acessíveis e alvos de toque da página pública`, {skip}, async () => {
    const ctx = await launch({theme, handlers: {apiGetPublicReviews: () => pageData(FIVE, {total: 5})}});
    try {
      const {page} = ctx.app;
      await reviewsPage(ctx);
      assert.deepEqual(await page.evaluate(CONTRAST, '#modal-sheet *'), []);
      assert.deepEqual((await page.evaluate(STRUCTURE, {roots: '#modal-sheet', main: '#modal-sheet'})).filter(x => !/h1 vis/.test(x)), []);
      const small = await page.$$eval('#modal-sheet button, #modal-sheet select', els => els.filter(e => { const r = e.getBoundingClientRect(); return r.width && (r.height < 44 || r.width < 44); }).map(e => e.className + '|' + e.textContent.trim().slice(0, 20)));
      assert.deepEqual(small, [], 'alvos menores que 44px');
      await profile({app: ctx.app}).catch(() => {});
      assert.ok(await page.evaluate(() => !!document.querySelector('[role="img"][aria-label^="Nota"]')));
    } finally { await ctx.app.close(); }
  });
}

/* ---------- Formulário, privacidade e retirada de consentimento ---------- */
const client = {user_id: 'u1', role: 'client', name: 'João Silva', email: 'joao@example.com', phone: '84999990000'};
const AID = 'apt_rv01';
const detail = (review = null) => ({appointment_id: AID, service_name: 'Corte tradicional', date: addDays(TODAY, -1), professional: {name: PRO.name, photo_url: '', slug: PRO.slug}, eligible: true, review});
async function launchClient({handlers = {}, width = 390} = {}) {
  const calls = [];
  const boot = publicBoot({today: TODAY, maxDate: addDays(TODAY, 40), selectedDate: TODAY});
  boot.today = TODAY; boot.deepLink = {view: 'review', appointment: AID};
  const app = await open({template: 'Index', variables: {bootJson: JSON.stringify(boot)}, viewport: {width, height: 900}, touch: width < 768, session: {agenda_corte_auth_token: 'tok'},
    rpc: async (name, args) => {
      calls.push({name, args});
      if (handlers[name]) return handlers[name](args);
      if (name === 'apiGetSessionBoot') return ok({user: client, activeBooking: null, bookings: [], catalog: null, reviewSummary: {pending: 1, history: 0}});
      if (name === 'apiGetMyReviews') return ok({kind: 'pending', items: [], page: 1, has_more: false, total: 0, summary: {pending: 1, history: 0}});
      return ok(null);
    }});
  return {app, calls};
}
const saved = (visibility, optIn) => ({review: {id: 'rev1', appointment_id: AID, scores: {technical: 5}, average: 5, comment: 'Ótimo', visibility, can_withdraw: optIn, comment_public_opt_in: optIn}, professional_id: 'p', reputation: null, replayed: false});

test('RV13 formulário: nenhuma estrela pré-marcada; privacidade escondida sem comentário; padrão "Manter privado"; opções excludentes', {skip}, async () => {
  const {app} = await launchClient({handlers: {apiGetMyReviewDetail: () => ok(detail())}});
  try {
    const {page} = app;
    await page.waitForSelector('#form-client-review');
    assert.equal(await page.locator('#form-client-review input[type="radio"][value]:checked:not([name="comment_visibility"]):not([value=""])').count(), 0, 'sem 5 estrelas automáticas');
    assert.equal(await page.locator('#review-privacy').isVisible(), false);
    assert.equal(await page.locator('#review-counter').isVisible(), false);
    assert.match(await page.locator('#review-progress').innerText(), /0 de 7 categorias avaliadas/);
    await page.fill('#form-client-review textarea[name="comment"]', 'Gostei muito');
    assert.equal(await page.locator('#review-privacy').isVisible(), true);
    assert.equal(await page.locator('#review-counter').isVisible(), true);
    assert.match(await page.locator('#review-counter').innerText(), /12 \/ 1000/);
    assert.equal(await page.locator('input[name="comment_visibility"][value="private"]').isChecked(), true, 'padrão privado');
    assert.equal(await page.locator('input[name="comment_visibility"][value="public"]').isChecked(), false, 'consentimento nunca pré-marcado');
    const t = await page.locator('#review-privacy').innerText();
    assert.match(t, /Compartilhar publicamente[\s\S]*será publicado anonimamente no perfil do profissional assim que você enviar/);
    assert.match(t, /Manter privado[\s\S]*somente para o profissional avaliado e a administração autorizada/);
    assert.match(await page.locator('#form-client-review').innerText(), /Independentemente da escolha, suas notas serão consideradas no cálculo da reputação do profissional/);
    await page.check('input[name="comment_visibility"][value="public"]');
    assert.equal(await page.locator('input[name="comment_visibility"][value="private"]').isChecked(), false);
    await page.fill('#form-client-review textarea[name="comment"]', '');
    assert.equal(await page.locator('#review-privacy').isVisible(), false, 'sem texto, esconde de novo');
    await page.screenshot({path: evidence('review-form-390.png')});
  } finally { await app.close(); }
});

test('RV14 envio: payload reflete a escolha (público só com comentário), mensagem vem do estado gravado e a nota sem categoria é barrada', {skip}, async () => {
  const sent = [];
  const {app, calls} = await launchClient({handlers: {apiGetMyReviewDetail: () => ok(detail()), apiSaveReview: args => { sent.push(args[2]); return ok(saved(sent.length === 1 ? 'public' : 'private', sent.length === 1)); }}});
  try {
    const {page} = app;
    await page.waitForSelector('#form-client-review');
    await page.click('#form-client-review button[type="submit"]');
    await page.waitForFunction(() => /Avalie pelo menos uma categoria/.test(document.body.innerText));
    assert.equal(calls.filter(c => c.name === 'apiSaveReview').length, 0, 'validação antes de enviar');
    await page.check('#form-client-review input[name="technical"][value="5"]', {force: true});
    await page.fill('#form-client-review textarea[name="comment"]', 'Gostei muito');
    await page.check('input[name="comment_visibility"][value="public"]');
    await page.click('#form-client-review button[type="submit"]');
    await page.waitForFunction(() => /comentário publicado anonimamente no perfil do profissional/.test(document.body.innerText));
    assert.equal(sent[0].comment_public_opt_in, true);
    assert.equal(sent[0].comment, 'Gostei muito');
  } finally { await app.close(); }
  const second = await launchClient({handlers: {apiGetMyReviewDetail: () => ok(detail()), apiSaveReview: args => { sent.push(args[2]); return ok(saved('private', false)); }}});
  try {
    const {page} = second.app;
    await page.waitForSelector('#form-client-review');
    await page.check('#form-client-review input[name="technical"][value="4"]', {force: true});
    await page.fill('#form-client-review textarea[name="comment"]', 'Reservado');
    await page.click('#form-client-review button[type="submit"]');
    await page.waitForFunction(() => /Seu comentário ficará privado/.test(document.body.innerText));
    assert.equal(sent[1].comment_public_opt_in, false, 'padrão privado');
    // Marcou "público", apagou o texto e enviou só as notas: nenhum consentimento é enviado.
  } finally { await second.app.close(); }
  const third = await launchClient({handlers: {apiGetMyReviewDetail: () => ok(detail()), apiSaveReview: args => { sent.push(args[2]); return ok({...saved('none', false), review: {...saved('none', false).review, comment: ''}}); }}});
  try {
    const {page} = third.app;
    await page.waitForSelector('#form-client-review');
    await page.check('#form-client-review input[name="technical"][value="4"]', {force: true});
    await page.fill('#form-client-review textarea[name="comment"]', 'x');
    await page.check('input[name="comment_visibility"][value="public"]');
    await page.fill('#form-client-review textarea[name="comment"]', '');
    await page.click('#form-client-review button[type="submit"]');
    await page.waitForFunction(() => /Avaliação enviada com sucesso/.test(document.body.innerText));
    assert.equal(sent[2].comment_public_opt_in, false);
    assert.equal(sent[2].comment, '');
  } finally { await third.app.close(); }
});

test('RV15 falha temporária no envio mantém notas, comentário e escolha de privacidade preenchidos', {skip}, async () => {
  const {app} = await launchClient({handlers: {apiGetMyReviewDetail: () => ok(detail()), apiSaveReview: () => fail('INVALID_INPUT', 'Falha de validação do servidor.')}});
  try {
    const {page} = app;
    await page.waitForSelector('#form-client-review');
    await page.check('#form-client-review input[name="technical"][value="5"]', {force: true});
    await page.fill('#form-client-review textarea[name="comment"]', 'Texto que não pode sumir');
    await page.check('input[name="comment_visibility"][value="public"]');
    await page.click('#form-client-review button[type="submit"]');
    await page.waitForFunction(() => /Falha de validação do servidor/.test(document.body.innerText));
    assert.equal(await page.inputValue('#form-client-review textarea[name="comment"]'), 'Texto que não pode sumir');
    assert.equal(await page.locator('input[name="comment_visibility"][value="public"]').isChecked(), true);
    assert.equal(await page.locator('#form-client-review input[name="technical"][value="5"]').isChecked(), true);
  } finally { await app.close(); }
});

test('RV16 "Tornar comentário privado": confirmação, chamada única, estado atualizado, notas intactas; cancelar não chama o servidor', {skip}, async () => {
  const review = {id: 'rev1', appointment_id: AID, scores: {technical: 5, expectation: 4, service: null, environment: null, hygiene: null, punctuality: null, value: null}, average: 4.5,
    comment: 'Comentário público', comment_status: 'public', visibility: 'public', can_withdraw: true, comment_public_opt_in: true};
  const {app, calls} = await launchClient({handlers: {apiGetMyReviewDetail: () => ok(detail(review)),
    apiWithdrawReviewConsent: args => { assert.equal(args[1], AID); return ok({changed: true, professional_id: 'p', review: {...review, visibility: 'private', can_withdraw: false, comment_status: 'private', comment_public_opt_in: false}}); }}});
  try {
    const {page} = app;
    await page.waitForSelector('.review-readonly');
    assert.match(await page.locator('#review-visibility').innerText(), /publicado anonimamente/);
    await page.click('[data-action="review-withdraw-ask"]');
    const dialogText = await page.locator('.review-confirm').innerText();
    assert.match(dialogText, /Seu comentário deixará de aparecer publicamente\. Suas notas não serão alteradas\./);
    await page.click('[data-action="review-withdraw-cancel"]');
    assert.equal(calls.filter(c => c.name === 'apiWithdrawReviewConsent').length, 0);
    await page.click('[data-action="review-withdraw-ask"]');
    await page.click('[data-action="review-withdraw-confirm"]');
    await page.waitForFunction(() => /Comentário privado — visível somente/.test(document.getElementById('review-visibility').innerText));
    assert.equal(calls.filter(c => c.name === 'apiWithdrawReviewConsent').length, 1);
    assert.equal(await page.locator('[data-action="review-withdraw-ask"]').count(), 0, 'não há como voltar a publicar na v1');
    assert.match(await page.locator('.review-readonly').innerText(), /Comentário público/, 'o texto do comentário é preservado');
    assert.match(await page.locator('.review-readonly').innerText(), /4,5/, 'notas intactas');
    assert.match(await page.locator('.review-readonly').innerText(), /não podem ser editados/);
    await page.screenshot({path: evidence('review-detail-390.png')});
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('RV17 comentário privado ou sem comentário não oferece a ação; pendente e removido têm rótulos próprios', {skip}, async () => {
  for (const [visibility, can, expected] of [['private', false, /Comentário privado/], ['public', true, /Comentário publicado anonimamente/], ['pending', true, /em conferência/], ['removed', false, /removido pela moderação/], ['none', false, /Sem comentário/]]) {
    const review = {id: 'rev1', appointment_id: AID, scores: {technical: 5}, average: 5, comment: visibility === 'none' ? '' : 'Texto', comment_status: 'private', visibility, can_withdraw: can};
    const {app} = await launchClient({handlers: {apiGetMyReviewDetail: () => ok(detail(review))}});
    try {
      await app.page.waitForSelector('.review-readonly');
      assert.match(await app.page.locator('#review-visibility').innerText(), expected, visibility);
      assert.equal(await app.page.locator('[data-action="review-withdraw-ask"]').count(), can ? 1 : 0, visibility);
      if (visibility === 'removed') assert.equal(await app.page.locator('.review-comment-text').count(), 0, 'comentário removido não é reexibido');
    } finally { await app.close(); }
  }
});
