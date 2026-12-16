/**
 * PWA ponta a ponta (navegador real): build estático + Worker REAL + Apps Script REAL simulado (vm). Cobre manifest/ícones, CSP, Service Worker
 * (cache, offline, atualização, recuperação), instalação, sessão por cookie, CSRF, várias abas e responsividade.
 * LIMITES: roda em http://127.0.0.1 (cookies sem __Host-), Chrome/Chromium headless; NÃO é Safari/iOS nem aparelho físico — as variações de
 * iOS/Android são simuladas por user agent. Não prova o comportamento do runtime Cloudflare (ver docs/TESTES.md).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startPwaEnv, buildTo, unavailableReason, launchBrowser } = require('./pwa-env');
const { mailbox } = require('../helpers/auth');

const skip = unavailableReason() || false;
const evidence = name => path.join(__dirname, 'evidence', name);
let browser, distA, distB, distKill;
const ENVS = [];

test.before(async () => {
  if (skip) return;
  distA = buildTo('a'); distB = buildTo('b', ['--no-minify']); distKill = buildTo('kill', ['--kill-sw']);
  browser = await launchBrowser();
});
test.after(async () => {
  for (const env of ENVS) await env.stop().catch(() => {});
  if (browser) await browser.close().catch(() => {});
  for (const dir of [distA, distB, distKill]) if (dir) { fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(dir + '-meta', { recursive: true, force: true }); }
});

async function env(dist) { const e = await startPwaEnv({ dist: dist || distA }); ENVS.push(e); return e; }
async function session(e, options) {
  const context = await browser.newContext(Object.assign({ viewport: { width: 390, height: 800 }, serviceWorkers: 'allow', permissions: [] }, options || {}));
  const page = await context.newPage();
  const problems = [];
  page.on('pageerror', error => problems.push('pageerror: ' + error.message));
  page.on('console', m => { if (m.type() === 'error') problems.push('console: ' + m.text()); });
  await page.addInitScript(() => { window.__csp = []; document.addEventListener('securitypolicyviolation', ev => window.__csp.push(ev.violatedDirective + ' ' + ev.blockedURI)); });
  return { context, page, problems, close: () => context.close() };
}
async function ready(page, url, query) {
  await page.goto(url + '/' + (query || ''), { waitUntil: 'load' });
  await page.waitForFunction(() => window.__BOOT__ && document.getElementById('topbar') && document.getElementById('topbar').children.length > 0, null, { timeout: 15000 });
  await page.waitForSelector('#app-intro', { state: 'detached', timeout: 8000 }).catch(() => {});
}
const person = email => ({ role: 'client', name: 'Maria Teste', email, phone: '(84) 99888-7766', birth_date: '1998-06-15', state: 'RN', city: 'Natal', ibge_city_code: '2408102', password: 'senhasegura123' });
async function signUp(page, email) {
  await page.evaluate(async p => { const r = await AgendaTransport.invoke('apiRegister', [p]); if (!r.ok) throw new Error(r.error.code); }, person(email));
  const code = (/(\d{6})/.exec(mailbox[mailbox.length - 1].body) || [])[1];
  return page.evaluate(async d => { const r = await AgendaTransport.invoke('apiVerifyEmail', [d]); if (!r.ok) throw new Error(r.error.code); return r.data; }, { email, code });
}
const waitSW = page => page.evaluate(async () => { const reg = await navigator.serviceWorker.ready; return !!reg.active; });

test('P01 manifest, ícones e cabeçalho do documento', { skip }, async () => {
  const e = await env(); const s = await session(e);
  await ready(s.page, e.url);
  const info = await s.page.evaluate(async () => {
    const link = document.querySelector('link[rel=manifest]');
    const res = await fetch(link.href); const manifest = await res.json();
    const sizes = [];
    for (const icon of manifest.icons) {
      const img = new Image(); img.src = icon.src;
      await img.decode(); sizes.push([icon.purpose, img.naturalWidth, img.naturalHeight]);
    }
    return { type: res.headers.get('content-type'), manifest, sizes, apple: !!document.querySelector('link[rel=apple-touch-icon]'), favicon: !!document.querySelector('link[rel=icon]'),
      theme: document.querySelector('meta[name=theme-color]').content, viewport: document.querySelector('meta[name=viewport]').content, lang: document.documentElement.lang };
  });
  const m = info.manifest;
  assert.match(info.type, /manifest\+json/);
  assert.deepEqual([m.id, m.name, m.short_name, m.lang, m.start_url, m.scope, m.display, m.background_color, m.theme_color], ['/', 'Agenda de Cortes', 'Agenda', 'pt-BR', '/', '/', 'standalone', '#0B1019', '#0B1019']);
  assert.equal(m.orientation, undefined, 'orientação não é forçada');
  assert.deepEqual(info.sizes, [['any', 192, 192], ['any', 512, 512], ['maskable', 512, 512]]);
  assert.ok(info.apple && info.favicon && info.theme === '#0B1019' && /viewport-fit=cover/.test(info.viewport) && info.lang === 'pt-BR');
  assert.equal(JSON.stringify(m).match(/@|token|email/i), null, 'sem dado pessoal no manifest');
  assert.deepEqual(s.problems, []);
  await s.close();
});

test('P02 CSP sem violações nas 3 páginas; TV não carrega o pacote principal; sem google.script em modo HTTP', { skip }, async () => {
  const e = await env(); const s = await session(e);
  await ready(s.page, e.url);
  assert.deepEqual(await s.page.evaluate(() => window.__csp), []);
  assert.equal(await s.page.evaluate(() => window.AgendaTransport.mode), 'http');
  assert.equal(await s.page.evaluate(() => typeof window.google), 'undefined', 'a PWA não depende de google.script');
  // superadmin
  await s.page.goto(e.url + '/superadmin/'); await s.page.waitForSelector('#superadmin-app *', { timeout: 15000 });
  assert.deepEqual(await s.page.evaluate(() => window.__csp), []);
  assert.ok(await s.page.evaluate(() => !!window.__APP_IDENTITY__));
  // TV
  const loaded = []; s.page.on('request', r => { if (/\.js(\?|$)/.test(r.url())) loaded.push(r.url()); });
  await s.page.goto(e.url + '/tv/?p=nao-existe'); await s.page.waitForSelector('#tv', { timeout: 15000 }); await s.page.waitForTimeout(500);
  assert.deepEqual(await s.page.evaluate(() => window.__csp), []);
  assert.equal(loaded.some(u => /ProPanel|Scripts|Components|SuperadminClient/.test(u)), false, 'a TV não carrega o pacote do app: ' + loaded.join(','));
  assert.equal(await s.page.evaluate(() => (document.cookie.match(/sid/) || []).length), 0);
  assert.deepEqual(s.problems.filter(p => !/401|403|404|Failed to load resource/.test(p)), []);
  await s.close();
});

test('P03 Service Worker: instala, pré-cacheia só estáticos, nunca a API; arquivos viram cache-first', { skip }, async () => {
  const e = await env(); const s = await session(e);
  await ready(s.page, e.url); await waitSW(s.page);
  const cached = await s.page.evaluate(async () => { const out = {}; for (const name of await caches.keys()) out[name] = (await (await caches.open(name)).keys()).map(r => new URL(r.url).pathname); return out; });
  const names = Object.keys(cached).filter(n => n.startsWith('agenda-static-'));
  assert.equal(names.length, 1);
  const urls = cached[names[0]];
  assert.ok(urls.includes('/offline') && urls.some(u => /^\/assets\/Scripts\./.test(u)) && urls.includes('/icons/icon-512.png'));
  assert.equal(urls.some(u => u.startsWith('/api/')), false);
  assert.equal(urls.some(u => u === '/' || u.endsWith('.html')), false, 'HTML não é guardado');
  // com o SW controlando, nova carga serve os arquivos do cache (sem ir à rede)
  await s.page.reload(); await s.page.waitForFunction(() => !!navigator.serviceWorker.controller);
  e.state.hits.length = 0;
  await s.page.reload({ waitUntil: 'load' });
  await s.page.waitForFunction(() => window.__BOOT__ && document.getElementById('topbar').children.length > 0);
  assert.equal(e.state.hits.filter(h => h.startsWith('GET /assets/')).length, 0, 'arquivos com hash vêm do cache: ' + e.state.hits.filter(h => /assets/.test(h)).join(','));
  assert.ok(e.state.hits.some(h => h === 'GET /api/v1/bootstrap'), 'a API sempre vai à rede');
  await s.close();
});

test('P04 offline: página própria com "Tentar novamente"; ao voltar a conexão o app abre; nada é executado offline', { skip }, async () => {
  const e = await env(); const s = await session(e);
  await ready(s.page, e.url); await waitSW(s.page); await s.page.reload(); await s.page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await s.context.setOffline(true);
  await s.page.goto(e.url + '/superadmin/', { waitUntil: 'load' }).catch(() => {});
  await s.page.waitForSelector('#retry', { timeout: 8000 });
  assert.match(await s.page.textContent('h1'), /sem conexão/i);
  assert.match(await s.page.textContent('main'), /Nenhuma ação foi realizada/);
  await s.page.screenshot({ path: evidence('pwa-offline-390.png') });
  await s.page.click('#retry');
  await s.page.waitForFunction(() => /Continua sem conexão/.test(document.getElementById('status').textContent));
  await s.context.setOffline(false);
  await s.page.click('#retry');
  await s.page.waitForURL(e.url + '/', { timeout: 8000 });
  await s.page.waitForFunction(() => window.__BOOT__ && document.getElementById('topbar').children.length > 0);
  await s.close();
});

test('P05 sessão: cookie HttpOnly, nenhum token em JS/storage/cache; recarregar mantém a conta; logout limpa', { skip }, async () => {
  const e = await env(); const s = await session(e);
  await ready(s.page, e.url); await waitSW(s.page);
  const data = await signUp(s.page, 'p05@example.com');
  assert.match(data.authToken, /^@cookie\.[0-9a-f]{8}$/);
  const cookies = await s.context.cookies();
  const sid = cookies.find(c => c.name === 'sid'), csrf = cookies.find(c => c.name === 'csrf');
  assert.ok(sid.httpOnly && sid.sameSite === 'Lax' && csrf && !csrf.httpOnly && csrf.sameSite === 'Strict');
  const probe = await s.page.evaluate(async real => ({
    jsCookie: document.cookie, local: JSON.stringify(Object.assign({}, localStorage)), sess: JSON.stringify(Object.assign({}, sessionStorage)),
    caches: (await Promise.all((await caches.keys()).map(async n => Promise.all((await (await caches.open(n)).keys()).map(async r => r.url + (await (await (await caches.open(n)).match(r)).clone().text()).slice(0, 4000)))))).flat().join('\n'),
    real }), sid.value);
  for (const place of ['jsCookie', 'local', 'sess', 'caches']) assert.equal(probe[place].includes(sid.value), false, 'token vazou em ' + place);
  assert.equal(probe.caches.includes('p05@example.com'), false, 'nenhum dado privado em cache');
  await s.page.reload(); await s.page.waitForFunction(() => window.__BOOT__ && AgendaTransport.marker());   // sessão reconhecida após recarregar (cookie)
  const boot = await s.page.evaluate(() => AgendaTransport.invoke('apiGetSessionBoot', [AgendaTransport.marker(), null, null]));
  assert.equal(boot.data.user.email, 'p05@example.com');
  await s.page.evaluate(() => AgendaTransport.invoke('apiLogout', [AgendaTransport.marker()]));
  assert.equal((await s.context.cookies()).some(c => c.name === 'sid'), false);
  assert.equal(await s.page.evaluate(() => AgendaTransport.marker()), '');
  assert.deepEqual(s.problems.filter(p => !/40[13]/.test(p)), []);
  await s.close();
});

test('P06 várias abas: logout e troca de conta em uma aba recarregam a outra sem expor a conta anterior', { skip }, async () => {
  const e = await env(); const s = await session(e);
  await ready(s.page, e.url);
  await signUp(s.page, 'aba1@example.com');
  await s.page.reload(); await s.page.waitForFunction(() => window.__BOOT__ && AgendaTransport.marker());
  const second = await s.context.newPage();
  await ready(second, e.url);
  assert.ok(await second.evaluate(() => AgendaTransport.marker()), 'a segunda aba nasce logada (mesmo cookie)');
  const navigated = second.waitForEvent('load', { timeout: 10000 });
  await s.page.evaluate(() => AgendaTransport.invoke('apiLogout', [AgendaTransport.marker()]));
  await navigated;                                           // BroadcastChannel → a outra aba recarrega
  await second.waitForFunction(() => window.__BOOT__ && document.getElementById('topbar').children.length > 0);
  assert.equal(await second.evaluate(() => AgendaTransport.marker()), '');
  assert.equal((await second.evaluate(() => document.body.innerText)).includes('aba1@example.com'), false);
  await s.close();
});

test('P07 instalação: cartão discreto (Android/desktop), dispensa lembrada, entrada permanente no Perfil, instruções no iOS', { skip }, async () => {
  const e = await env(); const s = await session(e);
  await ready(s.page, e.url); await waitSW(s.page);
  await s.page.evaluate(() => { window.__prompted = 0; const ev = new Event('beforeinstallprompt', { cancelable: true }); ev.prompt = () => { window.__prompted++; return Promise.resolve(); }; ev.userChoice = Promise.resolve({ outcome: 'dismissed' }); window.dispatchEvent(ev); });
  await s.page.waitForSelector('.pwa-card', { timeout: 10000 });
  const card = await s.page.textContent('.pwa-card');
  assert.match(card, /Instale nosso aplicativo/); assert.match(card, /Instalar aplicativo/); assert.match(card, /Agora não/);
  assert.equal(await s.page.evaluate(() => window.__prompted), 0, 'nenhum prompt sem clique do usuário');
  await s.page.screenshot({ path: evidence('pwa-install-card-390.png') });
  const box = await s.page.locator('.pwa-card').boundingBox();
  assert.ok(box.x >= 0 && box.x + box.width <= 390 && box.y >= 0 && box.y + box.height <= 800);
  await s.page.click('.pwa-card .pwa-secondary');
  assert.equal(await s.page.locator('.pwa-card').count(), 0);
  await s.page.reload(); await s.page.waitForFunction(() => window.__BOOT__);
  await s.page.evaluate(() => { const ev = new Event('beforeinstallprompt', { cancelable: true }); ev.prompt = () => { window.__prompted++; return Promise.resolve(); }; ev.userChoice = Promise.resolve({ outcome: 'accepted' }); window.dispatchEvent(ev); });
  await s.page.waitForTimeout(6800);
  assert.equal(await s.page.locator('.pwa-card').count(), 0, 'convite dispensado não reaparece');
  // entrada permanente: Perfil → Instalar aplicativo (usa o convite nativo guardado)
  await s.page.evaluate(() => { window.__prompted = 0; });
  await s.page.click('#bottom-nav button[data-tab="profile"]');
  await s.page.waitForSelector('[data-action="pwa-install"]');
  await s.page.click('[data-action="pwa-install"]');
  await s.page.waitForFunction(() => window.__prompted === 1);
  // sem convite nativo: mostra instruções (nunca afirma que instalou)
  await s.page.click('[data-action="pwa-install"]');
  await s.page.waitForSelector('dialog.pwa-dialog[open]');
  assert.match(await s.page.textContent('dialog.pwa-dialog'), /Se a opção não aparecer|Abra o menu|ícone de instalação/);
  assert.equal(/já está instalado|instalado com sucesso/i.test(await s.page.textContent('dialog.pwa-dialog')), false);
  await s.page.click('dialog.pwa-dialog button');
  await s.close();
  // iOS (simulado por user agent)
  const ios = await session(e, { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1', isMobile: true, hasTouch: true });
  await ready(ios.page, e.url);
  await ios.page.waitForSelector('.pwa-card', { timeout: 10000 });
  assert.match(await ios.page.textContent('.pwa-card'), /Compartilhar.*Adicionar à Tela de Início/);
  assert.equal(await ios.page.locator('.pwa-card .pwa-primary').count(), 0, 'iOS: só instruções, sem botão falso de instalar');
  await ios.close();
});

test('P08 atualização: aviso discreto, "Depois" respeitado, bloqueio com operação em andamento, "Atualizar agora" troca de versão', { skip }, async () => {
  const e = await env(distA); const s = await session(e);
  await ready(s.page, e.url); await waitSW(s.page);
  const versionOf = () => s.page.evaluate(() => new Promise(resolve => { navigator.serviceWorker.addEventListener('message', ev => { if (ev.data && ev.data.type === 'VERSION') resolve(ev.data.build); }, { once: true }); navigator.serviceWorker.controller.postMessage({ type: 'GET_VERSION' }); }));
  await s.page.reload(); await s.page.waitForFunction(() => !!navigator.serviceWorker.controller);
  const before = await versionOf();
  e.setDist(distB);   // nova implantação publicada
  await s.page.evaluate(() => navigator.serviceWorker.getRegistration().then(r => r.update()));
  await s.page.waitForSelector('.pwa-update', { timeout: 10000 });
  assert.match(await s.page.textContent('.pwa-update'), /Uma nova versão está disponível/);
  assert.equal(await versionOf(), before, 'a versão antiga continua ativa até o usuário aceitar (sem skipWaiting)');
  await s.page.waitForSelector('#app-intro', { state: 'detached', timeout: 8000 }).catch(() => {});   // a abertura animada some antes da captura
  await s.page.screenshot({ path: evidence('pwa-update-390.png') });
  await s.page.click('.pwa-update .pwa-secondary');
  assert.equal(await s.page.locator('.pwa-update').count(), 0);
  // reaparece na próxima verificação; com operação crítica em andamento o app NÃO atualiza
  await s.page.reload(); await s.page.waitForFunction(() => window.__BOOT__);
  await s.page.waitForSelector('.pwa-update', { timeout: 10000 });
  await s.page.evaluate(() => { const b = document.createElement('button'); b.id = 'busy-probe'; b.setAttribute('aria-busy', 'true'); document.body.appendChild(b); });
  await s.page.click('.pwa-update .pwa-primary');
  assert.match(await s.page.textContent('.pwa-update'), /Conclua o que está fazendo/);
  assert.equal(await versionOf(), before);
  await s.page.evaluate(() => document.getElementById('busy-probe').remove());
  const reloaded = s.page.waitForEvent('load', { timeout: 10000 });
  await s.page.click('.pwa-update .pwa-primary');
  await reloaded;
  await s.page.waitForFunction(() => !!navigator.serviceWorker.controller && window.__BOOT__);
  const after = await versionOf();
  assert.notEqual(after, before);
  const caches2 = await s.page.evaluate(() => caches.keys());
  assert.equal(caches2.filter(n => n.startsWith('agenda-static-')).length, 2, 'versão atual + anterior retidas para abas antigas');
  assert.deepEqual(s.problems, []);
  await s.close();
});

test('P09 SW defeituoso: o kill switch remove caches e o registro; o app volta a funcionar sem SW', { skip }, async () => {
  const e = await env(distA); const s = await session(e);
  await ready(s.page, e.url); await waitSW(s.page);
  e.setDist(distKill);
  await s.page.evaluate(() => navigator.serviceWorker.getRegistration().then(r => r.update()));
  await s.page.waitForFunction(async () => (await navigator.serviceWorker.getRegistrations()).length === 0, null, { timeout: 15000 });
  await s.page.waitForFunction(async () => (await caches.keys()).length === 0, null, { timeout: 15000 });   // limpeza final do kill switch (assíncrona)
  await s.page.goto(e.url + '/'); await s.page.waitForFunction(() => window.__BOOT__);
  await s.close();
});

test('P10 CSRF e isolamento no navegador: pedido forjado, token trocado e API desconhecida', { skip }, async () => {
  const e = await env(); const s = await session(e);
  await ready(s.page, e.url);
  const r = await s.page.evaluate(async () => {
    const send = (headers, body) => fetch('/api/v1/rpc/apiLogin', { method: 'POST', headers, body }).then(async x => [x.status, (await x.json()).error.code]);
    return { none: await send({ 'Content-Type': 'application/json' }, '{"args":[{}]}'), wrong: await send({ 'Content-Type': 'application/json', 'X-CSRF-Token': 'a.b' }, '{"args":[{}]}'),
      text: await send({ 'Content-Type': 'text/plain', 'X-CSRF-Token': document.cookie.split('csrf=')[1] }, '{"args":[{}]}'),
      unknown: await fetch('/api/v1/outra').then(async x => [x.status, x.headers.get('content-type')]) };
  });
  assert.deepEqual(r.none, [403, 'CSRF_INVALID']); assert.deepEqual(r.wrong, [403, 'CSRF_INVALID']); assert.equal(r.text[0], 415);
  assert.equal(r.unknown[0], 404); assert.match(r.unknown[1], /json/);
  // um site de OUTRA origem não consegue ler a API nem enviar com credenciais válidas (Origin diferente)
  const evil = await s.context.newPage();
  await evil.route('http://evil.test/**', route => route.fulfill({ status: 200, contentType: 'text/html', body: '<html><body>x</body></html>' }));
  await evil.goto('http://evil.test/');
  const cross = await evil.evaluate(async url => { try { const x = await fetch(url + '/api/v1/rpc/apiLogin', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: '{"args":[{}]}' }); return x.status; } catch (_) { return 'bloqueado'; } }, e.url);
  assert.ok(cross === 'bloqueado' || cross === 403, 'resultado: ' + cross);
  await s.close();
});

test('P11 sessão adulterada/expirada: o app abre como visitante e o cookie ruim é descartado', { skip }, async () => {
  const e = await env(); const s = await session(e);
  await s.context.addCookies([{ name: 'sid', value: 'usr_x.assinatura-falsa', url: e.url, httpOnly: true }]);
  await ready(s.page, e.url);
  const boot = await s.page.evaluate(() => AgendaTransport.invoke('apiGetSessionBoot', [AgendaTransport.marker(), null, null]));
  assert.ok(boot.ok);   // apiGetSessionBoot tolera token inválido (visitante)
  const r = await s.page.evaluate(() => AgendaTransport.invoke('apiGetMyActiveAppointment', [AgendaTransport.marker()]));
  assert.equal(r.ok, false); assert.equal(r.error.code, 'UNAUTHORIZED');
  assert.equal((await s.context.cookies()).some(c => c.name === 'sid'), false);
  await s.close();
});

for (const theme of ['light', 'dark']) {
  test('P12 responsividade (' + theme + '): sem rolagem horizontal de 320 a 1920 px; cartão de instalação dentro da tela e com alvos ≥ 44 px', { skip }, async () => {
    const e = await env(); const s = await session(e, { colorScheme: theme });
    for (const width of [320, 360, 375, 390, 414, 768, 1024, 1440, 1920]) {
      await s.page.setViewportSize({ width, height: width < 768 ? 800 : 900 });
      await ready(s.page, e.url);
      const overflow = await s.page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      assert.ok(overflow <= 0, width + 'px: rolagem horizontal ' + overflow);
      await s.page.evaluate(() => { const ev = new Event('beforeinstallprompt', { cancelable: true }); ev.prompt = () => Promise.resolve(); ev.userChoice = Promise.resolve({ outcome: 'dismissed' }); window.dispatchEvent(ev); });
      await s.page.waitForSelector('.pwa-card', { timeout: 10000 });
      const geometry = await s.page.evaluate(() => { const c = document.querySelector('.pwa-card').getBoundingClientRect(); return { c: [c.left, c.right, c.top, c.bottom], buttons: Array.from(document.querySelectorAll('.pwa-card button')).map(b => b.getBoundingClientRect().height), w: innerWidth, h: innerHeight }; });
      assert.ok(geometry.c[0] >= 0 && geometry.c[1] <= geometry.w && geometry.c[2] >= 0 && geometry.c[3] <= geometry.h, width + 'px: cartão fora da tela ' + geometry.c);
      assert.ok(geometry.buttons.every(h => h >= 44), width + 'px: alvo de toque pequeno ' + geometry.buttons);
      if (width === 390 || width === 1440) await s.page.screenshot({ path: evidence('pwa-' + theme + '-' + width + '.png') });
      await s.page.evaluate(() => { localStorage.clear(); });
    }
    await s.close();
  });
}

test('P13 pacote profissional sob demanda: visitante e cliente nunca o baixam; o profissional o carrega ao abrir o painel; falha de rede é recuperável', { skip }, async () => {
  const e = await env(); const s = await session(e, { serviceWorkers: 'block' });   // sem SW: page.route enxerga (e pode abortar) as requisições
  const proFiles = ['Analytic', 'ProfileUI', 'TvQr', 'TvView', 'ProPanel'];
  const requested = [];
  s.page.on('request', req => { const m = /\/assets\/([A-Za-z]+)\.[0-9a-f]+\.js$/.exec(new URL(req.url()).pathname); if (m && proFiles.includes(m[1])) requested.push(m[1]); });
  await ready(s.page, e.url);
  assert.deepEqual(requested, [], 'visitante: nenhum arquivo do painel profissional');
  assert.equal(await s.page.evaluate(() => typeof ProUI), 'undefined');
  // cliente logado também não baixa
  const email = 'pro.lazy@example.test';
  await signUp(s.page, email);
  await s.page.reload(); await s.page.waitForFunction(() => window.__BOOT__ && document.getElementById('topbar').children.length > 0);
  assert.deepEqual(requested, [], 'cliente logado: nenhum arquivo do painel profissional');
  // a conta passa a profissional (como após a aprovação do cadastro) e o painel é aberto
  e.world.context.DB.updateRowByKey('USERS', 'email', email, { role: 'professional' });
  // 1ª tentativa: a rede falha ao baixar o pacote → o app continua na tela do cliente e avisa
  await s.page.route(/\/assets\/(ProPanel|Analytic|ProfileUI|TvQr|TvView)\.[0-9a-f]+\.js$/, route => route.abort());
  await s.page.reload(); await s.page.waitForSelector('[data-action="go-admin"]', { timeout: 15000 });
  await s.page.click('[data-action="go-admin"]');
  await s.page.waitForSelector('#toast:not(.hidden)', { timeout: 10000 });
  assert.match(await s.page.textContent('#toast'), /Não foi possível carregar esta parte/);
  assert.equal(await s.page.evaluate(() => typeof ProUI), 'undefined');
  assert.equal(await s.page.locator('#admin-content').count(), 0, 'continua fora do painel');
  // 2ª tentativa com rede: o painel abre e SÓ então os arquivos são pedidos
  await s.page.unroute(/\/assets\/(ProPanel|Analytic|ProfileUI|TvQr|TvView)\.[0-9a-f]+\.js$/);
  requested.length = 0;
  await s.page.click('[data-action="go-admin"]');
  await s.page.waitForSelector('#admin-content', { timeout: 15000 });
  assert.deepEqual([...new Set(requested)].sort(), [...proFiles].sort());
  assert.equal(await s.page.evaluate(() => typeof ProUI), 'object');
  assert.deepEqual(s.problems.filter(p => !/Failed to load resource|net::ERR_FAILED/.test(p)), []);
  await s.close();
});

const PRO_CHUNK = /\/assets\/(ProPanel|Analytic|ProfileUI|TvQr|TvView)\.[0-9a-f]+\.js$/;
const logoutClick = async page => { await page.locator('[data-action="go-tab"][data-tab="profile"]').first().evaluate(el => el.click()); await page.locator('[data-action="logout"]').first().evaluate(el => el.click()); };

test('P14 logout do cliente: sem ProfileUI e sem baixar o pacote profissional; falha de rede não finge que saiu; erro técnico nunca vira toast', { skip }, async () => {
  const e = await env(); const s = await session(e, { serviceWorkers: 'block' });
  const requested = [];
  s.page.on('request', req => { if (PRO_CHUNK.test(new URL(req.url()).pathname)) requested.push(new URL(req.url()).pathname); });
  await ready(s.page, e.url);
  await signUp(s.page, 'p14@example.test');
  await s.page.reload(); await s.page.waitForFunction(() => window.__BOOT__ && AgendaTransport.marker() && document.getElementById('topbar').children.length > 0);
  assert.equal(await s.page.evaluate(() => typeof ProfileUI), 'undefined', 'cliente não tem ProfileUI');
  // 1) revogação incerta: a resposta do logout não chega → continua conectado, com aviso claro (sem "ProfileUI is not defined")
  await s.page.route('**/api/v1/rpc/apiLogout', route => route.abort());
  await logoutClick(s.page);
  await s.page.waitForSelector('#toast:not(.hidden)', { timeout: 10000 });
  const uncertain = await s.page.textContent('#toast');
  assert.match(uncertain, /continua conectado/i);
  assert.doesNotMatch(uncertain, /not defined|ReferenceError|undefined/i);
  assert.ok(await s.page.evaluate(() => AgendaTransport.marker()), 'sessão mantida: nada foi apagado sem confirmação do servidor');
  // 2) com rede: sai de verdade (cookie e marcador limpos) e volta a visitante
  await s.page.unroute('**/api/v1/rpc/apiLogout');
  await logoutClick(s.page);
  await s.page.waitForFunction(() => !AgendaTransport.marker(), null, { timeout: 10000 });
  assert.equal((await s.context.cookies()).some(c => c.name === 'sid'), false);
  assert.equal(await s.page.evaluate(() => /ProfileUI is not defined/.test(document.getElementById('toast').textContent)), false);
  assert.deepEqual(requested, [], 'visitante → cliente → logout: o pacote profissional nunca foi pedido');
  assert.deepEqual(s.problems.filter(p => !/Failed to load resource|net::ERR_FAILED/.test(p)), []);
  await s.close();
});

