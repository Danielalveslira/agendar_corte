/**
 * TODOS os modelos de e-mail (autenticação, agendamento, avaliação, conta, assinatura e avisos) renderizados em Chromium a 320, 375, 390, 600 e 1000 px, claro e escuro: sem rolagem horizontal, sem imagens/rede, legíveis.
 * Isto NÃO substitui Gmail/Outlook/Apple Mail reais (bloqueados neste ambiente) — é a verificação local do HTML.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { unavailableReason } = require('./harness');
const { CONTRAST } = require('./a11y-shared');
const { createNotificationsWorld } = require('../helpers/notifications-world');

const skip = unavailableReason() || false;
const CANDIDATES = [process.env.BROWSER_PATH, 'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].filter(Boolean);
const executablePath = CANDIDATES.find(candidate => fs.existsSync(candidate));
let TYPES = null;   // todos os tipos existentes (lidos do próprio EmailTemplates)
const SHOTS = { 320: true, 390: true, 600: true };   // larguras com captura salva em evidence/

for (const scheme of ['light', 'dark']) {
  for (const width of [320, 375, 390, 600, 1000]) {
    test(`ML01 modelos de e-mail legíveis e sem overflow (${width}px, ${scheme})`, { skip }, async () => {
      const { chromium } = require('playwright-core');
      const w = createNotificationsWorld(); const E = w.api.EmailTemplates; TYPES = Array.from(E.TYPES);
      const browser = await chromium.launch({ executablePath, headless: true });
      try {
        const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: scheme });
        const page = await context.newPage();
        const requests = [];
        page.on('request', request => { if (!/^(about|data):/.test(request.url())) requests.push(request.url()); });
        for (const type of TYPES) {
          const out = E.render(type, E.sampleModel(type));
          await page.setContent(out.html, { waitUntil: 'load' });
          const metrics = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: innerWidth, images: document.images.length, scripts: document.scripts.length,
            text: document.body.innerText, bg: getComputedStyle(document.body).backgroundColor }));
          assert.ok(metrics.sw <= metrics.iw, `${type}: overflow ${metrics.sw} > ${metrics.iw}`);
          assert.equal(metrics.images, 0); assert.equal(metrics.scripts, 0);
          assert.match(metrics.text, /Agenda de Cortes/); assert.ok(metrics.text.length > 120, type);
          assert.deepEqual(await page.evaluate(CONTRAST, 'body *'), [], `${type}: contraste`);
          const code = await page.evaluate(() => { const el = document.querySelector('.code'); if (!el) return null; const r = el.getBoundingClientRect(); return { px: parseFloat(getComputedStyle(el).fontSize), right: r.right, left: r.left, iw: innerWidth }; });
          if (code) { assert.ok(code.px >= 32, `${type}: código com ${code.px}px`); assert.ok(code.left >= 0 && code.right <= code.iw, `${type}: código cortado`); }
          const buttons = await page.evaluate(() => Array.from(document.querySelectorAll('a[style*="display:block"]')).map(a => { const r = a.getBoundingClientRect(); return { h: r.height, w: r.width }; }));
          for (const b of buttons) assert.ok(b.h >= 44 && b.w >= 200, `${type}: botão ${b.w}x${b.h}`);
          if (scheme === 'light' && SHOTS[width]) await page.screenshot({ path: path.join(__dirname, 'evidence', `email-${type}-${width}.png`), fullPage: true });
          if (scheme === 'dark' && width === 390) await page.screenshot({ path: path.join(__dirname, 'evidence', `email-${type}-dark-390.png`), fullPage: true });
        }
        assert.deepEqual(requests, [], 'nenhuma requisição de rede ao abrir o e-mail');
      } finally { await browser.close(); }
    });
  }
}
