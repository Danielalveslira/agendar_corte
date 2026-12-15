/**
 * Resultados → Minhas avaliações (painel do profissional): REGRESSÃO da tela reformulada.
 *
 * O que as suítes anteriores não pegavam: usavam avaliações montadas à mão (sem `scores`, sem `visibility`) e só conferiam texto. Aqui:
 *   • BACKEND REAL (todos os .gs em vm, planilhas em memória) + INTERFACE REAL, nos dois transportes:
 *       – tradicional: Index.html com google.script.run ligado às funções api* reais;
 *       – PWA: build estático + Worker real + gateway real (transporte HTTP, mesmos estilos do pacote);
 *   • o que se verifica é o DOM EFETIVAMENTE RENDERIZADO: estilos computados e geometria (sobreposição, overflow, tamanho de fonte, área de toque,
 *     marcadores de lista), nas larguras 320/360/390/768/1024/1280/1920, nos temas claro e escuro;
 *   • contratos antigos/incompletos (sem `scores`, `sort`, `visibility`) são simulados sobre a resposta real.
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
const {CONTRAST, STRUCTURE} = require('./a11y-shared');

const skip = unavailableReason() || false;
const evidence = name => path.join(__dirname, 'evidence', name);
const plain = v => JSON.parse(JSON.stringify(v));
const FIELDS = ['technical', 'expectation', 'service', 'environment', 'hygiene', 'punctuality', 'value'];
const LABELS = ['Qualidade do corte', 'Resultado esperado', 'Atendimento', 'Ambiente', 'Higiene', 'Pontualidade', 'Custo-benefício'];
const WIDTHS = [320, 360, 390, 768, 1024, 1280, 1920];
let seq = 0;

/* ------------------------------------------------------------- backend real ------------------------------------------------------------- */
const person = (email, name) => ({role: 'professional', name, email, phone: '(84) 99888-7766', birth_date: '1990-06-15', state: 'RN', city: 'Natal',
  ibge_city_code: '2408102', specialty: 'Cortes clássicos', address: 'Av. Brigadeiro Everaldo Breves, 200', password: 'senhasegura123'});
const lastCode = () => (/(\d{6})/.exec(mailbox[mailbox.length - 1].body) || [])[1];
/** Política comercial desligada + coorte legada + aprovada: conta regularizada (a Home é o painel operacional; não é isso que se testa aqui). */
const regularize = (ctx, id) => ctx.DB.updateRowByKey('USERS', 'user_id', id, {approval_status: 'approved', commercial_cohort: 'legacy'});
function register(ctx, email, name = 'Pedro Pessoa de Lira') {
  const r = plain(ctx.apiRegister(person(email, name))); assert.equal(r.ok, true, JSON.stringify(r));
  const v = plain(ctx.apiVerifyEmail({email, code: lastCode()})); assert.equal(v.ok, true, JSON.stringify(v));
  regularize(ctx, v.data.user.user_id);
  return {token: v.data.authToken, id: v.data.user.user_id, email};
}
function world() {
  const w = loadGatewayWorld(); w.propsStore.COMMERCIAL_POLICY_ACTIVE = 'false';
  return w;
}
/** Visibilidade → colunas reais (consentimento + moderação), como o backend as grava. */
const VIS = {none: ['', 'private', 'false'], public: ['x', 'public', 'true'], pending: ['x', 'private', 'true'], private: ['x', 'private', 'false'], reported: ['x', 'reported', 'true'], removed: ['x', 'hidden', 'true']};
/** Semeia avaliações: `s` = sete notas na ordem de FIELDS (null = categoria não avaliada); `v` = visibilidade; `d` = dia (ordem cronológica). */
function seed(ctx, proId, list) {
  list.forEach(item => {
    const n = ++seq, ap = 'apt_' + n, day = String(item.d || (n % 27) + 1).padStart(2, '0'), vis = VIS[item.v || 'none'];
    ctx.DB.appendRows('APPOINTMENTS', [{appointment_id: ap, user_id: proId, client_user_id: 'cli_' + n, customer_name: 'Cliente ' + n, customer_phone: '+5584900000000', appointment_date: '2026-11-' + day,
      start_time: '09:00', end_time: '09:30', status: 'completed', service_id: 's1', service_name: 'Corte', created_at: '2026-11-01T00:00:00', updated_at: '2026-11-01T00:00:00'}]);
    const row = {id: 'rv_' + n, appointment_id: ap, user_id: proId, client_user_id: 'cli_' + n, comment: item.c == null ? (vis[0] ? 'Comentário ' + n : '') : item.c,
      comment_status: vis[1], comment_public_opt_in: vis[2], review_status: 'active', created_at: '2026-12-' + day + 'T10:00:00', updated_at: '2026-12-' + day + 'T10:00:00'};
    FIELDS.forEach((f, i) => { row[f] = item.s[i] == null ? '' : String(item.s[i]); });
    if (item.v === 'none') row.comment = '';
    ctx.DB.appendRows('REVIEWS', [row]);
  });
}
/** Conjunto de referência: médias de categoria 4,3 · 4,3 · 4,0 · 3,3 · 4,3 · 4,0 · 4,0; geral 4,2; faixas 5→2, 4→1, 3→1. */
const SET4 = [
  {s: [5, 5, 4, 4, 5, 5, 5], v: 'public', c: 'Excelente!', d: 10},
  {s: [4, 4, 4, 3, 5, null, null], v: 'private', c: 'Um pouco caro, mas vale a pena. O ambiente poderia ser melhor.', d: 11},
  {s: [3, 3, 3, 3, 3, 3, 3], v: 'none', d: 12},
  {s: [5, 5, 5, null, null, null, null], v: 'none', d: 13}
];

