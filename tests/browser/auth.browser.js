const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {open, ok, fail, unavailableReason} = require('./harness');
const {publicBoot} = require('./fixtures');

const skip = unavailableReason() || false;
const evidence = name => path.join(__dirname, 'evidence', name);
const client = {user_id: 'usr_1', name: 'Maria Teste', email: 'maria@example.com', role: 'client', phone: '', city: 'Natal', state: 'RN'};

async function openApp(handlers, width = 390) {
  return open({template: 'Index', variables: {bootJson: JSON.stringify(publicBoot())}, viewport: {width, height: 800}, touch: width < 768,
    rpc: async (name, args) => (handlers[name] ? handlers[name](args) : ok(null))});
}
async function openLogin(app) {
  await app.page.click('[data-action="open-auth"]');
  await app.page.waitForSelector('#form-auth[data-mode="login"]');
}

test('pending account: login leads to the verification screen, code confirms and signs in (§7)', {skip}, async () => {
  const handlers = {
    apiLogin: () => ok({verification_required: true, email: 'maria@example.com'}),
    apiVerifyEmail: args => args[0].code === '123456' ? ok({authToken: 'tok.sig', user: client}) : fail('INVALID_CODE', 'Código inválido ou expirado.'),
    apiResendVerification: () => ok({sent: true, message: 'Se houver um cadastro aguardando confirmação, enviamos um novo código.'})
  };
  const app = await openApp(handlers);
  try {
    const {page} = app;
    await openLogin(app);
    await page.fill('#login-email', 'maria@example.com');
    await page.fill('#login-password', 'senhasegura123');
    await page.click('#form-auth button[type="submit"]');
    await page.waitForSelector('#form-auth[data-mode="verify"]');
    assert.match(await page.innerText('.auth-modal-shell'), /maria@example\.com/);
    await page.screenshot({path: evidence('auth-verify-390.png')});

    await page.fill('#ver-code', '000000');
    await page.click('#form-auth button[type="submit"]');
    await page.waitForFunction(() => /inválido ou expirado/i.test(document.querySelector('#auth-form-error')?.textContent || ''));

    await page.click('[data-action="resend-verify"]');
    await page.waitForFunction(() => !document.querySelector('[data-action="resend-verify"]')?.disabled);
    assert.ok(app.calls.some(c => c.name === 'apiResendVerification' && c.args[0] === 'maria@example.com'));

    await page.fill('#ver-code', '123456');
    await page.click('#form-auth button[type="submit"]');
    await page.waitForFunction(() => !document.querySelector('#form-auth'));
    assert.equal(await page.evaluate(() => sessionStorage.getItem('agenda_corte_token') || sessionStorage.getItem(Object.keys(sessionStorage).find(k => /token/i.test(k)) || '')), 'tok.sig');
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('the trusted-device token is stored per e-mail, sent on the next login and never exposed to the UI state', {skip}, async () => {
  let received = null;
  const handlers = {
    apiLogin: args => { received = args[0]; return ok({authToken: 'tok.sig', device: 'usr_1.9999999999999.abcdef', user: client}); }
  };
  const app = await openApp(handlers);
  try {
    const {page} = app;
    await openLogin(app);
    await page.fill('#login-email', 'Maria@Example.com');
    await page.fill('#login-password', 'senhasegura123');
    await page.click('#form-auth button[type="submit"]');
    await page.waitForFunction(() => !document.querySelector('#form-auth'));
    assert.equal(received.device, '');
    const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('agenda_corte_devices') || '{}'));
    assert.equal(stored['maria@example.com'], 'usr_1.9999999999999.abcdef');
    assert.equal(await page.evaluate(() => localStorage.getItem('agenda_corte_token')), null);
    // a second login (after logout) presents the stored device
    await page.evaluate(() => sessionStorage.clear());
    await page.reload();
    await page.waitForSelector('[data-action="open-auth"]');
    await openLogin(app);
    await page.fill('#login-email', 'maria@example.com');
    await page.fill('#login-password', 'senhasegura123');
    await page.click('#form-auth button[type="submit"]');
    await page.waitForFunction(() => !document.querySelector('#form-auth'));
    assert.equal(received.device, 'usr_1.9999999999999.abcdef');
  } finally { await app.close(); }
});

test('wrong credentials and throttling show one generic message; recovery never reveals whether the e-mail exists', {skip}, async () => {
  const handlers = {
    apiLogin: () => fail('INVALID_CREDENTIALS', 'E-mail ou senha incorretos. Se esqueceu a senha, use "Esqueci minha senha".'),
    apiRequestPasswordReset: () => ok({sent: true, message: 'Se o e-mail estiver cadastrado, enviamos um código de 6 dígitos.'})
  };
  const app = await openApp(handlers, 320);
  try {
    const {page} = app;
    await openLogin(app);
    await page.fill('#login-email', 'a@example.com');
    await page.fill('#login-password', 'qualquer-senha');
    await page.click('#form-auth button[type="submit"]');
    await page.waitForFunction(() => /E-mail ou senha incorretos/.test(document.querySelector('#auth-form-error')?.textContent || ''));
    await page.click('[data-action="switch-auth"][data-mode="recover"]');
    await page.waitForSelector('#form-auth[data-mode="recover"]');
    await page.fill('#rec-email', 'ninguem@example.com');
    await page.click('#form-auth button[type="submit"]');
    await page.waitForFunction(() => /Se o e-mail estiver cadastrado/i.test(document.body.innerText));
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, 'no horizontal overflow at 320px');
    await page.screenshot({path: evidence('auth-recover-320.png')});
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('auth screens fit every required width in both themes without horizontal overflow (§28)', {skip}, async () => {
  for (const theme of ['light', 'dark']) {
    for (const width of [320, 360, 375, 390, 412, 768, 1024, 1280]) {
      const app = await open({template: 'Index', variables: {bootJson: JSON.stringify(publicBoot())}, viewport: {width, height: 800}, touch: width < 768, theme,
        rpc: async () => ok(null)});
      try {
        const {page} = app;
        await openLogin(app);
        for (const mode of ['recover', 'login']) {
          if (mode === 'recover') { await page.click('[data-action="switch-auth"][data-mode="recover"]'); await page.waitForSelector('#form-auth[data-mode="recover"]'); }
          const fits = await page.evaluate(() => {
            const shell = document.querySelector('.auth-modal-shell').getBoundingClientRect();
            return {page: document.documentElement.scrollWidth <= window.innerWidth, shell: shell.left >= -1 && shell.right <= window.innerWidth + 1};
          });
          assert.deepEqual(fits, {page: true, shell: true}, `${theme} ${width}px ${mode}`);
        }
        assert.deepEqual(app.errors, [], `${theme} ${width}px`);
      } finally { await app.close(); }
    }
  }
});
