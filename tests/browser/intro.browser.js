const test = require('node:test');
const assert = require('node:assert/strict');
const {open, ok, unavailableReason} = require('./harness');
const {publicBoot} = require('./fixtures');

const skip = unavailableReason() || false;
const openIntro = (extra = {}) => open({template: 'Index', variables: {bootJson: JSON.stringify({...publicBoot(), ...(extra.boot || {})})}, viewport: {width: 390, height: 800},
  touch: true, intro: true, rpc: async () => ok(null), ...extra.options});

test('introdução: aparece na abertura, cobre o app e some ao ser pulada com toque', {skip}, async () => {
  const app = await openIntro();
  try {
    const {page} = app;
    assert.equal(await page.locator('#app-intro').isVisible(), true);
    assert.equal(await page.locator('#app-intro').getAttribute('aria-hidden'), 'true', 'decorativa: leitores de tela vão direto ao app');
    await page.waitForSelector('#app-intro .ai-scissors');
    const events = page.evaluate(() => new Promise(resolve => window.addEventListener('intro:done', () => resolve(true), {once: true})));
    await page.click('#app-intro');
    assert.equal(await events, true, 'dispara intro:done');
    await page.waitForSelector('#app-intro', {state: 'detached', timeout: 3000});
    assert.equal(await page.evaluate(() => Object.keys(localStorage).filter(k => /intro/.test(k)).length), 0, 'não depende de nenhuma marca em localStorage');
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('introdução: Esc também pula, e o app por baixo já responde (sem atraso de carregamento)', {skip}, async () => {
  const app = await openIntro();
  try {
    const {page} = app;
    await page.waitForSelector('#main-view');
    assert.ok((await page.locator('#main-view').innerHTML()).length > 50, 'o app renderiza enquanto a introdução toca');
    await page.keyboard.press('Escape');
    await page.waitForSelector('#app-intro', {state: 'detached', timeout: 3000});
  } finally { await app.close(); }
});

test('introdução: marca antiga de "já vista" não suprime, não existe na Tela de TV e não vaza estilos globais', {skip}, async () => {
  const seen = await openIntro({options: {local: {agenda_intro_seen: '1'}}});
  try { assert.equal(await seen.page.locator('#app-intro').count(), 1, 'a marca antiga agenda_intro_seen não impede mais a introdução'); } finally { await seen.close(); }
  const tv = await open({template: 'TvIndex', variables: {slugJson: JSON.stringify('rafael')}, viewport: {width: 1280, height: 720}, intro: true, rpc: async () => ({ok: false, error: {code: 'FORBIDDEN', message: 'x'}})});
  try { assert.equal(await tv.page.locator('#app-intro').count(), 0, 'a Tela de TV é uma página própria e nunca mostra a introdução'); } finally { await tv.close(); }
  const app = await openIntro();
  try {
    const {page} = app;
    const css = await page.evaluate(() => ({htmlOverflow: getComputedStyle(document.documentElement).overflow, bodyOverflow: getComputedStyle(document.body).overflow,
      shellMargin: getComputedStyle(document.getElementById('app-shell')).marginTop}));
    assert.notEqual(css.htmlOverflow, 'hidden'); assert.notEqual(css.bodyOverflow, 'hidden');
    assert.equal(css.shellMargin, '0px');
  } finally { await app.close(); }
});

test('introdução: movimento reduzido mostra a barra completa, sem animações, e termina sozinha', {skip}, async () => {
  const app = await openIntro();
  try {
    const {page} = app;
    await page.emulateMedia({reducedMotion: 'reduce'});
    await page.reload();
    await page.waitForSelector('#app-intro .ai-bar-fill');
    assert.equal(await page.evaluate(() => document.querySelector('#app-intro .ai-bar-fill').style.transform), 'scaleX(1)');
    assert.equal(await page.evaluate(() => document.querySelector('#app-intro .ai-sc').getAnimations().length), 0, 'sem animação da tesoura');
    await page.waitForSelector('#app-intro', {state: 'detached', timeout: 5000});
  } finally { await app.close(); }
});

test('introdução: não depende de recursos externos (nenhuma requisição além do próprio documento) e pular é imediato', {skip}, async () => {
  const app = await openIntro();
  try {
    const {page} = app;
    const external = [];
    page.on('request', request => { if (!/^(about:|data:|blob:)/.test(request.url()) && !request.url().startsWith('http://agenda.test') && !request.url().startsWith('https://agenda.test')) external.push(request.url()); });
    await page.waitForSelector('#app-intro .ai-scissors');
    const ms = await page.evaluate(() => new Promise(resolve => {
      const start = performance.now();
      window.addEventListener('intro:done', () => resolve(performance.now() - start), {once: true});
      document.getElementById('app-intro').click();
    }));
    assert.ok(ms < 100, 'pular dispara intro:done na hora (' + Math.round(ms) + ' ms)');
    await page.waitForSelector('#app-intro', {state: 'detached', timeout: 3000});
    assert.deepEqual(external, [], 'sem requisições externas');
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('introdução: tem teto de duração — se a animação travar (fontes que não carregam), sai sozinha em 2,5 s e libera o app', {skip}, async () => {
  const app = await openIntro({options: {clock: true, init: "Object.defineProperty(document, 'fonts', {value: {ready: new Promise(() => {})}, configurable: true});"}});
  try {
    const {page} = app;
    await page.waitForSelector('#app-intro .ai-scissors');
    await page.clock.runFor(2000);
    assert.equal(await page.locator('#app-intro').count(), 1, 'ainda presente antes do teto');
    await page.clock.runFor(1500);
    await page.waitForSelector('#app-intro', {state: 'detached', timeout: 3000});
  } finally { await app.close(); }
});

test('introdução: dura no máximo 1,5 s (animação completa + saída, sem interação) e libera o app', {skip}, async () => {
  const init = "new MutationObserver((_, o) => { const el = document.getElementById('app-intro'); if (el && !el.hidden) { window.__introShown = performance.now(); o.disconnect(); } }).observe(document, {subtree: true, childList: true, attributes: true, attributeFilter: ['hidden']});";
  const app = await openIntro({options: {init}});
  try {
    const {page} = app;
    const done = await page.evaluate(() => new Promise(resolve => window.addEventListener('intro:done', () => resolve(performance.now()), {once: true})));
    const shown = await page.evaluate(() => window.__introShown);
    assert.ok(shown > 0, 'início medido');
    assert.ok(done - shown <= 1400, 'intro:done ' + Math.round(done - shown) + ' ms após aparecer (+0,2 s de fade = limite de 1,5 s)');
    await page.waitForSelector('#app-intro', {state: 'detached', timeout: 2000});
  } finally { await app.close(); }
});

test('introdução: toca a CADA carga ou recarga — atualizar, nova sessão, login e logout', {skip}, async () => {
  const app = await openIntro();
  try {
    const {page} = app;
    assert.equal(await page.locator('#app-intro').count(), 1, 'primeira carga mostra');
    await page.click('#app-intro');
    await page.waitForSelector('#app-intro', {state: 'detached', timeout: 2000});
    const steps = [['atualizar a página', () => {}], ['nova sessão (sessionStorage vazio)', () => sessionStorage.clear()],
      ['após login', () => sessionStorage.setItem('agenda_corte_auth_token', 'tok')], ['após logout', () => sessionStorage.removeItem('agenda_corte_auth_token')]];
    for (const [label, prepare] of steps) {
      await page.evaluate(prepare);
      await page.reload();
      await page.waitForSelector('#app-intro .ai-scissors', {timeout: 3000});
      assert.equal(await page.locator('#app-intro').isVisible(), true, label);
      await page.click('#app-intro');
      await page.waitForSelector('#app-intro', {state: 'detached', timeout: 2000});
    }
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('introdução: toca sozinha em cada recarga e termina por conta própria (sem toque)', {skip}, async () => {
  const app = await openIntro();
  try {
    const {page} = app;
    for (let i = 0; i < 3; i++) {
      await page.waitForSelector('#app-intro .ai-scissors', {timeout: 3000});
      await page.waitForSelector('#app-intro', {state: 'detached', timeout: 4000});
      await page.reload();
    }
  } finally { await app.close(); }
});

test('introdução: com localStorage bloqueado também toca e não impede o acesso ao app', {skip}, async () => {
  const app = await openIntro({options: {init: "Object.defineProperty(window, 'localStorage', {get() { throw new DOMException('blocked', 'SecurityError'); }, configurable: true});"}});
  try {
    const {page} = app;
    await page.waitForSelector('#main-view');
    assert.equal(await page.locator('#app-intro').count(), 1, 'não depende de armazenamento');
    assert.ok((await page.locator('#main-view').innerHTML()).length > 50, 'o app renderiza normalmente');
    await page.waitForSelector('#app-intro', {state: 'detached', timeout: 4000});
  } finally { await app.close(); }
});

test('introdução: link de consulta de agendamento (initialCode) abre direto, sem introdução', {skip}, async () => {
  const app = await openIntro({boot: {initialCode: 'ABC12345'}});
  try { assert.equal(await app.page.locator('#app-intro').count(), 0); } finally { await app.close(); }
});
