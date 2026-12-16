/**
 * Analisador Markdown sob demanda: enquanto ele não chega, o assistente mostra texto simples e seguro; quando chega
 * ("agenda:markdown-ready") a conversa é redesenhada com a formatação, sem recarregar a página.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const {open, ok, unavailableReason} = require('./harness');
const {publicBoot} = require('./fixtures');

const skip = unavailableReason() || false;

const reply = text => ok({reply: text, conversation_id: 'conv_ml', revision: 1, aiAvailable: true});
test('ML1: sem o analisador a resposta com formatação aparece como texto simples; ao chegar o analisador a mensagem é formatada', {skip}, async () => {
  const app = await open({template: 'Index', variables: {bootJson: JSON.stringify(publicBoot())}, viewport: {width: 390, height: 800}, touch: true,
    rpc: async name => name === 'apiAskAiAssistant' ? reply('Posso ajudar com **corte** e *barba*.') : ok(null)});
  try {
    const {page} = app;
    await page.waitForSelector('#bottom-nav [data-tab="home"]');
    await page.waitForTimeout(500);
    const had = await page.evaluate(() => { window.__marked = window.marked; try { delete window.marked; } catch (_) {} return typeof window.__marked; });
    assert.notEqual(had, 'undefined', 'o ambiente de teste traz o analisador no legado');
    await page.click('#bottom-nav [data-tab="assistant"]');
    await page.waitForSelector('.chat-assistant');
    // A saudação é texto corrido: sai formatada sem precisar do analisador.
    assert.ok(await page.$('.chat-assistant .markdown-body:not(.markdown-plain)'), 'saudação simples dispensa o analisador');
    await page.fill('#chat-input', 'Oi');
    await page.click('#form-ai button[type="submit"], #form-ai .btn');
    await page.waitForFunction(() => document.querySelectorAll('.chat-assistant').length >= 2);
    assert.ok(await page.$('.chat-assistant .markdown-plain'), 'sem analisador: texto simples e seguro');
    assert.equal(await page.$('.chat-assistant strong'), null);
    await page.evaluate(() => { window.marked = window.__marked; document.dispatchEvent(new Event('agenda:markdown-ready')); });
    await page.waitForSelector('.chat-assistant strong', {timeout: 5000});
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});
