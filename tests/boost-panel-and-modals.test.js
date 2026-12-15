const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const script = file => read(file).replace(/<\/?script[^>]*>/gi, '');

function ui() {
  const context = {URL, BOOT: {}, document: {querySelector: () => null}, window: {}, console};
  vm.createContext(context);
  vm.runInContext(script('MarkdownVendor.html') + '\n' + script('MarkdownRenderer.html') + '\n' + script('Components.html') + '\n' + script('ProPanel.html') + '\nthis.ProUI = ProUI;', context);
  return context.ProUI;
}
// Só o cartão de impulsionamento (o cabeçalho da tela tem o botão de voltar).
const render = (advertising) => { const html = ui().renderContent({adminTab: 'advertising', adminHasData: true, advertising}); return html.slice(html.indexOf('boost-card') - 16); };
const valid = 'https://wa.me/5584999998888?text=Ol%C3%A1';

test('boost panel renders exactly one state, and a contracting button only when contracting is possible', () => {
  const none = render({state: 'none', campaign: null, can_contract: true, whatsapp_status: 'valid', whatsapp_url: valid});
  assert.match(none, /Impulsionar meu perfil/);
  assert.ok(none.includes(valid));

  const active = render({state: 'active', can_contract: false, whatsapp_url: '',
    campaign: {status: 'active', start_date: '2026-12-11', end_date: '2026-12-20', days_remaining: 9}});
  assert.match(active, /Impulsionamento ativo/);
  assert.match(active, /9 dias/);
  assert.match(active, /20\/12\/2026/);
  assert.equal(/Impulsionar meu perfil|wa\.me|<button/.test(active), false);

  const scheduled = render({state: 'scheduled', can_contract: false,
    campaign: {status: 'scheduled', start_date: '2026-12-15', end_date: '2026-12-22', days_remaining: 8}});
  assert.match(scheduled, /Impulsionamento programado/);
  assert.match(scheduled, /15\/12\/2026/);
  assert.match(scheduled, /22\/12\/2026/);
  assert.equal(/Impulsionar meu perfil|wa\.me/.test(scheduled), false);

  const unavailable = render({state: 'unavailable', can_contract: false, campaign: {status: 'unavailable', end_date: '2026-12-20', days_remaining: 9}});
  assert.match(unavailable, /temporariamente indisponível/);
  assert.equal(/Impulsionamento ativo|Impulsionar meu perfil|wa\.me/.test(unavailable), false);

  const suspended = render({state: 'suspended', can_contract: false, campaign: {status: 'suspended', end_date: '2026-12-20'}});
  assert.match(suspended, /temporariamente suspenso/);
  assert.equal(/Impulsionar meu perfil|wa\.me/.test(suspended), false);
});

test('missing or invalid commercial WhatsApp shows one discreet note and no button', () => {
  for (const status of ['missing', 'invalid']) {
    const html = render({state: 'none', campaign: null, can_contract: false, whatsapp_status: status, whatsapp_url: ''});
    assert.equal(/Impulsionar meu perfil|<a |<button/.test(html), false);
    assert.equal((html.match(/não está disponível no momento/g) || []).length, 1);
  }
  // An unsafe URL from a stale or tampered payload is never rendered as a link.
  const tampered = render({state: 'none', campaign: null, can_contract: true, whatsapp_url: 'javascript:alert(1)'});
  assert.equal(/javascript:|<a /.test(tampered), false);
  assert.equal(read('Scripts.html').includes('boost-unavailable'), false);
});

test('superadmin dialogs restore the centering removed by the global margin reset', () => {
  const globalReset = read('Styles.html').match(/\*\s*\{([^}]*)\}/)[1];
  assert.match(globalReset, /margin:\s*0/); // the cause: UA dialog margin:auto is overridden
  const dialogRule = read('SuperadminStyles.html').match(/\.sa-dialog\{([^}]*)\}/)[1];
  assert.match(dialogRule, /margin:auto/);
  assert.match(dialogRule, /max-height:calc\(var\(--visible-viewport-height/);
  // Top alignment is reserved for an open virtual keyboard; short dialogs stay centered on phones (verified in tests/browser).
  assert.match(read('SuperadminStyles.html'), /html\[data-keyboard="open"\] \.sa-dialog\{margin:12px auto auto\}/);
  assert.doesNotMatch(read('SuperadminStyles.html'), /@media\(max-width:560px\)\{\.sa-dialog/);
});

test('reauthentication dialog states operation, resource and consequence; cancelling returns before any call (static check)', () => {
  const source = read('SuperadminClient.html');
  assert.match(source, /<dt>Operação<\/dt>/);
  assert.match(source, /<dt>Profissional<\/dt>/);
  assert.match(source, /<dt>Consequência<\/dt>/);
  const privileged = source.slice(source.indexOf('async function privileged'), source.indexOf('function button(text,action'));
  assert.match(privileged, /passwordDialog\(reauthSummary\(name,args\)\)/);
  // Cancel returns before the re-authentication call and before the retried write.
  assert.ok(privileged.indexOf("status:'cancelled'") > 0);
  assert.ok(privileged.indexOf("status:'cancelled'") < privileged.indexOf("adminCall('apiAdminReauth'"));
  assert.ok(privileged.indexOf("adminCall('apiAdminReauth'") < privileged.lastIndexOf('adminCall(name,...args)'));
});

test('keyboard handling uses a single sizing mechanism and never scrolls on every viewport tick', () => {
  // O arquivo pode vir com CRLF (checkout no Windows): as expressões abaixo assumem LF.
  const source = read('Scripts.html').replace(/\r\n/g, '\n');
  const fn = source.slice(source.indexOf('function updateVisibleViewport'), source.indexOf('function sizeChatInput'));
  assert.match(fn, /keyboardOpened/);
  // scrollIntoView only inside the "keyboard just opened" branch
  const outside = fn.replace(/if\(keyboardOpened[\s\S]*?\n      \}\n/, '');
  assert.equal(outside.includes('scrollIntoView'), false);
  // reading older messages is respected: the chat is pinned only if it was already at the end
  assert.match(fn, /chatStickToBottom\)log\.scrollTop=log\.scrollHeight/);
  assert.match(read('Code.gs'), /interactive-widget=resizes-content/);
  // O estado do teclado nasce só aqui; o CSS apenas lê html[data-keyboard], sem regras :focus concorrentes.
  assert.match(fn, /root\.dataset\.keyboard=/);
  assert.equal((source.match(/dataset\.keyboard=/g) || []).length, 1);
  assert.match(read('Styles.html'), /html\[data-keyboard="open"\] \.bottom-nav/);
  assert.doesNotMatch(read('Styles.html'), /:has\([^)]*:focus/);
});
