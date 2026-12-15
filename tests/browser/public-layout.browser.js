const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {open, ok, unavailableReason} = require('./harness');
const {publicBoot} = require('./fixtures');

const skip = unavailableReason() || false;
const WIDTHS = [320, 360, 375, 390, 412, 768, 1024, 1280];
const evidence = name => path.join(__dirname, 'evidence', name);

async function openPublic(width, theme, rpc) {
  return open({template: 'Index', variables: {bootJson: JSON.stringify(publicBoot())}, theme,
    viewport: {width, height: width >= 768 ? 900 : 760}, touch: width < 768,
    rpc: rpc || (async () => ok(null))});
}

for (const theme of ['light', 'dark']) {
  for (const width of WIDTHS) {
    test(`public page has no horizontal overflow and a reachable composer (${width}px, ${theme})`, {skip}, async () => {
      const app = await openPublic(width, theme);
      try {
        const {page} = app;
        await page.waitForSelector('#main-view *');
        await page.waitForTimeout(300);
        await page.screenshot({path: evidence(`home-${theme}-${width}.png`)});
        await page.click('#bottom-nav [data-tab="assistant"]');
        await page.waitForSelector('#chat-input');
        await page.waitForTimeout(300);
        const metrics = await page.evaluate(() => {
          const doc = document.documentElement;
          const offenders = Array.from(document.querySelectorAll('body *')).filter(el => {
            const box = el.getBoundingClientRect();
            const style = getComputedStyle(el);
            return box.width > 0 && style.position !== 'fixed' && box.right > innerWidth + 1 && !el.closest('[data-scroll-x], .chips, .pro-strip');
          }).slice(0, 5).map(el => el.tagName + '.' + el.className + ' right=' + Math.round(el.getBoundingClientRect().right));
          const input = document.querySelector('#main-view textarea, #main-view input[type="text"]');
          const box = input && input.getBoundingClientRect();
          return {scrollWidth: doc.scrollWidth, innerWidth, offenders, theme: doc.dataset.theme,
            composerVisible: !!box && box.width > 0 && box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight + 2000};
        });
        assert.equal(metrics.theme, theme);
        assert.ok(metrics.scrollWidth <= metrics.innerWidth, `horizontal scroll: ${metrics.scrollWidth} > ${metrics.innerWidth}; ${metrics.offenders.join('; ')}`);
        assert.equal(metrics.composerVisible, true, 'message field inside the viewport width');
        await page.screenshot({path: evidence(`assistant-${theme}-${width}.png`)});
        assert.deepEqual(app.errors, []);
      } finally { await app.close(); }
    });
  }
}