test('P15 links públicos: perfil e TV sempre na origem da Cloudflare, mesmo com link antigo do Apps Script; sem open redirect', { skip }, async () => {
  const e = await env(); const s = await session(e, { serviceWorkers: 'block' });
  await ready(s.page, e.url);
  const email = 'p15.pro@example.test';
  await signUp(s.page, email);
  e.world.context.DB.updateRowByKey('USERS', 'email', email, { role: 'professional', slug: 'p15-pro' });
  await s.page.reload(); await s.page.waitForSelector('[data-action="go-admin"]', { timeout: 15000 });
  await s.page.click('[data-action="go-admin"]');
  await s.page.waitForSelector('#admin-content', { timeout: 15000 });
  await s.page.locator('[data-action="admin-tab"][data-tab="more"]').first().evaluate(el => el.click());
  const hrefs = await s.page.$$eval('#admin-content a[href]', list => list.map(a => a.href));
  const profile = hrefs.find(h => /[?&]p=p15-pro/.test(h));
  assert.equal(profile, e.url + '/?p=p15-pro', '"Ver meu perfil público" abre a Cloudflare (sem script.google.com)');
  assert.equal(hrefs.some(h => /script\.google\.com|googleusercontent/.test(h)), false);
  // regras do navegador: link antigo/desatualizado nunca é seguido às cegas
  const out = await s.page.evaluate(() => {
    const key = 'a'.repeat(128);
    return {
      legacyProfile: AgendaLinks.profile('', 'https://script.google.com/macros/s/AKfycbxEXEMPLO/exec?p=joao'),
      bySlug: AgendaLinks.profile('Joao-1', 'https://outro.example/?p=zzz'),
      evil: AgendaLinks.profile('', 'https://evil.example/?p=../../x'),
      noSlug: AgendaLinks.profile('', ''),
      legacyTv: AgendaLinks.tv('https://script.google.com/macros/s/AKfycbxEXEMPLO/exec?p=joao&page=tv#tv=' + key, ''),
      tvNoKey: AgendaLinks.tv('', 'joao'),
      tvBadKey: AgendaLinks.tv('https://x.example/tv/?p=joao#tv=../..//<script>', ''),
      key
    };
  });
  assert.equal(out.legacyProfile, e.url + '/?p=joao');
  assert.equal(out.bySlug, e.url + '/?p=joao-1');
  assert.equal(out.evil, ''); assert.equal(out.noSlug, '');
  assert.equal(out.legacyTv, e.url + '/tv/?p=joao#tv=' + out.key);
  assert.equal(out.tvNoKey, e.url + '/tv/?p=joao');
  assert.equal(out.tvBadKey, e.url + '/tv/?p=joao', 'chave inválida nunca é propagada');
  // rotas canônicas existem e o link legado da TV é encaminhado para /tv/
  const tvPage = await s.context.request.get(e.url + '/tv/?p=joao');
  assert.equal(tvPage.status(), 200);
  await s.page.goto(e.url + '/?page=tv&p=joao#tv=' + out.key, { waitUntil: 'load' });
  await s.page.waitForURL(u => u.pathname === '/tv/', { timeout: 10000 });
  assert.equal(new URL(s.page.url()).searchParams.get('p'), 'joao');
  // a TV consome o fragmento (que só existe no navegador) e o remove da barra de endereço (a chave de teste não existe no servidor, então é descartada depois)
  await s.page.waitForFunction(() => location.hash === '', null, { timeout: 10000 });
  assert.equal(e.state.hits.some(h => h.includes('tv=') || h.includes(out.key)), false, 'a chave nunca foi enviada ao servidor');
  await s.close();
});

