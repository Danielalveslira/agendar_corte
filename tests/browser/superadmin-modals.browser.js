const test = require('node:test');
const assert = require('node:assert/strict');
const {open, ok, fail, unavailableReason} = require('./harness');

const skip = unavailableReason() || false;
const professional = {user_id: 'u1', name: 'Ana Souza', email: 'ana@example.com', role: 'professional', account_status: 'active',
  approval_status: 'pending', financial_status: 'pending', created_at: '2026-12-01T10:00:00', city: 'Natal', state: 'RN'};

function backend(state = {}) {
  return async (name, args) => {
    if (name === 'apiAdminOverview') return ok({});
    if (name === 'apiAdminAccounts') return ok({items: [professional], page: 1, pages: 1, total: 1});
    if (name === 'apiAdminDetail') return ok({user: professional, contracts: [], payments: [], history: []});
    if (name === 'apiAdminMutate') {
      state.mutations = (state.mutations || 0) + 1;
      if (!state.reauthed) return fail('ADMIN_REAUTH_REQUIRED', 'Confirme sua senha.');
      return ok({status: 'done'});
    }
    if (name === 'apiAdminReauth') { state.reauthed = true; state.reauthCalls = (state.reauthCalls || 0) + 1; return ok({}); }
    return ok({});
  };
}

const widths = [320, 390, 768, 1280];
for (const width of widths) {
  test(`reauth dialog is centered and cancelling performs no mutation (${width}px)`, {skip}, async () => {
    const state = {};
    const app = await open({template: 'SuperadminIndex', variables: {identityJson: '{"release_id":"local"}'},
      viewport: {width, height: width < 600 ? 700 : 800}, touch: width < 600,
      session: {agenda_superadmin_account: 'token', agenda_superadmin_session: 'admin'}, rpc: backend(state)});
    try {
      const {page} = app;
      await page.waitForSelector('text=Visão geral', {timeout: 10000});
      if (width <= 760) await page.click('[data-action="toggle-nav"]');
      await page.locator('[data-tab="approvals"]:visible').first().click();
      // Com o filtro de Aprovações o primeiro item pode ficar abaixo da dobra (320px): rola antes, porque o menu flutuante fecha ao rolar.
      const trigger = page.locator('.sa-menu-trigger:visible').first();
      await trigger.scrollIntoViewIfNeeded();
      await page.waitForTimeout(300);
      await trigger.click();
      const approve = page.locator('button[data-kind="approve"]:visible').first();
      await approve.waitFor({timeout: 10000});
      await approve.click();
      await page.waitForSelector('dialog.sa-dialog[open]');
      assert.equal(await page.evaluate(() => document.querySelectorAll('dialog[open]').length), 1, 'one click opens exactly one dialog (floating menu must not run the action twice)');
      // Operation dialog (reason/confirmation) → submit to trigger the reauthentication requirement.
      await page.click('dialog.sa-dialog[open] button:not([value="cancel"]):not([type="button"])');
      await page.waitForSelector('#sa-reauth-title');
      const geometry = await page.evaluate(() => {
        const box = document.querySelector('dialog:has(#sa-reauth-title)').getBoundingClientRect();
        return {x: box.x, y: box.y, w: box.width, h: box.height, vw: innerWidth, vh: innerHeight,
          active: document.activeElement && document.activeElement.name};
      });
      const centerX = geometry.x + geometry.w / 2;
      assert.ok(Math.abs(centerX - geometry.vw / 2) <= 2, `horizontally centered (${JSON.stringify(geometry)})`);
      assert.ok(geometry.x >= 0 && geometry.x + geometry.w <= geometry.vw, 'inside the viewport horizontally');
      assert.ok(geometry.y >= 0 && geometry.y + geometry.h <= geometry.vh, 'inside the viewport vertically');
      if (width >= 600) assert.ok(Math.abs(geometry.y + geometry.h / 2 - geometry.vh / 2) <= 4, 'vertically centered on large screens');
      assert.equal(geometry.active, 'password', 'focus goes to the password field');
      assert.match(await page.textContent('dialog:has(#sa-reauth-title)'), /Operação[\s\S]*Ana Souza[\s\S]*Consequência/);
      await page.screenshot({path: require('node:path').join(__dirname, 'evidence', `reauth-${width}.png`)});

      await page.click('dialog:has(#sa-reauth-title) button[value="cancel"]');
      await page.waitForFunction(() => !document.querySelector('#sa-reauth-title'));
      const stillOpen = await page.evaluate(() => document.querySelectorAll('dialog[open]').length);
      assert.ok(stillOpen <= 1, 'cancelling the reauth dialog leaves at most the original operation dialog');
      assert.equal(state.reauthCalls || 0, 0, 'cancel never reauthenticates');
      assert.equal(state.mutations, 1, 'only the rejected preflight reached the server; nothing was applied');
      assert.deepEqual(app.errors, []);
    } finally { await app.close(); }
  });
}
