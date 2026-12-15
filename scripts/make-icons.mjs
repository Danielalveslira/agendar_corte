// Gera os ícones da PWA a partir do logotipo real do app (tesoura da abertura, Intro.html). Executar só quando o logotipo mudar:
//   node scripts/make-icons.mjs        (usa o Chrome/Edge local via playwright-core; saída em frontend/icons/)
// Os PNG gerados ficam versionados: o build (scripts/build.mjs) apenas os copia e não depende de navegador.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'frontend', 'icons');
const BG = '#0B1019', ICON = '#8fa0f6';

// Marca: as mesmas formas da abertura do app (viewBox 24×24), traço arredondado.
const MARK = '<g fill="none" stroke="' + ICON + '" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
  '<circle cx="6" cy="18" r="3"/><path d="M20 4 8.12 15.88"/><circle cx="6" cy="6" r="3"/><path d="M8.12 8.12 12 12"/><path d="M14.47 14.48 20 20"/></g>';

function svg(size, { scale, rounded }) {
  const offset = (size - 24 * scale) / 2;
  const rect = rounded ? '<rect width="' + size + '" height="' + size + '" rx="' + Math.round(size * 0.22) + '" fill="' + BG + '"/>' : '<rect width="' + size + '" height="' + size + '" fill="' + BG + '"/>';
  return '<svg xmlns="http://www.w3.org/2000/svg" width="' + size + '" height="' + size + '" viewBox="0 0 ' + size + ' ' + size + '">' + rect +
    '<g transform="translate(' + offset + ' ' + offset + ') scale(' + scale + ')">' + MARK + '</g></svg>';
}

const targets = [
  // nome, tamanho, escala da marca (24 unidades × escala), cantos arredondados
  ['icon-192.png', 192, 192 * 0.58 / 24, true],
  ['icon-512.png', 512, 512 * 0.58 / 24, true],
  ['icon-maskable-512.png', 512, 512 * 0.44 / 24, false],   // zona segura do maskable: marca dentro do círculo central de 80%
  ['apple-touch-icon.png', 180, 180 * 0.56 / 24, false],     // o iOS aplica os cantos
  ['favicon-32.png', 32, 32 * 0.7 / 24, true]
];

fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, 'logo.svg'), svg(512, { scale: 512 * 0.58 / 24, rounded: true }) + '\n');

const { chromium } = require('playwright-core');
const candidates = [process.env.BROWSER_PATH, 'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome', '/usr/bin/chromium'].filter(Boolean);
const executablePath = candidates.find(p => fs.existsSync(p));
if (!executablePath) { console.error('Nenhum Chrome/Edge encontrado (defina BROWSER_PATH).'); process.exit(1); }
const browser = await chromium.launch({ executablePath, headless: true });
try {
  for (const [name, size, scale, rounded] of targets) {
    const page = await browser.newPage({ viewport: { width: size, height: size }, deviceScaleFactor: 1 });
    await page.setContent('<html><body style="margin:0;background:transparent">' + svg(size, { scale, rounded }) + '</body></html>');
    await page.screenshot({ path: path.join(out, name), omitBackground: true, clip: { x: 0, y: 0, width: size, height: size } });
    await page.close();
    console.log('ok', name);
  }
} finally { await browser.close(); }
