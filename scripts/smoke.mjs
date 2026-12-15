// Verificação rápida (somente leitura/segura) de uma implantação. Não cria dados, não usa credenciais.
//   node scripts/smoke.mjs https://agenda-de-cortes.<sua-conta>.workers.dev      (ou http://127.0.0.1:8787 no desenvolvimento local)
// Sai com código 1 se qualquer verificação falhar. TLS é SEMPRE verificado (nada de desligar a validação de certificado).
const base = String(process.argv[2] || '').replace(/\/+$/, '');
if (!/^https?:\/\/[^/]+$/.test(base)) { console.error('Uso: node scripts/smoke.mjs <URL-base>'); process.exit(2); }
const isHttps = base.startsWith('https://');
let failed = 0;
const check = (name, ok, detail) => { console.log((ok ? 'OK    ' : 'FALHA ') + name + (detail ? ' — ' + detail : '')); if (!ok) failed++; };
const get = (path, init) => fetch(base + path, Object.assign({ redirect: 'manual' }, init));

try {
  const home = await get('/', { headers: { 'Sec-Fetch-Mode': 'navigate', Accept: 'text/html' } });
  const html = await home.text();
  check('página inicial 200 HTML', home.status === 200 && /text\/html/.test(home.headers.get('content-type') || ''));
  const csp = home.headers.get('content-security-policy') || '';
  check('CSP restritiva (sem unsafe-inline em scripts)', /script-src 'self'/.test(csp) && !/script-src[^;]*unsafe/.test(csp) && /frame-ancestors 'none'/.test(csp) && /object-src 'none'/.test(csp));
  check('nosniff + HSTS (HTTPS)', home.headers.get('x-content-type-options') === 'nosniff' && (!isHttps || /max-age=/.test(home.headers.get('strict-transport-security') || '')));
  check('sem script inline no HTML', !/<script(?![^>]*\bsrc=)[^>]*>/.test(html));

  const manifest = await get('/manifest.webmanifest');
  const m = await manifest.json().catch(() => null);
  check('manifest válido', manifest.status === 200 && m && m.name === 'Agenda de Cortes' && m.display === 'standalone' && m.start_url === '/' && m.icons.length >= 3, (manifest.headers.get('content-type') || ''));
  const sw = await get('/sw.js');
  check('sw.js sem cache longo', sw.status === 200 && /no-cache|max-age=0/.test(sw.headers.get('cache-control') || ''), sw.headers.get('cache-control'));
  check('página offline', (await get('/offline')).status === 200);
  for (const icon of m ? m.icons : []) check('ícone ' + icon.sizes, (await get(icon.src)).status === 200);
  const asset = (html.match(/\/assets\/[^"']+\.css/) || [])[0];
  if (asset) { const r = await get(asset); check('asset com cache imutável', r.status === 200 && /immutable/.test(r.headers.get('cache-control') || ''), r.headers.get('cache-control')); }
  const configUrl = (html.match(/\/assets\/config\.[0-9a-f]+\.js/) || [])[0];
  if (configUrl) {
    const cfgText = await (await get(configUrl)).text(), pro = (/"pro":\[([^\]]*)\]/.exec(cfgText) || [])[1];
    const files = pro ? pro.split(',').map(x => x.replace(/"/g, '')) : [];
    let allOk = files.length >= 4;
    for (const f of files) { const r = await get(f); if (r.status !== 200 || !/javascript/.test(r.headers.get('content-type') || '')) allOk = false; }
    check('pacote profissional (carregado sob demanda) disponível e fora do HTML inicial', allOk && !files.some(f => html.includes(f)), files.length + ' arquivos');
  }
  for (const p of ['/superadmin/', '/tv/']) check('rota ' + p, (await get(p, { headers: { 'Sec-Fetch-Mode': 'navigate', Accept: 'text/html' } })).status === 200);

  const health = await get('/api/v1/health');
  const h = await health.json().catch(() => null);
  check('API health JSON', health.status === 200 && h && h.ok === true, h && h.data && ('ambiente=' + h.data.environment));
  const nf = await get('/api/v1/nao-existe');
  check('API desconhecida → 404 JSON (não HTML)', nf.status === 404 && /json/.test(nf.headers.get('content-type') || ''));
  const noCsrf = await get('/api/v1/rpc/apiLogin', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"args":[{}]}' });
  const nc = await noCsrf.json().catch(() => null);
  check('POST sem token CSRF é barrado (403)', noCsrf.status === 403 && nc && nc.error && nc.error.code === 'CSRF_INVALID');
  check('GET em operação → 405', (await get('/api/v1/rpc/apiLogin')).status === 405);
  const boot = await get('/api/v1/bootstrap');
  const b = await boot.json().catch(() => null);
  check('bootstrap (Worker → Apps Script)', boot.status === 200 && b && b.ok === true && b.data && b.data.page === 'client', boot.status + ' ' + (b && b.error ? b.error.code : ''));
  const cookies = boot.headers.getSetCookie ? boot.headers.getSetCookie() : [];
  const csrf = cookies.find(c => /csrf=/.test(c)) || '';
  check('cookie CSRF: SameSite=Strict' + (isHttps ? ', Secure, prefixo __Host-' : ''), /SameSite=Strict/.test(csrf) && (!isHttps || (/Secure/.test(csrf) && /^__Host-csrf=/.test(csrf))), csrf.split(';')[0].split('=')[0]);
  const miss = await get('/assets/nao-existe.js', { headers: { 'Sec-Fetch-Mode': 'no-cors', 'Sec-Fetch-Dest': 'script' } });
  const missOk = !/text\/html/.test(miss.headers.get('content-type') || '') || miss.status === 404;
  if (isHttps) check('arquivo ausente não vira HTML do app', missOk, miss.status + ' ' + miss.headers.get('content-type'));
  else console.log((missOk ? 'OK    ' : 'AVISO ') + 'arquivo ausente (o wrangler dev local trata toda requisição como navegação; vale só a verificação em HTTPS)');
} catch (error) {
  console.log('FALHA conexão — ' + (error && (error.cause && error.cause.code || error.message)));
  failed++;
}
console.log(failed ? '\n' + failed + ' verificação(ões) falharam.' : '\nTodas as verificações passaram.');
process.exit(failed ? 1 : 0);
