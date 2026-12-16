/**
 * Login, cadastro e recuperação redesenhados (prompt de melhorias, §6/§7/§8): rótulos permanentes, atributos de
 * autopreenchimento, sem foco automático, sem blur, uma RPC por ação, recuperação em 3 etapas e nada sensível em storage.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {open, ok, fail, unavailableReason} = require('./harness');
const {publicBoot} = require('./fixtures');

const skip = unavailableReason() || false;
const evidence = name => path.join(__dirname, 'evidence', name);
const client = {user_id: 'usr_1', name: 'Maria Teste', email: 'maria@example.com', role: 'client', phone: '', city: 'Natal', state: 'RN'};
const NEUTRAL = 'Se o e-mail estiver cadastrado, enviaremos um código de recuperação.';

async function launch(handlers = {}, {width = 390, theme} = {}) {
  const calls = [];
  const app = await open({template: 'Index', variables: {bootJson: JSON.stringify(publicBoot())}, viewport: {width, height: 800}, touch: width < 768, theme,
    rpc: async (name, args) => { calls.push(name); return handlers[name] ? handlers[name](args) : ok(null); }});
  app.rpcCalls = calls;
  await app.page.waitForSelector('[data-action="open-auth"]');
  return app;
}
const openLogin = async app => { await app.page.click('[data-action="open-auth"]'); await app.page.waitForSelector('#form-auth[data-mode="login"]'); };
const text = page => page.evaluate(() => document.querySelector('.auth-modal-shell').innerText);

test('AR1: login tem título, rótulos permanentes, atributos de autopreenchimento e nenhum campo focado sozinho', {skip}, async () => {
  const app = await launch();
  try {
    const {page} = app;
    await openLogin(app);
    const t = await text(page);
    assert.match(t, /Acesse sua conta/);
    assert.match(t, /Esqueci minha senha/);
    assert.match(t, /Entrar na minha conta/);
    assert.match(t, /Primeiro acesso\?/);
    assert.match(t, /Criar minha conta/);
    assert.match(t, /Você é profissional\?/);
    assert.match(t, /Cadastrar como profissional/);
    const info = await page.evaluate(() => {
      const e = document.getElementById('login-email'), p = document.getElementById('login-password');
      const label = id => document.querySelector('label[for="' + id + '"]')?.textContent.trim();
      return {eType: e.type, eAuto: e.autocomplete, eMode: e.inputMode, pAuto: p.autocomplete, eLabel: label('login-email'), pLabel: label('login-password'),
        active: document.activeElement && document.activeElement.tagName, autofocus: !!document.querySelector('#form-auth [autofocus]'),
        blur: getComputedStyle(document.querySelector('.modal-backdrop')).backdropFilter, toggle: document.querySelector('.password-toggle').getAttribute('aria-label')};
    });
    assert.deepEqual({t: info.eType, a: info.eAuto, m: info.eMode, p: info.pAuto}, {t: 'email', a: 'username', m: 'email', p: 'current-password'});
    assert.deepEqual([info.eLabel, info.pLabel], ['E-mail', 'Senha']);
    assert.notEqual(info.active, 'INPUT', 'sem foco automático em campo');
    assert.equal(info.autofocus, false);
    assert.ok(!info.blur || info.blur === 'none', 'sem blur no fundo do modal: ' + info.blur);
    assert.equal(info.toggle, 'Mostrar senha');
    await page.click('.password-toggle');
    assert.equal(await page.getAttribute('.password-toggle', 'aria-label'), 'Ocultar senha');
    assert.equal(await page.getAttribute('#login-password', 'type'), 'text');
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('AR2: alternar entre entrar, criar conta e recuperar não chama o servidor', {skip}, async () => {
  const app = await launch();
  try {
    const {page} = app;
    await openLogin(app);
    await page.waitForTimeout(300);                                       // deixa terminar as leituras de abertura da página
    const before = app.rpcCalls.length;
    await page.click('[data-action="switch-auth"][data-mode="recover"]');
    await page.waitForSelector('#form-auth[data-mode="recover"]');
    await page.click('[data-action="switch-auth"][data-mode="login"]');
    await page.waitForSelector('#form-auth[data-mode="login"]');
    await page.click('[data-action="switch-auth"][data-mode="register"]');
    await page.waitForSelector('#form-auth[data-mode="register"]');
    await page.click('[data-action="switch-auth"][data-mode="login"]');
    await page.click('[data-action="register-as"][data-role="professional"]');
    await page.waitForSelector('#form-auth[data-mode="register"][data-role="professional"]');
    assert.deepEqual(app.rpcCalls.slice(before).filter(n => n !== 'apiGetCommercialOffer'), [], 'nenhuma RPC só para trocar de tela');
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('AR3: entrar bloqueia envio duplo, mostra "Entrando…" e não guarda a senha em nenhum storage', {skip}, async () => {
  let release;
  const gate = new Promise(r => { release = r; });
  const app = await launch({apiLogin: async () => { await gate; return ok({authToken: 'tok.sig', user: client}); }});
  try {
    const {page} = app;
    await openLogin(app);
    await page.fill('#login-email', 'maria@example.com');
    await page.fill('#login-password', 'senha-super-secreta-123');
    await page.click('#form-auth button[type="submit"]');
    await page.waitForFunction(() => /Entrando/.test(document.querySelector('#form-auth button[type="submit"]').textContent));
    await page.evaluate(() => document.querySelector('#form-auth').requestSubmit());
    await page.evaluate(() => document.querySelector('#form-auth').requestSubmit());
    release();
    await page.waitForFunction(() => !document.querySelector('#form-auth'));
    assert.equal(app.rpcCalls.filter(n => n === 'apiLogin').length, 1, 'uma única chamada de login');
    const dump = await page.evaluate(() => JSON.stringify([Object.entries(localStorage), Object.entries(sessionStorage)]));
    assert.ok(!dump.includes('senha-super-secreta-123'), 'a senha nunca vai para storage');
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('AR4: credencial errada mostra uma mensagem única e mantém o e-mail digitado', {skip}, async () => {
  const app = await launch({apiLogin: () => fail('INVALID_CREDENTIALS', 'E-mail ou senha incorretos.')});
  try {
    const {page} = app;
    await openLogin(app);
    await page.fill('#login-email', 'maria@example.com');
    await page.fill('#login-password', 'errada-errada');
    await page.click('#form-auth button[type="submit"]');
    await page.waitForFunction(() => /incorretos/.test(document.getElementById('auth-form-error').textContent));
    assert.equal(await page.inputValue('#login-email'), 'maria@example.com');
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('AR5: cadastro tem "Sou cliente/Sou profissional", duas etapas curtas sem RPC e senha com requisito real', {skip}, async () => {
  const app = await launch();
  try {
    const {page} = app;
    await openLogin(app);
    await page.click('[data-action="switch-auth"][data-mode="register"]');
    await page.waitForSelector('#form-auth[data-mode="register"]');
    assert.match(await text(page), /Sou cliente/);
    assert.match(await text(page), /Sou profissional/);
    assert.match(await text(page), /Etapa 1 de 2/);
    assert.equal(await page.isVisible('#reg-password'), false, 'a senha só aparece na etapa 2');
    await page.click('[data-action="register-next"]');
    assert.match(await page.textContent('#auth-form-error'), /nome completo/i, 'etapa 1 incompleta não avança');
    assert.equal(await page.getAttribute('#form-auth', 'data-step'), '1');
    await page.fill('#reg-name', 'Maria Clara Silva');
    await page.fill('#reg-email', 'maria@example.com');
    await page.fill('#reg-phone', '84999990000');
    await page.fill('#reg-birth', '1990-05-10');
    await page.keyboard.press('Enter');                                   // Enter na etapa 1 avança, não envia
    await page.waitForSelector('#form-auth[data-step="2"]');
    assert.match(await text(page), /Etapa 2 de 2/);
    assert.equal(await page.getAttribute('#reg-password', 'autocomplete'), 'new-password');
    assert.match(await text(page), /10 a 100 caracteres/);
    await page.fill('#reg-password', 'curta');
    assert.match(await page.textContent('[data-password-hint]'), /\(5\/10\)/);
    await page.fill('#reg-password', 'uma-senha-longa-123');
    assert.match(await page.textContent('[data-password-hint]'), /✓/);
    await page.click('[data-action="register-back"]');
    assert.equal(await page.getAttribute('#form-auth', 'data-step'), '1');
    assert.equal(await page.inputValue('#reg-name'), 'Maria Clara Silva', 'voltar preserva o que foi digitado');
    assert.equal(app.rpcCalls.filter(n => /Register|Login|Verify/.test(n)).length, 0, 'nenhuma RPC entre as etapas');
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('AR6: "Cadastrar como profissional" abre o cadastro já como profissional, com a oferta na etapa 2', {skip}, async () => {
  const app = await launch({apiGetCommercialOffer: () => ok({valid: false})});
  try {
    const {page} = app;
    await openLogin(app);
    await page.click('[data-action="register-as"][data-role="professional"]');
    await page.waitForSelector('#form-auth[data-mode="register"][data-role="professional"]');
    assert.equal(await page.getAttribute('[data-action="select-register-role"][data-role="professional"]', 'aria-checked'), 'true');
    assert.match(await text(page), /dados pessoais/i);
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('AR7: recuperação em 3 etapas com duas RPCs no caminho normal e mensagem neutra', {skip}, async () => {
  let confirmArgs = null;
  const app = await launch({
    apiRequestPasswordReset: () => ok({sent: true, message: 'Se o e-mail estiver cadastrado, enviamos um código de 6 dígitos.'}),
    apiConfirmPasswordReset: args => { confirmArgs = args[0]; return ok({ok: true}); }
  });
  try {
    const {page} = app;
    await openLogin(app);
    await page.fill('#login-email', 'maria@example.com');
    await page.click('[data-action="switch-auth"][data-mode="recover"]');
    await page.waitForSelector('#form-auth[data-mode="recover"][data-step="1"]');
    assert.match(await text(page), /Enviar código/);
    assert.equal(await page.getAttribute('#rec-email', 'autocomplete'), 'username');
    await page.fill('#rec-email', 'maria@example.com');
    await page.click('#form-auth button[type="submit"]');                  // RPC 1
    await page.waitForSelector('#form-auth[data-step="2"]');
    assert.ok((await text(page)).includes(NEUTRAL), 'mensagem neutra');
    assert.match(await text(page), /maria@example\.com/);
    assert.equal(await page.getAttribute('#rec-code', 'autocomplete'), 'one-time-code');
    assert.equal(await page.getAttribute('#rec-code', 'inputmode'), 'numeric');
    await page.fill('#rec-code', '12');
    await page.click('#form-auth button[type="submit"]');
    assert.match(await page.textContent('#auth-form-error'), /6 dígitos/);
    await page.fill('#rec-code', '123456');
    await page.click('#form-auth button[type="submit"]');                  // local: sem RPC
    await page.waitForSelector('#form-auth[data-step="3"]');
    assert.equal(await page.getAttribute('#rec-password', 'autocomplete'), 'new-password');
    await page.fill('#rec-password', 'nova-senha-123');
    await page.click('#form-auth button[type="submit"]');                  // RPC 2
    await page.waitForSelector('#form-auth[data-mode="login"]');
    assert.equal(await page.inputValue('#login-email'), 'maria@example.com', 'volta ao login com o e-mail preenchido');
    assert.deepEqual(confirmArgs, {email: 'maria@example.com', code: '123456', newPassword: 'nova-senha-123'});
    assert.deepEqual(app.rpcCalls.filter(n => /PasswordReset/.test(n)), ['apiRequestPasswordReset', 'apiConfirmPasswordReset']);
    const dump = await page.evaluate(() => JSON.stringify([Object.entries(localStorage), Object.entries(sessionStorage)]));
    assert.ok(!dump.includes('nova-senha-123') && !dump.includes('123456'), 'senha e código não vão para storage');
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('AR8: recuperação — corrigir e-mail, reenviar com intervalo e código vencido volta à etapa do código', {skip}, async () => {
  let n = 0;
  const app = await launch({
    apiRequestPasswordReset: () => { n++; return ok({sent: true, message: 'x'}); },
    apiConfirmPasswordReset: () => fail('INVALID_CODE', 'Código inválido ou expirado.')
  });
  try {
    const {page} = app;
    await openLogin(app);
    await page.click('[data-action="switch-auth"][data-mode="recover"]');
    await page.fill('#rec-email', 'errado@example.com');
    await page.click('#form-auth button[type="submit"]');
    await page.waitForSelector('#form-auth[data-step="2"]');
    await page.click('[data-action="recover-change-email"]');
    await page.waitForSelector('#form-auth[data-step="1"]');
    assert.equal(await page.inputValue('#rec-email'), 'errado@example.com', 'e-mail preenchido para corrigir');
    await page.fill('#rec-email', 'certo@example.com');
    await page.click('#form-auth button[type="submit"]');
    await page.waitForSelector('#form-auth[data-step="2"]');
    assert.equal(n, 2);
    await page.click('[data-action="request-reset"]');                      // dentro do intervalo: sem nova RPC
    await page.waitForFunction(() => /Aguarde/.test(document.getElementById('toast').innerText));
    assert.equal(n, 2, 'reenvio imediato é contido');
    await page.fill('#rec-code', '000000');
    await page.click('#form-auth button[type="submit"]');
    await page.waitForSelector('#form-auth[data-step="3"]');
    await page.fill('#rec-password', 'nova-senha-123');
    await page.click('#form-auth button[type="submit"]');
    await page.waitForSelector('#form-auth[data-step="2"]');
    assert.match(await page.textContent('#auth-form-error'), /incorreto ou expirou/);
    assert.equal(await page.inputValue('#rec-code'), '', 'o código antigo é descartado');
    await page.click('[data-action="switch-auth"][data-mode="login"]');
    await page.click('[data-action="switch-auth"][data-mode="recover"]');
    assert.equal(await page.getAttribute('#form-auth', 'data-step'), '1', 'reabrir começa do início, sem reaproveitar o código');
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

for (const theme of ['light', 'dark']) {
  for (const width of [320, 360, 390, 430]) {
    test(`AR-layout ${theme} ${width}px: login, cadastro e recuperação sem rolagem horizontal, alvos ≥44px e fontes mínimas`, {skip}, async () => {
      const app = await launch({}, {width, theme});
      try {
        const {page} = app;
        const audit = () => page.evaluate(() => {
          const shell = document.querySelector('.auth-modal-shell');
          const visible = el => { const b = el.getBoundingClientRect(); const cs = getComputedStyle(el); return b.width > 0 && b.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none'; };
          const targets = [...shell.querySelectorAll('button, input:not([type=hidden]):not(.sr-only), select')].filter(visible)
            .filter(el => { const b = el.getBoundingClientRect(); return b.height < 43.5 || b.width < 43.5; }).map(el => (el.dataset.action || el.id || el.className) + ' ' + Math.round(el.getBoundingClientRect().width) + 'x' + Math.round(el.getBoundingClientRect().height));
          const fields = [...shell.querySelectorAll('input:not([type=hidden]):not(.sr-only), select')].filter(visible).filter(el => parseFloat(getComputedStyle(el).fontSize) < 16).map(el => el.id);
          const small = [...shell.querySelectorAll('*')].filter(el => el.children.length === 0 && el.textContent.trim() && visible(el) && !el.closest('[aria-hidden="true"]') && parseFloat(getComputedStyle(el).fontSize) < 13.9).map(el => el.textContent.trim().slice(0, 24));
          return {overflow: document.documentElement.scrollWidth - window.innerWidth, targets, fields, small};
        });
        const check = async label => {
          const r = await audit();
          assert.ok(r.overflow <= 0, label + ' rolagem horizontal ' + r.overflow);
          assert.deepEqual(r.targets, [], label + ' alvos < 44px');
          assert.deepEqual(r.fields, [], label + ' campos < 16px');
          assert.deepEqual(r.small, [], label + ' texto < 14px');
        };
        await openLogin(app);
        await check('login');
        if (width === 390 || width === 320) await page.screenshot({path: evidence(`auth-login-${theme}-${width}.png`)});
        await page.click('[data-action="switch-auth"][data-mode="recover"]');
        await page.waitForSelector('#form-auth[data-mode="recover"]');
        await check('recuperar');
        await page.click('[data-action="switch-auth"][data-mode="login"]');
        await page.click('[data-action="switch-auth"][data-mode="register"]');
        await page.waitForSelector('#form-auth[data-mode="register"]');
        await check('cadastro etapa 1');
        if (width === 390) await page.screenshot({path: evidence(`auth-register-${theme}-${width}.png`)});
        assert.deepEqual(app.errors, []);
      } finally { await app.close(); }
    });
  }
}

test('AR9: após o login há uma única consulta privada (sessão), sem refazer dados públicos nem ler avaliações em duplicidade', {skip}, async () => {
  const boot = {schedule: publicBoot().publicData, user: client, activeBooking: null, bookings: [], reviewSummary: {pending: 0, history: 0}};
  const app = await launch({apiLogin: () => ok({authToken: 'tok.sig', user: client}), apiGetAppBoot: () => ok(boot),
    apiGetSessionBoot: () => ok({user: client, activeBooking: null, bookings: [], reviewSummary: {pending: 0, history: 0}, catalog: null})});
  try {
    const {page} = app;
    await page.waitForTimeout(400);
    await openLogin(app);
    await page.fill('#login-email', 'maria@example.com');
    await page.fill('#login-password', 'senha-longa-123');
    const before = app.rpcCalls.length;
    await page.click('#form-auth button[type="submit"]');
    await page.waitForFunction(() => !document.querySelector('#form-auth'));
    await page.waitForTimeout(500);
    const after = app.rpcCalls.slice(before);
    assert.equal(after[0], 'apiLogin');
    assert.equal(after.filter(n => n === 'apiGetSessionBoot').length, 1, 'uma consulta privada: ' + after.join(','));
    assert.equal(after.filter(n => /^apiGet(AppBoot|PublicCatalog|NextAvailable|MonthAvailability|PublicDaySlots)$/.test(n)).length, 0, 'sem consultas públicas repetidas: ' + after.join(','));
    assert.equal(after.filter(n => /ReviewOverview/.test(n)).length, 0, 'sem leitura duplicada de avaliações: ' + after.join(','));
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});
