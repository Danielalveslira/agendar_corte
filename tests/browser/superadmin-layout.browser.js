const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {open, ok, unavailableReason} = require('./harness');

const skip = unavailableReason() || false;
const TABS = ['overview', 'approvals', 'accounts', 'finance', 'advertising', 'reviews', 'insights', 'settings', 'audit'];
const professional = {user_id: 'u1', name: 'Ana Souza', email: 'ana.souza.muito.longo@example.com', role: 'professional', account_status: 'active',
  approval_status: 'pending', financial_status: 'pending', created_at: '2026-12-01T10:00:00', city: 'Natal', state: 'RN'};

const rpc = async name => {
  if (name === 'apiAdminAccounts') return ok({items: [professional], page: 1, pages: 1, total: 1, queue_counts: {}});
  return ok({items: [], page: 1, pages: 1, total: 0});
};

for (const theme of ['light', 'dark']) {
  for (const width of [320, 360, 375, 390, 412, 768, 1024, 1280]) {
    test(`superadmin sections fit the viewport without horizontal overflow (${width}px, ${theme})`, {skip}, async () => {
      const app = await open({template: 'SuperadminIndex', variables: {identityJson: '{"release_id":"local"}'}, theme,
        viewport: {width, height: 800}, touch: width < 768, session: {agenda_superadmin_account: 't', agenda_superadmin_session: 'a'}, rpc});
      try {
        const {page} = app;
        await page.waitForSelector('text=Visão geral');
        for (const tab of TABS) {
          if (width <= 760) await page.click('[data-action="toggle-nav"]');
          await page.locator(`[data-tab="${tab}"]:visible`).first().click();
          await page.waitForTimeout(300);
          const metrics = await page.evaluate(() => {
            const wide = Array.from(document.querySelectorAll('.sa-content *')).filter(el => {
              const box = el.getBoundingClientRect();
              return box.width > 0 && box.right > innerWidth + 1 && !el.closest('.sa-table-wrap, .sa-tabs, .sa-scroll, table, [style*="overflow"]');
            }).slice(0, 4).map(el => el.tagName + '.' + el.className + ' right=' + Math.round(el.getBoundingClientRect().right));
            return {sw: document.documentElement.scrollWidth, iw: innerWidth, wide, theme: document.documentElement.dataset.theme};
          });
          assert.equal(metrics.theme, theme);
          assert.ok(metrics.sw <= metrics.iw, `${tab}: page scrolls horizontally (${metrics.sw} > ${metrics.iw}) ${metrics.wide.join('; ')}`);
          if (['overview', 'approvals', 'advertising'].includes(tab) && [320, 390, 1280].includes(width) && theme === 'light')
            await page.screenshot({path: path.join(__dirname, 'evidence', `superadmin-${tab}-${width}.png`)});
        }
        assert.deepEqual(app.errors, []);
      } finally { await app.close(); }
    });
  }
}