/* ------------------------------------------------------------- abertura (transporte tradicional) ------------------------------------------------------------- */
async function openLegacy(w, who, {width = 390, theme = 'light', rpc} = {}) {
  const calls = [];
  const app = await open({template: 'Index', variables: {bootJson: JSON.stringify(plain(w.context.buildPublicBoot_({})))}, viewport: {width, height: 900}, touch: width < 768, theme,
    session: {agenda_corte_auth_token: who.token},
    rpc: async (name, args) => {
      calls.push([name, args]);
      const real = plain(w.context[name].apply(null, args));
      const out = rpc ? await rpc(name, args, real) : undefined;
      return out === undefined ? real : out;
    }});
  app.calls = calls;
  await app.page.click('text=Painel'); await app.page.waitForSelector('#admin-content');
  await goReviews(app.page);
  return app;
}
async function goReviews(page) {
  const nav = page.locator('.bottom-nav [data-tab="analytics"]');
  if (await nav.count()) await nav.first().click(); else { await page.click('.bottom-nav [data-tab="more"]'); await page.click('[data-tab="analytics"]'); }
  await page.waitForSelector('.analytics-reviews-link'); await page.click('.analytics-reviews-link');
  await page.waitForSelector('.rv-stats, .pro-empty-state');
}
const norm = x => String(x).replace(/\s+/g, ' ').replace(/\s*:\s*/g, ': ').trim();
const text = page => page.innerText('#admin-content').then(t => t.replace(/[ \t]+/g, ' '));
const reviewCalls = app => app.calls.filter(c => c[0] === 'apiGetProfessionalReviews').map(c => c[1].slice(1));

