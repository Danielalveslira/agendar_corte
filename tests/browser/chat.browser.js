const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {open, ok, unavailableReason} = require('./harness');
const {publicBoot} = require('./fixtures');

const skip = unavailableReason() || false;
const evidence = name => path.join(__dirname, 'evidence', name);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function reply(text, extra = {}) {
  return ok({reply: text, conversation_id: 'conv1', revision: 1, aiAvailable: true, ...extra});
}
async function openChat({width = 390, height = 760, delay = 500, answer} = {}) {
  const state = {asked: 0};
  const app = await open({template: 'Index', variables: {bootJson: JSON.stringify(publicBoot())}, viewport: {width, height}, touch: width < 768,
    rpc: async (name, args) => {
      if (name === 'apiAskAiAssistant') {
        state.asked++;
        await sleep(delay);
        return answer ? answer(args[1], state) : reply('Resposta ' + state.asked);
      }
      return ok(null);
    }});
  await app.page.waitForSelector('#bottom-nav [data-tab="assistant"]');
  await app.page.click('#bottom-nav [data-tab="assistant"]');
  await app.page.waitForSelector('#chat-input');
  return {app, state};
}

test('draft, caret and focus survive an assistant reply that arrives while typing', {skip}, async () => {
  const {app} = await openChat({delay: 700});
  try {
    const {page} = app;
    await page.fill('#chat-input', 'Quanto custa?');
    await page.click('#form-ai button[type="submit"], #form-ai .btn');
    await page.waitForFunction(() => document.querySelector('#chat-messages').innerText.includes('Quanto custa?'));
    // The user starts typing the next message while the reply is still pending.
    await page.focus('#chat-input');
    await page.keyboard.type('Quero amanhã de manhã');
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ArrowLeft');
    await page.waitForFunction(() => document.querySelector('#chat-messages').innerText.includes('Resposta 1'), null, {timeout: 5000});
    const after = await page.evaluate(() => {
      const input = document.querySelector('#chat-input');
      return {value: input.value, focused: document.activeElement === input, caret: input.selectionStart, length: input.value.length};
    });
    assert.equal(after.value, 'Quero amanhã de manhã', 'draft text preserved');
    assert.equal(after.focused, true, 'focus preserved');
    assert.equal(after.caret, after.length - 2, 'caret position preserved');
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('the send button gives immediate feedback and blocks duplicate sends', {skip}, async () => {
  const {app, state} = await openChat({delay: 900});
  try {
    const {page} = app;
    await page.fill('#chat-input', 'Tem horário hoje?');
    const feedback = await page.evaluate(() => new Promise(resolve => {
      const button = document.querySelector('#form-ai button[type="submit"], #form-ai .btn');
      const started = performance.now();
      button.click(); button.click(); button.click();
      requestAnimationFrame(() => requestAnimationFrame(() => {
        const current = document.querySelector('#form-ai button[type="submit"], #form-ai .btn');
        resolve({ms: Math.round(performance.now() - started), disabled: current.disabled, busy: document.querySelector('#form-ai').getAttribute('aria-busy'),
          label: current.textContent.trim(), processing: current.classList.contains('is-processing')});
      }));
    }));
    assert.ok(feedback.ms <= 100, `visible feedback in ${feedback.ms} ms`);
    assert.ok(feedback.disabled || feedback.busy === 'true' || feedback.processing, 'button or form marked as busy: ' + JSON.stringify(feedback));
    await page.waitForFunction(() => document.querySelector('#chat-messages').innerText.includes('Resposta 1'));
    await sleep(200);
    assert.equal(state.asked, 1, 'three rapid clicks produced one request');
    // Loading ends after success.
    assert.equal(await page.evaluate(() => document.querySelector('#form-ai').getAttribute('aria-busy')), 'false');
  } finally { await app.close(); }
});

test('a failed request ends the loading state and reports the error in the conversation', {skip}, async () => {
  const {app} = await openChat({delay: 100, answer: () => ({ok: false, error: {code: 'ERROR', message: 'Falha simulada.'}})});
  try {
    const {page} = app;
    await page.fill('#chat-input', 'Oi, tudo bem?');
    await page.click('#form-ai button[type="submit"], #form-ai .btn');
    await page.waitForFunction(() => document.querySelector('#chat-messages').innerText.includes('Falha simulada.'));
    assert.equal(await page.evaluate(() => document.querySelector('#form-ai').getAttribute('aria-busy')), 'false');
    assert.equal(await page.evaluate(() => document.querySelector('#chat-input').disabled), false);
  } finally { await app.close(); }
});

// The visual viewport shrinking is an emulation of an Android Chrome keyboard (resizes-content). It does not prove behavior on
// iOS Safari or Samsung Internet; those remain device validations.
test('emulated keyboard: composer stays visible, no repeated scrolling, draft kept', {skip}, async () => {
  const {app} = await openChat({delay: 100, width: 390, height: 760});
  try {
    const {page} = app;
    await page.evaluate(() => {
      window.__scrollCalls = 0;
      const original = Element.prototype.scrollIntoView;
      Element.prototype.scrollIntoView = function (...args) { window.__scrollCalls++; return original.apply(this, args); };
    });
    for (const message of ['Quanto custa?', 'E o horário?', 'Obrigado']) {
      await page.fill('#chat-input', message);
      await page.click('#form-ai button[type="submit"], #form-ai .btn');
      await page.waitForFunction(m => document.querySelector('#chat-messages').innerText.includes(m), message);
      await page.waitForFunction(() => document.querySelector('#form-ai').getAttribute('aria-busy') === 'false');
    }
    await page.focus('#chat-input');
    await page.keyboard.type('mensagem longa em andamento');
    await page.setViewportSize({width: 390, height: 420});
    await sleep(500);
    const open = await page.evaluate(() => {
      const box = document.querySelector('#chat-input').getBoundingClientRect();
      const send = document.querySelector('#form-ai button[type="submit"], #form-ai .btn').getBoundingClientRect();
      return {top: box.top, bottom: box.bottom, sendBottom: send.bottom, vh: innerHeight, calls: window.__scrollCalls,
        value: document.querySelector('#chat-input').value, focused: document.activeElement.id === 'chat-input', scrollX: scrollX};
    });
    await page.screenshot({path: evidence('chat-keyboard-emulated.png')});
    assert.ok(open.top >= 0 && open.bottom <= open.vh, `composer inside visible area ${JSON.stringify(open)}`);
    assert.ok(open.sendBottom <= open.vh, 'send button reachable');
    assert.ok(open.calls <= 2, `scrollIntoView called ${open.calls} times while the keyboard opened`);
    assert.equal(open.value, 'mensagem longa em andamento');
    assert.equal(open.focused, true);
    assert.equal(open.scrollX, 0);
    await page.setViewportSize({width: 390, height: 760});
    await sleep(400);
    const closed = await page.evaluate(() => ({focused: document.activeElement.id === 'chat-input', value: document.querySelector('#chat-input').value,
      docHeight: document.documentElement.scrollHeight, vh: innerHeight}));
    assert.equal(closed.value, 'mensagem longa em andamento');
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});
