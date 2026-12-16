/**
 * Analisador Markdown sob demanda: enquanto ele não chega, o assistente mostra texto simples e seguro; quando chega
 * ("agenda:markdown-ready") a conversa é redesenhada com a formatação, sem recarregar a página.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const {open, ok, unavailableReason} = require('./harness');
const {publicBoot} = require('./fixtures');

const skip = unavailableReason() || false;

test('ML1: sem o analisador o assistente mostra texto simples; ao chegar o analisador a mensagem é formatada', {skip}, async () => {
  const app = await open({template: 'Index', variables: {bootJson: JSON.stringify(publicBoot())}, viewport: {width: 390, height: 800}, touch: true, rpc: async () => ok(null)});
  try {
    const {page} = app;
    await page.waitForSelector('#bottom-nav [data-tab="home"]');
    await page.waitForSelector('#app-intro', {state: 'detached'}).catch(() => {});
    await page.waitForTimeout(500);
    const had = await page.evaluate(() => { window.__marked = window.marked; try { delete window.marked; } catch (_) {} return typeof window.__marked; });
    assert.notEqual(had, 'undefined', 'o ambiente de teste traz o analisador no legado');
    await page.click('#bottom-nav [data-tab="assistant"]');
    await page.waitForSelector('.chat-assistant');
    assert.equal(await page.$('.chat-assistant .markdown-body:not(.markdown-plain)'), null, 'sem analisador: texto simples');
    assert.ok(await page.$('.chat-assistant .markdown-plain'));
    await page.evaluate(() => { window.marked = window.__marked; document.dispatchEvent(new Event('agenda:markdown-ready')); });
    await page.waitForSelector('.chat-assistant .markdown-body:not(.markdown-plain)', {timeout: 5000});
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});