/* ------------------------------------------------------------- medições de geometria / estilo computado ------------------------------------------------------------- */
/** Devolve a lista de violações; vazia = tela sã. Verifica o que o navegador RENDERIZOU, não o HTML gerado. */
const audit = page => page.evaluate(() => {
  const bad = [], root = document.querySelector('.rv');
  if (!root) return ['sem .rv'];
  const vis = e => { const r = e.getBoundingClientRect(), cs = getComputedStyle(e); return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none'; };
  const rect = e => e.getBoundingClientRect();
  const sepX = (a, b, what) => { if (a && b && vis(a) && vis(b) && rect(a).right > rect(b).left + 0.5) bad.push('sobrepõe (horizontal): ' + what); };
  const sepY = (a, b, what) => { if (a && b && vis(a) && vis(b) && rect(a).bottom > rect(b).top + 0.5) bad.push('sobrepõe (vertical): ' + what); };
  if (document.documentElement.scrollWidth > window.innerWidth + 1) bad.push('rolagem horizontal ' + document.documentElement.scrollWidth + ' > ' + window.innerWidth);
  document.querySelectorAll('.rv-stat').forEach(s => sepY(s.querySelector('.rv-eyebrow'), s.querySelector('.rv-big-row'), 'rótulo × valor'));
  document.querySelectorAll('.rv-stat .rv-big-row').forEach(r => { const big = r.querySelector('.rv-big'), of = r.querySelector('.rv-of'); if (of && rect(big).top < rect(r).top - 1) bad.push('valor fora da linha'); });
  document.querySelectorAll('.rv-cat-head').forEach(h => sepX(h.querySelector('.rv-cat-name'), h.querySelector('.rv-cat-val'), 'categoria × nota'));
  document.querySelectorAll('.rv-card-head').forEach(h => sepX(h.querySelector('.rv-who'), h.querySelector('.rv-score'), 'cliente × nota'));
  document.querySelectorAll('.rv-dist-row').forEach(r => { sepX(r.children[0], r.children[1], 'faixa × barra'); sepX(r.children[1], r.children[2], 'barra × quantidade'); });
  document.querySelectorAll('.rv-score-row').forEach(r => { if (vis(r)) sepX(r.children[0], r.children[r.children.length - 1], 'linha de nota'); });
  // texto legível: nada relevante abaixo de 12 px
  root.querySelectorAll('*').forEach(e => {
    if (!vis(e) || e.closest('.sr-only')) return;
    const own = [...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim());
    if (own && parseFloat(getComputedStyle(e).fontSize) < 12) bad.push('fonte ' + getComputedStyle(e).fontSize + ' em "' + e.textContent.trim().slice(0, 30) + '"');
  });
  // áreas de toque
  root.querySelectorAll('.rv-seg-btn, .rv-toggle, .rv-select, [data-action="reviews-more"]').forEach(e => { if (vis(e) && rect(e).height < 43.5) bad.push('área de toque ' + Math.round(rect(e).height) + 'px em ' + e.className); });
  // sem marcadores de lista nem estilo nativo
  root.querySelectorAll('ul, ol').forEach(l => { if (getComputedStyle(l).listStyleType !== 'none') bad.push('marcador de lista em ' + l.className); });
  root.querySelectorAll('button, select').forEach(e => { const cs = getComputedStyle(e); if (e.matches('.rv-seg-btn, .rv-toggle, .rv-select') && cs.fontFamily === 'Arial') bad.push('fonte nativa em ' + e.className); });
  // nada cortado
  root.querySelectorAll('.rv-cat-name, .rv-comment, .rv-insight-main, .rv-who strong, .rv-prelim, .rv-sub').forEach(e => { if (vis(e) && e.scrollWidth > e.clientWidth + 1) bad.push('texto cortado: ' + e.className); });
  return bad;
});
const cols = (page, a, b) => page.evaluate(([x, y]) => { const A = document.querySelector(x).getBoundingClientRect(), B = document.querySelector(y).getBoundingClientRect(); return {aL: A.left, aT: A.top, aW: A.width, bL: B.left, bT: B.top, bW: B.width}; }, [a, b]);

/* ============================================================ 1. dados reais → tela ============================================================ */
test('backend real: resumo, desempenho, distribuição, pontos fortes e cartões com as notas REAIS de cada avaliação (nunca "Não se aplica" onde há nota)', {skip}, async () => {
  const w = world(), who = register(w.context, 'rev1@example.test');
  seed(w.context, who.id, SET4);
  const app = await openLegacy(w, who);
  try {
    const {page} = app, t = await text(page);
    // indicadores principais: rótulo ACIMA do valor, valores pt-BR com uma casa
    assert.match(t, /NOTA GERAL\s*4,2\s*de 5/i); assert.match(t, /AVALIAÇÕES VERIFICADAS\s*4\s/i);
    assert.equal(await page.locator('.rv-stat').count(), 2);
    assert.equal(await page.locator('.rv-stat .cx-starmeter').count(), 1);
    assert.equal(await page.locator('.rv-stat .cx-starmeter').getAttribute('style').then(s => /--pct:\s*84\.0%/.test(s)), true, 'estrelas proporcionais a 4,2');
    // sete categorias, com a nota real de cada uma, barra proporcional e faixa de cor (4,0+ verde · 3,0–3,9 amarelo)
    assert.equal(await page.locator('.rv-cat').count(), 7);
    const cats = await page.evaluate(() => [...document.querySelectorAll('.rv-cat')].map(c => [c.querySelector('.rv-cat-name').textContent, c.querySelector('.rv-cat-val').textContent.trim(), c.className.replace('rv-cat ', ''), c.querySelector('.rv-bar > span').style.width]));
    assert.deepEqual(cats, [['Qualidade do corte', '4,3', 'is-good', '86%'], ['Resultado esperado', '4,3', 'is-good', '86%'], ['Atendimento', '4,0', 'is-good', '80%'], ['Ambiente', '3,3', 'is-fair', '66%'],
      ['Higiene', '4,3', 'is-good', '86%'], ['Pontualidade', '4,0', 'is-good', '80%'], ['Custo-benefício', '4,0', 'is-good', '80%']]);
    // a cor sai de variáveis diferentes por faixa (não depende só de a classe existir)
    const fill = sel => page.evaluate(s => getComputedStyle(document.querySelector(s + ' .rv-bar > span')).backgroundColor, sel);
    assert.notEqual(await fill('.rv-cat.is-good'), await fill('.rv-cat.is-fair'));
    // distribuição: quantidade, percentual sobre o total válido e soma = total
    const dist = await page.evaluate(() => [...document.querySelectorAll('.rv-dist-row')].map(r => [r.children[0].textContent.replace(/\s+/g, ' ').trim(), r.querySelector('.rv-dist-meta strong').textContent, r.querySelector('.rv-pct').textContent, r.querySelector('.rv-bar > span').style.width]));
    assert.deepEqual(dist.map(d => d.slice(1)), [['2', '50%', '50%'], ['1', '25%', '25%'], ['1', '25%', '25%'], ['0', '0%', '0%'], ['0', '0%', '0%']]);
    assert.equal(dist.reduce((a, d) => a + Number(d[1]), 0), 4, 'a soma das faixas é o total de avaliações elegíveis');
    assert.match(t, /1 avaliação\b/); assert.match(t, /2 avaliações\b/);
    assert.match(t, /arredondada para o inteiro mais próximo/, 'critério de agrupamento documentado na tela');
    // ponto forte (empate lista todas) e oportunidade; poucas avaliações → preliminar
    assert.match(t, /PONTO FORTE\s*Qualidade do corte, Resultado esperado e Higiene — 4,3/i);
    assert.match(t, /OPORTUNIDADE DE MELHORIA\s*Ambiente — 3,3/i);
    assert.match(t, /Indicadores preliminares: baseados em 4 avaliações/);
    // cartões: nota individual, data dd/mm/aaaa, comentário/ausência, visibilidade real, sem dados pessoais
    assert.equal(await page.locator('.rv-card').count(), 4);
    const cards = await page.evaluate(() => [...document.querySelectorAll('.rv-card')].map(c => ({who: c.querySelector('.rv-who strong').textContent, date: c.querySelector('.rv-date').textContent, score: c.querySelector('.rv-score strong').textContent,
      body: c.innerText.replace(/\s+/g, ' ')})));
    assert.deepEqual(cards.map(c => [c.who, c.date, c.score]), [['Cliente verificado', '13/12/2026', '5,0'], ['Cliente verificado', '12/12/2026', '3,0'], ['Cliente verificado', '11/12/2026', '4,0'], ['Cliente verificado', '10/12/2026', '4,7']]);
    assert.match(cards[0].body, /Nenhum comentário enviado\./); assert.doesNotMatch(cards[0].body, /Visibilidade/, 'sem comentário não há estado de privacidade inventado');
    assert.match(cards[2].body, /Visibilidade: Feedback privado/); assert.match(cards[3].body, /Visibilidade: Comentário público/);
    assert.doesNotMatch(t, /Cliente \d|cli_|@example|\+55/, 'sem dados pessoais');
    // expansão dentro do próprio card, sem consulta ao backend, com as notas reais
    const before = app.calls.length;
    const toggle = page.locator('.rv-card').nth(3).locator('.rv-toggle'), panel = page.locator('.rv-card').nth(3).locator('.rv-scores');
    assert.equal(await panel.isVisible(), false); assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
    await toggle.click();
    assert.equal(await panel.isVisible(), true); assert.equal(await toggle.getAttribute('aria-expanded'), 'true'); assert.match(await toggle.innerText(), /Ocultar notas por categoria/);
    const rows = await panel.locator('.rv-score-row').evaluateAll(rs => rs.map(r => r.innerText)).then(a => a.map(norm));
    assert.deepEqual(rows, ['Qualidade do corte: 5,0', 'Resultado esperado: 5,0', 'Atendimento: 4,0', 'Ambiente: 4,0', 'Higiene: 5,0', 'Pontualidade: 5,0', 'Custo-benefício: 5,0']);
    // avaliação com categorias não avaliadas: "Não se aplica" SOMENTE nelas
    await page.locator('.rv-card').nth(0).locator('.rv-toggle').click();
    assert.deepEqual(await page.locator('.rv-card').nth(0).locator('.rv-score-row').evaluateAll(rs => rs.map(r => r.innerText)).then(a => a.map(norm)),
      ['Qualidade do corte: 5,0', 'Resultado esperado: 5,0', 'Atendimento: 5,0', 'Ambiente: Não se aplica', 'Higiene: Não se aplica', 'Pontualidade: Não se aplica', 'Custo-benefício: Não se aplica']);
    assert.equal(app.calls.length, before, 'expandir não consulta o backend');
    // recolher; o estado de expansão sobrevive a uma nova renderização
    await toggle.click(); assert.equal(await panel.isVisible(), false);
    await page.locator('.rv-card').nth(1).locator('.rv-toggle').click();
    await page.click('[data-action="reviews-filter"][data-filter="all"]');   // mesmo filtro: nada a refazer
    assert.equal(await page.locator('.rv-card').nth(1).locator('.rv-scores').isVisible(), true);
    assert.deepEqual(await audit(page), []);
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

/* ============================================================ 2. filtros, ordenação, paginação ============================================================ */
test('backend real: filtros segmentados, ordenação sobre TODAS as avaliações, "Carregar mais" de 5 em 5 e respostas antigas descartadas', {skip}, async () => {
  const w = world(), who = register(w.context, 'rev2@example.test');
  const marks = [5, 1, 3, 4, 2, 5, 3, 1, 4, 2, 5, 3];   // 12 avaliações: a maior e a menor nota NÃO estão entre as 5 mais recentes
  seed(w.context, who.id, marks.map((m, i) => ({s: [m, m, m, null, null, null, null], v: ['public', 'private', 'pending', 'none'][i % 4], d: i + 1})));
  let gate = null;
  const app = await openLegacy(w, who, {rpc: async (name, args, real) => { if (name === 'apiGetProfessionalReviews' && args[2] === 'private' && gate) { await gate; } return undefined; }});
  try {
    const {page} = app;
    assert.equal(await page.locator('.rv-card').count(), 5, 'inicia com 5');
    assert.match(await text(page), /Exibindo 5 de 12 avaliações/);
    assert.deepEqual(reviewCalls(app), [[1, 'all', 'recent']]);
    // carregar mais, sem repetir
    await page.click('[data-action="reviews-more"]'); await page.waitForFunction(() => document.querySelectorAll('.rv-card').length === 10);
    await page.click('[data-action="reviews-more"]'); await page.waitForFunction(() => document.querySelectorAll('.rv-card').length === 12);
    assert.equal(await page.locator('[data-action="reviews-more"]').count(), 0);
    assert.equal(new Set(await page.locator('.rv-card').evaluateAll(c => c.map(x => x.dataset.review))).size, 12);
    assert.match(await text(page), /Exibindo 12 de 12 avaliações/);
    // ordenação: servidor, todas as avaliações, antes de paginar
    await page.selectOption('#rv-sort', 'high'); await page.waitForFunction(() => document.querySelectorAll('.rv-card').length === 5 && document.querySelector('.rv-score strong').textContent === '5,0');
    assert.deepEqual(await page.locator('.rv-score strong').allInnerTexts(), ['5,0', '5,0', '5,0', '4,0', '4,0'], 'maiores notas de TODO o conjunto na primeira página');
    assert.equal(await page.locator('#rv-sort').inputValue(), 'high');
    await page.selectOption('#rv-sort', 'low'); await page.waitForFunction(() => document.querySelector('.rv-score strong').textContent === '1,0');
    assert.deepEqual(await page.locator('.rv-score strong').allInnerTexts(), ['1,0', '1,0', '2,0', '2,0', '3,0']);
    await page.click('[data-action="reviews-more"]'); await page.waitForFunction(() => document.querySelectorAll('.rv-card').length === 10);
    assert.deepEqual(reviewCalls(app).at(-1), [2, 'all', 'low'], 'a próxima página mantém filtro e ordem');
    // filtros: estado visível, contagem e conteúdo reais; pendente ≠ privado
    assert.equal(await page.locator('[data-filter="all"]').getAttribute('aria-pressed'), 'true');
    assert.match(await page.locator('.rv-seg').innerText(), /Todas\s*12[\s\S]*Públicas\s*6[\s\S]*Privadas\s*3/);
    await page.click('[data-filter="private"]'); await page.waitForFunction(() => document.querySelectorAll('.rv-card').length === 3);
    assert.equal(await page.locator('[data-filter="private"]').getAttribute('aria-pressed'), 'true'); assert.equal(await page.locator('[data-filter="all"]').getAttribute('aria-pressed'), 'false');
    assert.equal(await page.locator('#rv-sort').inputValue(), 'low', 'a ordem escolhida é preservada ao trocar o filtro');
    assert.equal(await page.evaluate(() => document.activeElement && document.activeElement.dataset.filter), 'private', 'o foco permanece no filtro escolhido');
    const vis = await page.locator('.rv-vis').allInnerTexts(); assert.ok(vis.every(v => /Feedback privado/.test(v)), vis.join('|'));
    await page.click('[data-filter="public"]'); await page.waitForFunction(() => document.querySelectorAll('.rv-card').length === 5);
    assert.ok((await page.locator('.rv-vis').allInnerTexts()).every(v => /Comentário público|aguardando moderação|em análise/.test(v)));
    assert.equal(await page.locator('.rv-vis.is-pending').count() > 0, true, 'pendente de moderação aparece em Públicas, não em Privadas');
    // navegação por teclado: os filtros são botões focáveis e acionáveis por Enter/Espaço
    await page.focus('[data-filter="all"]'); await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelector('[data-filter="all"]').getAttribute('aria-pressed') === 'true');
    // resposta antiga é descartada: o usuário pede "Privadas" (lenta) e logo em seguida "Públicas"
    let release; gate = new Promise(r => { release = r; });
    await page.click('[data-filter="private"]'); await page.waitForTimeout(50);
    gate = null; await page.click('[data-filter="public"]'); await page.waitForFunction(() => document.querySelector('[data-filter="public"]').getAttribute('aria-pressed') === 'true' && document.querySelectorAll('.rv-card').length === 5);
    release(); await page.waitForTimeout(200);
    assert.equal(await page.locator('[data-filter="public"]').getAttribute('aria-pressed'), 'true');
    assert.ok((await page.locator('.rv-vis').allInnerTexts()).every(v => !/Feedback privado/.test(v)), 'resposta antiga não sobrescreve a atual');
    // o estado (filtro + ordem) sobrevive a sair da tela e voltar
    await page.click('[data-action="admin-back"]'); await page.waitForSelector('.analytics-reviews-link'); await page.click('.analytics-reviews-link'); await page.waitForSelector('.rv-stats');
    assert.equal(await page.locator('#rv-sort').inputValue(), 'low'); assert.equal(await page.locator('[data-filter="public"]').getAttribute('aria-pressed'), 'true');
    assert.deepEqual(await audit(page), []); assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

/* ============================================================ 3. contratos antigos e incompletos ============================================================ */
test('contrato antigo/incompleto: sem `scores` = "Indisponível" (nunca "Não se aplica" nem zero); null = "Não se aplica"; resposta sem `sort`/`filters` continua legível', {skip}, async () => {
  const w = world(), who = register(w.context, 'rev3@example.test');
  seed(w.context, who.id, SET4);
  const strip = (name, args, real) => {
    if (name !== 'apiGetProfessionalReviews') return undefined;
    const data = real.data;
    delete data.sort; delete data.summary.filters;                       // backend de geração anterior
    data.items.forEach((it, i) => { if (i === 0) delete it.scores; if (i === 1) it.scores = {technical: 4}; if (i === 2) it.scores = {technical: 'x', expectation: 0, service: 9, environment: null, hygiene: undefined, punctuality: 4, value: true}; });
    return real;
  };
  const app = await openLegacy(w, who, {rpc: strip});
  try {
    const {page} = app;
    const rowsOf = async n => { await page.locator('.rv-card').nth(n).locator('.rv-toggle').click(); return page.locator('.rv-card').nth(n).locator('.rv-score-row').evaluateAll(rs => rs.map(r => r.innerText)).then(a => a.map(norm)); };
    const r0 = await rowsOf(0);
    assert.ok(r0.every(r => /: Indisponível$/.test(r)), r0.join('|'));
    assert.doesNotMatch(r0.join('|'), /Não se aplica|0,0/);
    assert.match(await page.locator('.rv-card').nth(0).locator('.rv-note').innerText(), /servidor não enviou as notas desta avaliação/);
    const r1 = await rowsOf(1);
    assert.equal(r1[0], 'Qualidade do corte: 4,0'); assert.ok(r1.slice(1).every(r => /: Indisponível$/.test(r)), 'categoria ausente do objeto = indisponível');
    const r2 = await rowsOf(2);
    assert.deepEqual(r2, ['Qualidade do corte: Indisponível', 'Resultado esperado: Indisponível', 'Atendimento: Indisponível', 'Ambiente: Não se aplica', 'Higiene: Indisponível', 'Pontualidade: 4,0', 'Custo-benefício: Indisponível']);
    assert.equal(await page.locator('.rv-card').nth(3).locator('.rv-toggle').count(), 1);
    // sem `filters` os botões não mostram contagem inventada; sem `sort` a ordem padrão é "Mais recentes"
    assert.equal(await page.locator('.rv-seg-n').count(), 0); assert.equal(await page.locator('#rv-sort').inputValue(), 'recent');
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('sem avaliações e com uma só avaliação: estado vazio sem nota negativa; amostra pequena nunca vira conclusão', {skip}, async () => {
  const w = world(), none = register(w.context, 'rev4@example.test');
  let app = await openLegacy(w, none);
  try {
    const t = await text(app.page);
    assert.match(t, /Você ainda não recebeu avaliações\./); assert.doesNotMatch(t, /0,0|Ponto forte|Oportunidade|Distribuição/i);
    assert.equal(await app.page.locator('.cx-starmeter').count(), 0);
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
  const one = register(w.context, 'rev5@example.test', 'Só Uma');
  seed(w.context, one.id, [{s: [4, null, null, null, null, null, null], v: 'none', d: 5}]);
  app = await openLegacy(w, one);
  try {
    const t = await text(app.page);
    assert.match(t, /Apenas uma categoria foi avaliada até agora\./); assert.match(t, /Indicadores preliminares: baseados em 1 avaliação\./);
    assert.doesNotMatch(t, /OPORTUNIDADE DE MELHORIA/i);
    assert.match(t, /Cliente que concluiu o atendimento/);
    assert.equal(await app.page.locator('.rv-cat.is-none').count(), 6, 'categorias sem dados ficam neutras');
    assert.match(await app.page.locator('.rv-cat.is-none').first().innerText(), /Sem dados/);
    assert.deepEqual(await audit(app.page), []);
  } finally { await app.close(); }
});

/* ============================================================ 4. geometria: larguras × temas ============================================================ */
for (const theme of ['light', 'dark']) {
  test(`geometria e estilos computados (${theme}): sem sobreposição, sem overflow, fontes ≥ 12px, toque ≥ 44px, sem marcadores — 320 a 1920 px`, {skip}, async () => {
    const w = world(), who = register(w.context, 'geo-' + theme + '@example.test');
    seed(w.context, who.id, SET4.concat([{s: [2, 2, 1, 2, 2, 2, 2], v: 'pending', c: 'Sem querer ofender '.repeat(30), d: 14}, {s: [5, 5, 5, 5, 5, 5, 5], v: 'removed', d: 15}, {s: [4, 4, 4, 4, 4, 4, 4], v: 'reported', d: 16}]));
    for (const width of WIDTHS) {
      const app = await openLegacy(w, who, {width, theme});
      try {
        const {page} = app;
        await page.locator('.rv-toggle').first().click();
        const issues = await audit(page);
        assert.deepEqual(issues, [], theme + ' ' + width + ': ' + issues.join(' | '));
        // dois indicadores sempre lado a lado (mesma linha), de 320 a 1920
        const st = await cols(page, '.rv-stat:nth-child(1)', '.rv-stat:nth-child(2)');
        assert.ok(Math.abs(st.aT - st.bT) < 2 && st.bL > st.aL, width + ': indicadores lado a lado');
        // análise: duas colunas só a partir de 900 px; no celular categorias → distribuição
        const an = await cols(page, '.rv-cats-panel', '.rv-dist-panel');
        if (width >= 900) { assert.ok(Math.abs(an.aT - an.bT) < 2 && an.bL > an.aL && an.aW > an.bW, width + ': categorias (larga) e distribuição lado a lado'); }
        else { assert.ok(Math.abs(an.aL - an.bL) < 2 && an.bT > an.aT, width + ': uma coluna, categorias antes da distribuição'); }
        const ins = await page.evaluate(() => [...document.querySelectorAll('.rv-insight')].map(i => Math.round(i.getBoundingClientRect().left)));
        assert.equal(new Set(ins).size, width >= 700 ? 2 : 1, width + ': insights em ' + (width >= 700 ? 2 : 1) + ' coluna(s)');
        // ordem móvel: cabeçalho → indicadores → desempenho → distribuição → insights → filtros → cartões → paginação
        const order = await page.evaluate(() => ['.rv-stats', '.rv-cats-panel', '.rv-dist-panel', '.rv-insights', '.rv-toolbar', '.rv-list'].map(s => Math.round(document.querySelector(s).getBoundingClientRect().top + scrollY)));
        if (width < 900) assert.deepEqual(order, [...order].sort((a, b) => a - b), width + ': ordem vertical');
        // filtros: o selecionado se distingue dos demais por estilo computado (não só por atributo)
        const seg = await page.evaluate(() => { const [on, off] = [document.querySelector('.rv-seg-btn[aria-pressed="true"]'), document.querySelector('.rv-seg-btn[aria-pressed="false"]')].map(b => getComputedStyle(b));
          return {onBg: on.backgroundColor, offBg: off.backgroundColor, onShadow: on.boxShadow, offShadow: off.boxShadow, radius: on.borderRadius, onW: on.fontWeight, offW: off.fontWeight}; });
        assert.notEqual(seg.onBg, seg.offBg); assert.notEqual(seg.onShadow, seg.offShadow); assert.ok(parseFloat(seg.radius) >= 20 && Number(seg.onW) > Number(seg.offW), JSON.stringify(seg));
        if ([390, 1280].includes(width)) await page.screenshot({path: evidence(`reviews-pro-${width}-${theme}.png`), fullPage: true});
        assert.deepEqual(app.errors, []);
      } finally { await app.close(); }
    }
  });
}

/* acessibilidade medida na tela REAL (contraste calculado sobre estilos computados + nomes acessíveis), com cartão expandido e todos os estados de moderação */
for (const theme of ['light', 'dark']) {
  test(`acessibilidade (${theme}): contraste AA, nomes acessíveis, cabeçalhos e controles de expansão/filtro/ordem coerentes`, {skip}, async () => {
    const w = world(), who = register(w.context, 'a11y-' + theme + '@example.test');
    seed(w.context, who.id, SET4.concat([{s: [2, 2, 1, 2, 2, 2, 2], v: 'pending', d: 14}, {s: [5, 5, 5, 5, 5, 5, 5], v: 'removed', d: 15}, {s: [4, 4, 4, 4, 4, 4, 4], v: 'reported', d: 16}]));
    for (const width of [390, 1280]) {
      const app = await openLegacy(w, who, {width, theme});
      try {
        const {page} = app;
        await page.locator('.rv-toggle').nth(0).click(); await page.locator('.rv-toggle').nth(2).click();
        const issues = [...(await page.evaluate(CONTRAST)).map(x => 'contraste: ' + x), ...(await page.evaluate(STRUCTURE)).map(x => 'estrutura: ' + x)];
        assert.deepEqual(issues, [], theme + ' ' + width);
        // semântica: um h1, seções com h2, estados em atributos ARIA (não só visuais)
        const sem = await page.evaluate(() => ({h1: document.querySelectorAll('#admin-content h1').length, h2: [...document.querySelectorAll('#admin-content h2')].map(h => h.textContent.trim()),
          pressed: [...document.querySelectorAll('.rv-seg-btn')].map(b => b.getAttribute('aria-pressed')), exp: [...document.querySelectorAll('.rv-toggle')].map(b => [b.getAttribute('aria-expanded'), !!document.getElementById(b.getAttribute('aria-controls'))]),
          label: document.querySelector('label[for="rv-sort"]') && document.querySelector('label[for="rv-sort"]').textContent, groups: document.querySelectorAll('.rv-seg[role="group"][aria-label]').length}));
        assert.equal(sem.h1, 1); assert.deepEqual(sem.h2, ['Desempenho por categoria', 'Distribuição das notas', 'Feedbacks dos clientes']);
        assert.equal(sem.pressed.filter(x => x === 'true').length, 1); assert.ok(sem.exp.every(([, linked]) => linked), 'cada botão aponta para o seu painel'); assert.equal(sem.exp.filter(([e]) => e === 'true').length, 2);
        assert.equal(sem.label, 'Ordenar por'); assert.equal(sem.groups, 1);
        // foco visível nos controles novos
        for (const sel of ['.rv-seg-btn', '.rv-select', '.rv-toggle']) {
          await page.focus(sel); await page.keyboard.press('Shift+Tab'); await page.keyboard.press('Tab');
          const o = await page.evaluate(() => { const cs = getComputedStyle(document.activeElement); return [cs.outlineStyle, parseFloat(cs.outlineWidth)]; });
          assert.ok(o[0] !== 'none' && o[1] >= 2, sel + ' sem anel de foco: ' + o.join(' '));
        }
      } finally { await app.close(); }
    }
  });
}

/* ============================================================ 5. privacidade, isolamento e página pública ============================================================ */
test('privacidade: outro profissional nunca aparece; HTML do cliente é texto; privado/pendente/removido nunca vão à página pública (backend real)', {skip}, async () => {
  const w = world(), a = register(w.context, 'priv-a@example.test', 'Alice Barbeira'), b = register(w.context, 'priv-b@example.test', 'Bruno Barbeiro');
  seed(w.context, a.id, [
    {s: [5, 5, 5, 5, 5, 5, 5], v: 'public', c: 'Ótima <img src=x onerror=alert(1)> **negrito**', d: 3},
    {s: [2, 2, 2, 2, 2, 2, 2], v: 'private', c: 'PRIVADO-DA-ALICE', d: 4},
    {s: [3, 3, 3, 3, 3, 3, 3], v: 'pending', c: 'PENDENTE-DA-ALICE', d: 5},
    {s: [4, 4, 4, 4, 4, 4, 4], v: 'removed', c: 'REMOVIDO-DA-ALICE', d: 6}]);
  seed(w.context, b.id, [{s: [1, 1, 1, 1, 1, 1, 1], v: 'public', c: 'SEGREDO-DO-BRUNO', d: 7}]);
  const app = await openLegacy(w, a);
  try {
    const {page} = app, t = await text(page);
    assert.doesNotMatch(t, /SEGREDO-DO-BRUNO/); assert.match(t, /\b4 avaliações verificadas|AVALIAÇÕES VERIFICADAS\s*4/i, 'só as 4 da própria conta');
    assert.equal(await page.locator('.rv-card img').count(), 0, 'comentário é texto, nunca HTML');
    assert.match(await page.locator('.rv-comment').filter({hasText: 'Ótima'}).innerText(), /<img src=x onerror=alert\(1\)> \*\*negrito\*\*/);
    assert.match(t, /PRIVADO-DA-ALICE/, 'o dono vê o que é privado');
    assert.doesNotMatch(t, /REMOVIDO-DA-ALICE/, 'comentário removido pela moderação não é reexibido');
    assert.match(t, /Comentário removido pela moderação/);
    assert.ok(!app.calls.some(c => JSON.stringify(c[1]).includes(b.id)), 'nenhuma chamada leva o id de outro profissional');
    // a mesma conta, vista como VISITANTE, na página pública de avaliações
    const slug = w.context.Users.findById(a.id, true).slug;
    for (const width of [390, 1280]) {
      const pub = await open({template: 'Index', variables: {bootJson: JSON.stringify(plain(w.context.buildPublicBoot_({p: slug})))}, viewport: {width, height: 900}, touch: width < 768,
        rpc: async (name, args) => plain(w.context[name].apply(null, args))});
      try {
        await pub.page.waitForSelector('[data-action="open-pro-details"]'); await pub.page.click('[data-action="open-pro-details"]'); await pub.page.waitForSelector('.cx-repcard');
        await pub.page.click('[data-action="open-pro-reviews"]'); await pub.page.waitForSelector('.cx-pr-card');
        const pt = await pub.page.locator('#modal-sheet').innerText();
        assert.match(pt, /Ótima/); for (const x of ['PRIVADO-DA-ALICE', 'PENDENTE-DA-ALICE', 'REMOVIDO-DA-ALICE', 'SEGREDO-DO-BRUNO']) assert.equal(pt.includes(x), false, x + ' vazou na página pública');
        const m = await pub.page.evaluate(() => ({sw: document.documentElement.scrollWidth, iw: innerWidth, ssw: document.querySelector('#modal-sheet').scrollWidth, scw: document.querySelector('#modal-sheet').clientWidth}));
        assert.ok(m.sw <= m.iw + 1 && m.ssw <= m.scw + 1, 'sem rolagem horizontal na página pública (' + width + ')');
        const overlap = await pub.page.evaluate(() => [...document.querySelectorAll('.cx-pr-card')].filter(c => { const h = c.querySelector('.cx-pr-cardhead'); const [l, r] = [h.children[0].getBoundingClientRect(), h.children[1].getBoundingClientRect()]; return l.right > r.left + .5; }).length);
        assert.equal(overlap, 0, 'cabeçalho do cartão público sem sobreposição');
        if (width === 1280) await pub.page.screenshot({path: evidence('reviews-public-1280.png')});
        assert.deepEqual(pub.errors, []);
      } finally { await pub.close(); }
    }
  } finally { await app.close(); }
});

/* ============================================================ 6. regras puras (faixas, distribuição, ponto forte/oportunidade) ============================================================ */
test('regras da tela: faixas de cor, distribuição e insights deterministas (empate, vazio, uma categoria, amostra pequena)', {skip}, async () => {
  const w = world(), who = register(w.context, 'rules@example.test');
  const app = await openLegacy(w, who);
  try {
    const r = await app.page.evaluate(() => {
      const U = ProUI, c = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, {average: v, count: v == null ? 0 : 3}]));
      return {
        tones: [5, 4.5, 4.04, 3.96, 3.95, 3.9, 3.04, 2.95, 2.94, 1, null, NaN, undefined, '4'].map(v => U.scoreTone(v)),
        dist: U.reviewDistribution({1: 0, 2: 0, 3: 1, 4: 1, 5: 2}), distEmpty: U.reviewDistribution(null), distThird: U.reviewDistribution({1: 1, 2: 1, 3: 1}).rows.map(x => x.pct),
        ok: U.reviewInsights(c({technical: 4.5, expectation: 3.3, service: 4.5, environment: 3.3, hygiene: 4}), 12),
        flat: U.reviewInsights(c({technical: 4, service: 4}), 12), single: U.reviewInsights(c({technical: 4}), 2), none: U.reviewInsights(c({technical: null}), 0), garbage: U.reviewInsights({technical: {average: 'x', count: 3}, service: {average: null, count: 5}}, 3)
      };
    });
    assert.deepEqual(r.tones, ['good', 'good', 'good', 'good', 'good', 'fair', 'fair', 'fair', 'low', 'low', 'none', 'none', 'none', 'none'], 'faixas pela nota arredondada a uma casa: 3,95 → 4,0 verde; 2,95 → 3,0 amarelo; 2,94 → 2,9 vermelho');
    assert.deepEqual(r.dist.rows.map(x => [x.stars, x.count, x.pct]), [[5, 2, 50], [4, 1, 25], [3, 1, 25], [2, 0, 0], [1, 0, 0]]); assert.equal(r.dist.total, 4);
    assert.deepEqual(r.distEmpty.rows.map(x => x.pct), [0, 0, 0, 0, 0]); assert.equal(r.distEmpty.total, 0); assert.deepEqual(r.distThird, [0, 0, 33, 33, 33]);
    assert.deepEqual(r.ok.best, {value: 4.5, labels: ['Qualidade do corte', 'Atendimento']}); assert.deepEqual(r.ok.worst, {value: 3.3, labels: ['Resultado esperado', 'Ambiente']}); assert.equal(r.ok.preliminary, false);
    assert.equal(r.flat.kind, 'flat'); assert.equal(r.flat.single, false); assert.equal(r.single.kind, 'flat'); assert.equal(r.single.single, true); assert.equal(r.single.preliminary, true);
    assert.equal(r.none.kind, 'none'); assert.equal(r.garbage.kind, 'none', 'média inválida nunca vira categoria avaliada');
  } finally { await app.close(); }
});

/* ============================================================ 7. transporte HTTP (PWA): mesmos estilos, mesmo contrato ============================================================ */
let browser, dist;
const ENVS = [];
test.before(async () => { if (skip) return; dist = pwa.buildTo('reviews-dash'); browser = await pwa.launchBrowser(); });
test.after(async () => {
  for (const e of ENVS) await e.stop().catch(() => {});
  if (browser) await browser.close().catch(() => {});
  if (dist) { fs.rmSync(dist, {recursive: true, force: true}); fs.rmSync(dist + '-meta', {recursive: true, force: true}); }
});
async function httpPanel(width, theme) {
  const e = await pwa.startPwaEnv({dist}); ENVS.push(e);
  const ctx = await browser.newContext({viewport: {width, height: 900}, serviceWorkers: 'block', colorScheme: theme});
  const page = await ctx.newPage(), problems = [];
  page.on('pageerror', err => problems.push(err.message));
  e.world.propsStore.COMMERCIAL_POLICY_ACTIVE = 'false';
  await page.addInitScript(t => { try { localStorage.setItem('agenda_theme', t); } catch (_) {} }, theme);
  await page.goto(e.url + '/', {waitUntil: 'load'});
  await page.waitForFunction(() => window.__BOOT__ && document.getElementById('topbar') && document.getElementById('topbar').children.length > 0, null, {timeout: 20000});
  const email = 'httprev' + (++seq) + '@example.test';
  await page.evaluate(async p => { const r = await AgendaTransport.invoke('apiRegister', [p]); if (!r.ok) throw new Error(r.error.code); }, person(email, 'Pedro Pessoa de Lira'));
  await page.evaluate(async d => { const r = await AgendaTransport.invoke('apiVerifyEmail', [d]); if (!r.ok) throw new Error(r.error.code); }, {email, code: lastCode()});
  const row = e.world.context.DB.readAll('USERS').find(u => u.email === email);
  regularize(e.world.context, row.user_id); seed(e.world.context, row.user_id, SET4);
  await page.reload();
  await page.waitForSelector('[data-action="go-admin"]', {timeout: 20000}); await page.click('[data-action="go-admin"]'); await page.waitForSelector('#admin-content', {timeout: 20000});
  await goReviews(page);
  return {page, problems, world: e.world, close: () => ctx.close()};
}
for (const [width, theme] of [[390, 'light'], [1280, 'dark']]) {
  test(`transporte HTTP (PWA, backend real) ${width}px ${theme}: mesmos dados, mesmos estilos do pacote tradicional, ordenação e expansão funcionam`, {skip}, async () => {
    const h = await httpPanel(width, theme);
    try {
      const {page} = h, t = await text(page);
      assert.match(t, /NOTA GERAL\s*4,2/i); assert.match(t, /Ambiente — 3,3/); assert.equal(await page.locator('.rv-cat').count(), 7);
      assert.deepEqual(await audit(page), []);
      // os estilos chegaram ao build (não basta o HTML existir): raio do filtro, barra e marcadores
      const css = await page.evaluate(() => ({seg: getComputedStyle(document.querySelector('.rv-seg-btn')).borderRadius, bar: getComputedStyle(document.querySelector('.rv-bar')).height, ls: getComputedStyle(document.querySelector('.rv-cats')).listStyleType, sel: getComputedStyle(document.querySelector('.rv-select')).appearance}));
      assert.ok(parseFloat(css.seg) >= 20 && css.bar === '10px' && css.ls === 'none' && css.sel === 'none', JSON.stringify(css));
      await page.locator('.rv-toggle').nth(3).click();
      assert.deepEqual(await page.locator('.rv-card').nth(3).locator('.rv-score-row').evaluateAll(rs => rs.slice(0, 3).map(r => r.innerText)).then(a => a.map(norm)), ['Qualidade do corte: 5,0', 'Resultado esperado: 5,0', 'Atendimento: 4,0']);
      await page.selectOption('#rv-sort', 'low'); await page.waitForFunction(() => document.querySelector('.rv-score strong').textContent === '3,0');
      await page.click('[data-filter="private"]'); await page.waitForFunction(() => document.querySelectorAll('.rv-card').length === 1);
      assert.match(await page.locator('.rv-vis').first().innerText(), /Feedback privado/);
      await page.screenshot({path: evidence(`reviews-pro-http-${width}-${theme}.png`), fullPage: true});
      assert.deepEqual(h.problems, []);
    } finally { await h.close(); }
  });
}
