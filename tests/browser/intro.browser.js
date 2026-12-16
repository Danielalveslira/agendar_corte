/**
 * Abertura do app (prompt de continuação, §4): não há mais apresentação animada. O conteúdo essencial aparece assim que existe,
 * nada cobre a tela, nada espera um temporizador e a interação é liberada no primeiro quadro útil.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {open, ok, unavailableReason} = require('./harness');
const {publicBoot} = require('./fixtures');

const skip = unavailableReason() || false;
const openApp = (extra = {}) => open({template: 'Index', variables: {bootJson: JSON.stringify({...publicBoot(), ...(extra.boot || {})})}, viewport: {width: 390, height: 800},
  touch: true, rpc: async () => ok(null), ...extra.options});

test('abertura: não existe apresentação animada nem camada que cubra o app', {skip}, async () => {
  const app = await openApp();
  try {
    const {page} = app;
    await page.waitForSelector('#bottom-nav [data-tab="home"]');
    assert.equal(await page.locator('#app-intro').count(), 0);
    assert.equal(await page.evaluate(() => document.getAnimations().filter(a => a.effect && a.effect.target && a.effect.target.closest && a.effect.target.closest('#app-intro')).length), 0);
    // nenhum elemento fixo de tela cheia por cima do app: o ponto central responde ao conteúdo, não a uma camada
    const top = await page.evaluate(() => { const el = document.elementFromPoint(innerWidth / 2, innerHeight / 2); const cs = el && getComputedStyle(el); return {id: el && el.id, fixed: !!(cs && cs.position === 'fixed' && el.getBoundingClientRect().height >= innerHeight - 1)}; });
    assert.equal(top.fixed, false, 'sem camada fixa cobrindo a tela: ' + JSON.stringify(top));
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('abertura: o app já responde ao toque assim que a Início renderiza (sem esperar animação nem temporizador)', {skip}, async () => {
  const app = await openApp();
  try {
    const {page} = app;
    await page.waitForSelector('#bottom-nav [data-tab="assistant"]');
    const started = Date.now();
    await page.locator('#bottom-nav [data-tab="agenda"]').first().click({timeout: 1500});
    await page.waitForSelector('#calendar-content', {timeout: 1500});
    assert.ok(Date.now() - started < 1500, 'interação imediata');
  } finally { await app.close(); }
});

test('abertura: com movimento reduzido ou armazenamento bloqueado o app abre igual', {skip}, async () => {
  const app = await openApp({options: {init: "Object.defineProperty(window, 'localStorage', {get() { throw new DOMException('blocked', 'SecurityError'); }, configurable: true});"}});
  try {
    const {page} = app;
    await page.emulateMedia({reducedMotion: 'reduce'});
    await page.reload();
    await page.waitForSelector('#bottom-nav [data-tab="home"]');
    assert.ok((await page.locator('#main-view').innerHTML()).length > 50);
  } finally { await app.close(); }
});

test('abertura: link de consulta de agendamento (initialCode) abre direto', {skip}, async () => {
  const app = await openApp({boot: {initialCode: 'ABC12345'}});
  try { assert.equal(await app.page.locator('#app-intro').count(), 0); } finally { await app.close(); }
});

test('abertura: o código do app não carrega Intro nem usa temporizador para liberar a tela', {skip}, () => {
  const root = path.join(__dirname, '..', '..');
  const index = fs.readFileSync(path.join(root, 'Index.html'), 'utf8');
  assert.doesNotMatch(index, /include_\('Intro'\)/);
  assert.equal(fs.existsSync(path.join(root, 'Intro.html')), false);
  for (const file of ['Scripts.html', 'Components.html', 'frontend/loader.js']) assert.doesNotMatch(fs.readFileSync(path.join(root, file), 'utf8'), /intro:done|app-intro/, file);
});