test('P16 instalação: marca antiga de "instalado" não impede reinstalar; convite não aparece sobre modal aberto; "appinstalled" esconde o convite', { skip }, async () => {
  const e = await env(); const s = await session(e);
  await s.context.addInitScript(() => { try { if (!localStorage.getItem('agenda_pwa')) localStorage.setItem('agenda_pwa', JSON.stringify({ installedAt: Date.now() - 86400000 })); } catch (_) {} });
  await ready(s.page, e.url);
  assert.equal(await s.page.evaluate(() => AgendaPwa.installed()), false, 'preferência gravada não prova instalação (pode ter sido desinstalado)');
  assert.equal(await s.page.evaluate(() => AgendaPwa.showMenuEntry()), true);
  // modal aberto: o convite espera (não interrompe login/agendamento)
  await s.page.evaluate(() => { const b = document.getElementById('modal-backdrop'); b.classList.remove('hidden'); });
  await s.page.evaluate(() => { const ev = new Event('beforeinstallprompt', { cancelable: true }); ev.prompt = () => Promise.resolve(); ev.userChoice = Promise.resolve({ outcome: 'dismissed' }); window.dispatchEvent(ev); });
  assert.equal(await s.page.evaluate(() => JSON.parse(localStorage.getItem('agenda_pwa') || '{}').installedAt || 0), 0, 'o navegador ofereceu instalar: a marca antiga é descartada');
  await s.page.waitForTimeout(6800);
  assert.equal(await s.page.locator('.pwa-card').count(), 0, 'sem convite sobre modal aberto');
  // appinstalled na sessão: considera instalado e some com o convite
  await s.page.evaluate(() => window.dispatchEvent(new Event('appinstalled')));
  assert.equal(await s.page.evaluate(() => AgendaPwa.installed()), true);
  await s.close();
});

