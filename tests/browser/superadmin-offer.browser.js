/** Superadmin → Configurações → "Assinatura e oferta": campos novos, vagas e pré-visualização sem efeito colateral. */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {open, ok, unavailableReason} = require('./harness');
const {CONTRAST} = require('./a11y-shared');

const skip = unavailableReason() || false;
const SETTINGS = {commercial_active: true, advertising_active: false, ai_operations: {}, app_identity: {}, regular_amount_cents: 5990, trial_enabled: true, trial_days: 7, promo_enabled: true,
  promo_price_cents: 3999, promo_months: 3, promo_limit: 10, grace_days: 3, warning_days: 7, pix_key: 'pix@agenda.test', pix_receiver_name: 'Agenda de Cortes LTDA',
  promotion_slots: {granted: 4, limit: 10, available: 6}};

async function launch({width = 1280, theme = 'light', settings = SETTINGS} = {}) {
  const calls = [];
  const app = await open({template: 'SuperadminIndex', variables: {identityJson: '{"release_id":"local"}'}, theme, viewport: {width, height: 900}, touch: width < 768,
    session: {agenda_superadmin_account: 't', agenda_superadmin_session: 'a'}, rpc: async (name, args) => {
      calls.push({name, args});
      if (name === 'apiAdminSettings') return ok(settings);
      return ok({items: [], page: 1, pages: 1, total: 0});
    }});
  await app.page.waitForSelector('text=Visão geral');
  if (width <= 760) await app.page.click('[data-action="toggle-nav"]');
  await app.page.locator('[data-tab="settings"]:visible').first().click();
  await app.page.waitForSelector('#sa-settings');
  app.rpcCalls = calls;
  return app;
}
const preview = async app => { await app.page.click('[data-action="offer-preview"]'); await app.page.waitForSelector('#sa-offer-preview .sa-preview-box'); return app.page.innerText('#sa-offer-preview'); };

test('SO01 campos novos e vagas da oferta aparecem; salvar continua usando o mesmo formulário', {skip}, async () => {
  const app = await launch();
  try {
    const t = await app.page.innerText('#sa-settings');
    assert.match(t, /Período gratuito disponível/);
    assert.match(t, /Nome do recebedor do Pix/);
    assert.equal(await app.page.inputValue('#sa-settings [name="pix_receiver_name"]'), 'Agenda de Cortes LTDA');
    assert.match(await app.page.innerText('#sa-main'), /Vagas da oferta:\s*4\s*concedida\(s\) de\s*10\s*·\s*6\s*disponível/);
  } finally { await app.close(); }
});
test('SO02 pré-visualização reflete o formulário, valida e NÃO chama o servidor', {skip}, async () => {
  const app = await launch();
  try {
    const before = app.rpcCalls.length;
    let t = await preview(app);
    assert.match(t, /Período gratuito de 7 dias/);
    assert.match(t, /Oferta de lançamento: R\$\s?39,99\/mês nos primeiros 3 meses, sujeita à disponibilidade/);
    assert.match(t, /Depois: R\$\s?59,90\/mês/);
    assert.match(t, /nada foi salvo, reservado, contratado nem enviado/);
    await app.page.fill('#sa-settings [name="promo_price_reais"]', '69,90');
    t = await preview(app);
    assert.match(t, /preço promocional deve ser menor/i);
    await app.page.fill('#sa-settings [name="promo_price_reais"]', '39,99');
    await app.page.fill('#sa-settings [name="regular_amount_reais"]', '');
    t = await preview(app);
    assert.match(t, /Defina o preço regular antes de ativar a oferta/);
    assert.match(t, /condições sendo definidas/);
    await app.page.fill('#sa-settings [name="regular_amount_reais"]', '59,90');
    await app.page.fill('#sa-settings [name="promo_limit"]', '4');
    t = await preview(app);
    assert.match(t, /esgotada \(4 de 4\)/);
    assert.doesNotMatch(t, /39,99/);
    assert.equal(app.rpcCalls.length, before, 'nenhuma chamada ao servidor durante a pré-visualização');
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});
for (const theme of ['light', 'dark']) for (const width of [390, 1280]) {
  test(`SO03 configurações comerciais sem overflow e com contraste AA (${width}px, ${theme})`, {skip}, async () => {
    const app = await launch({width, theme});
    try {
      await preview(app);
      const m = await app.page.evaluate(() => ({sw: document.documentElement.scrollWidth, iw: innerWidth}));
      assert.ok(m.sw <= m.iw, `overflow ${m.sw} > ${m.iw}`);
      assert.deepEqual(await app.page.evaluate(CONTRAST, '.sa-content *'), []);
      if (theme === 'light') await app.page.screenshot({path: path.join(__dirname, 'evidence', `superadmin-oferta-${width}.png`), fullPage: true});
    } finally { await app.close(); }
  });
}
