/**
 * Superadmin → Central Individual → Fidelidade: leitura, prévia de impacto, confirmação obrigatória, correção e reflexo no histórico.
 * Renderizado a partir do template real; as respostas vêm da LÓGICA REAL do backend (.gs em memória, planilha simulada) com dados FICTÍCIOS.
 * Só o google.script.run é simulado (sessão administrativa e reautenticação já válidas). Nenhum e-mail real. Limite: Chromium de laboratório.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { open, ok, unavailableReason } = require('./harness');
const { createEngagementWorld } = require('../helpers/engagement-world');

const skip = unavailableReason() || false;
const evidence = name => path.join(__dirname, 'evidence', name);
const OPEN = { template: 'SuperadminIndex', variables: { identityJson: '{"release_id":"local"}' } };
const SESSION = { agenda_superadmin_account: 'token', agenda_superadmin_session: 'admin' };

function seeded() {
  const w = createEngagementWorld(); w.engage({ waitlist: true, loyalty: true }); w.notifyAll();
  w.DB.updateRowByKey('USERS', 'user_id', 'pro_1', { name: 'Rafael Barbosa' });
  w.DB.updateRowByKey('USERS', 'user_id', 'cli_1', { name: 'Marina Souza' });
  w.program({ target: 3, discount_percent: 15, validity_days: 45 });
  const ids = [];
  for (let i = 0; i < 4; i++) { const id = 'sv_' + i; w.complete(id, { client_user_id: 'cli_1', appointment_date: w.day(-12 + i) }); w.advance(1); ids.push(id); }
  return { w, ids };
}

function backend(w) {
  const L = w.api.Loyalty, calls = [];
  const wrap = fn => { try { return ok(JSON.parse(JSON.stringify(fn()))); } catch (error) { return { ok: false, error: { code: error.code || 'ERROR', message: error.message } }; } };
  const user = { user_id: 'cli_1', name: 'Marina Souza', email: 'ma•••@e•••.test', role: 'client', platform_role: '', is_superadmin: false, account_status: 'active', approval_status: 'not_applicable',
    financial_status: 'not_applicable', created_at: '2026-10-01T10:00:00' };
  const handler = async (name, args) => {
    calls.push({ name, args });
    switch (name) {
      case 'apiAdminAccounts': return ok({ items: [user], page: 1, pages: 1, total: 1, limit: 20, counts: { total: 1, clients: 1, professionals: 0, blocked: 0 } });
      case 'apiAdminUserSummary': return ok({ user, summary: { appointments: { client: { total: 4, completed: 4 }, professional: { total: 0 } }, reviews_made: 0, email_verified: true }, flags: [],
        sections: ['summary', 'registration', 'appointments', 'reviews', 'engagement', 'security', 'history'], protected: false, public_link: '' });
      case 'apiAdminUserSection': return ok({ features: w.api.Engagement.features(), waitlist: JSON.parse(JSON.stringify(w.api.Waitlist.forUser('cli_1'))), loyalty: JSON.parse(JSON.stringify(L.forUser('cli_1'))) });
      case 'apiAdminLoyaltyDetail': return wrap(() => L.adminDetail('adm', 'reauth', args[2], args[3]));
      case 'apiAdminLoyaltyPreview': return wrap(() => L.adminPreview('adm', 'reauth', args[2]));
      case 'apiAdminLoyaltyCorrect': return wrap(() => L.adminCorrect('adm', 'reauth', args[2], args[3], args[4], args[5]));
      default: return ok({});
    }
  };
  return { handler, calls };
}

for (const [theme, width, height] of [['light', 1280, 900], ['dark', 390, 844], ['light', 320, 800]]) {
  test('Superadmin (' + theme + ', ' + width + 'px): Fidelidade da Central Individual — tabelas, prévia de impacto, confirmação obrigatória e correção auditada', { skip }, async () => {
    const { w, ids } = seeded(), be = backend(w);
    const app = await open({ ...OPEN, viewport: { width, height }, touch: width < 768, theme, session: SESSION, hash: '#/usuarios/cli_1', rpc: be.handler });
    try {
      const { page } = app;
      await page.waitForSelector('.sa-center-head');
      await page.click('[data-action="u-tab"][data-section="engagement"]');
      await page.waitForSelector('.sa-loy-table');
      let text = await page.evaluate(() => document.body.innerText);
      assert.match(text, /Fidelidade/); assert.match(text, /Rafael Barbosa/); assert.match(text, /Créditos válidos/); assert.match(text, /Ajustes administrativos/);
      assert.doesNotMatch(text, /undefined|NaN|\[object/);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, 'sem rolagem horizontal da página');
      await page.screenshot({ path: evidence('engagement-sa-loyalty-' + theme + '-' + width + '.png'), fullPage: true });
      // abrir a correção: prévia ANTES de qualquer escrita; o botão de confirmar exige motivo e confirmação explícita
      await page.locator('[data-action="loy-correct"]').first().click();
      await page.waitForSelector('#sa-loy-correct textarea');
      text = await page.evaluate(() => document.body.innerText);
      assert.match(text, /Corrigir|estorno/i);
      assert.ok(be.calls.some(c => c.name === 'apiAdminLoyaltyPreview'), 'a prévia foi pedida');
      assert.ok(!be.calls.some(c => c.name === 'apiAdminLoyaltyCorrect'), 'nada é gravado antes da confirmação');
      assert.equal(w.events('reversal').length, 0);
      await page.screenshot({ path: evidence('engagement-sa-loyalty-preview-' + theme + '-' + width + '.png'), fullPage: true });
      // sem motivo/confirmação não envia
      await page.click('#sa-loy-correct button[type="submit"]');
      await page.waitForSelector('#sa-loy-panel .sa-state.error');
      assert.ok(!be.calls.some(c => c.name === 'apiAdminLoyaltyCorrect'), 'sem motivo e confirmação, nada é enviado');
      await page.fill('#sa-loy-correct textarea', 'Atendimento lançado por engano pelo profissional');
      await page.check('#sa-loy-correct input[type="checkbox"]');
      await page.click('#sa-loy-correct button[type="submit"]');
      await page.waitForSelector('#sa-loy-correct', { state: 'detached', timeout: 8000 });
      await page.waitForTimeout(300);
      assert.equal(be.calls.filter(c => c.name === 'apiAdminLoyaltyCorrect').length, 1, 'exatamente uma confirmação');
      assert.equal(w.events('reversal').length, 1, 'o estorno compensatório foi registrado no livro-razão');
      assert.equal(w.events('credit').length, 4, 'os créditos originais continuam no histórico (nada apagado)');
      await page.screenshot({ path: evidence('engagement-sa-loyalty-pos-' + theme + '-' + width + '.png'), fullPage: true });
      assert.deepEqual(app.errors, []);
    } finally { await app.close(); }
  });
}