const MD_CHUNK = /\/assets\/MarkdownVendor\.[0-9a-f]+\.js$/;
test('P17 Markdown sob demanda: a Início não baixa o analisador; o assistente o baixa uma vez e o texto formatado aparece', { skip }, async () => {
  const e = await env(); const s = await session(e, { serviceWorkers: 'block' });
  const requested = [];
  s.page.on('request', req => { if (MD_CHUNK.test(new URL(req.url()).pathname)) requested.push(new URL(req.url()).pathname); });
  await ready(s.page, e.url);
  assert.equal(await s.page.evaluate(() => typeof marked), 'undefined', 'o analisador Markdown não faz parte do carregamento inicial');
  assert.deepEqual(requested, [], 'a Início não pede o analisador');
  assert.equal(await s.page.evaluate(() => typeof MarkdownRenderer.render), 'function', 'o renderizador seguro (pequeno) continua disponível');
  // texto formatado sem o analisador: texto simples seguro, sem executar nada
  const plain = await s.page.evaluate(() => MarkdownRenderer.render('**oi** <img src=x onerror=window.__x=1>'));
  assert.match(plain, /markdown-plain/);
  assert.equal(plain.includes('<img'), false);
  await s.page.waitForFunction(() => typeof marked !== 'undefined', null, { timeout: 15000 });   // o próprio render pediu o pacote
  assert.equal(requested.length, 1, 'baixado uma única vez');
  const formatted = await s.page.evaluate(() => MarkdownRenderer.render('**forte**'));
  assert.match(formatted, /<strong>forte<\/strong>/);
  assert.equal(await s.page.evaluate(() => window.__x), undefined);
  assert.deepEqual(s.problems.filter(p => !/Failed to load resource|net::ERR_FAILED/.test(p)), []);
  await s.close();
});
