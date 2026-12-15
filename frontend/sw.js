/* Service Worker da Agenda de Cortes — LIMITADO por desenho: só cache de arquivos estáticos e página offline.
 * Nenhuma regra de negócio, nenhum dado privado, nenhuma fila de escrita. A API (/api/*) NUNCA passa por aqui.
 * O identificador do build e a lista de pré-cache são preenchidos por scripts/build.mjs. Procedimento de emergência (kill switch): docs/ROLLBACK.md. */
'use strict';
const BUILD = '__BUILD_ID__';
const PRECACHE = __PRECACHE__;
const PREFIX = 'agenda-static-';
const CACHE = PREFIX + BUILD;
const META = 'agenda-meta';
const KEEP_BUILDS = 2;   // build atual + a anterior (abas antigas ainda abertas continuam achando os seus arquivos)

self.addEventListener('install', event => {
  // Sem skipWaiting: a versão nova espera o usuário aceitar a atualização (ver pwa.js), para não trocar o app no meio de uma operação.
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(PRECACHE.map(url => new Request(url, { cache: 'reload' })))));
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const meta = await caches.open(META);
    const stored = await meta.match('/__builds');
    let builds = [];
    try { builds = stored ? await stored.json() : []; } catch (_) { builds = []; }
    builds = builds.filter(id => id !== BUILD).concat([BUILD]).slice(-KEEP_BUILDS);
    await meta.put('/__builds', new Response(JSON.stringify(builds), { headers: { 'Content-Type': 'application/json' } }));
    const keep = new Set(builds.map(id => PREFIX + id));
    // Apaga SOMENTE caches deste app (prefixo próprio) que saíram da janela de retenção.
    const names = await caches.keys();
    await Promise.all(names.filter(name => name.startsWith(PREFIX) && !keep.has(name)).map(name => caches.delete(name)));
  })());
});

self.addEventListener('message', event => {
  const data = event.data || {};
  if (data.type === 'SKIP_WAITING') self.skipWaiting();
  else if (data.type === 'GET_VERSION' && event.source) event.source.postMessage({ type: 'VERSION', build: BUILD });
});

function cacheable(response) {
  if (!response || response.status !== 200 || response.type !== 'basic') return false;
  const control = (response.headers.get('Cache-Control') || '').toLowerCase();
  return !/no-store|private/.test(control);   // respeita Cache-Control: nada privado é persistido
}

async function fromAnyBuild(request) {
  for (const name of await caches.keys()) {
    if (!name.startsWith(PREFIX)) continue;
    const hit = await (await caches.open(name)).match(request);
    if (hit) return hit;
  }
  return null;
}

async function cacheFirst(request) {
  const hit = await fromAnyBuild(request);
  if (hit) return hit;
  const response = await fetch(request);
  if (cacheable(response)) { const copy = response.clone(); (await caches.open(CACHE)).put(request, copy); }
  return response;
}

async function navigation(request) {
  try { return await fetch(request); }
  catch (_) {
    const offline = await fromAnyBuild('/offline');
    return offline || new Response('Sem conexão.', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  }
}

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;                       // escritas nunca passam pelo cache
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname === '/api' || url.pathname.startsWith('/api/')) return;   // API: Network Only (nem toca)
  if (request.mode === 'navigate') { event.respondWith(navigation(request)); return; }
  if (url.pathname.startsWith('/assets/') || url.pathname.startsWith('/icons/') || url.pathname === '/offline.css' || url.pathname === '/offline.js') {
    event.respondWith(cacheFirst(request));   // arquivos com hash no nome (imutáveis) e ícones
  }
  // todo o resto (sw.js, manifest, HTML, …): rede normal
});

// Web Push: ponto de integração FUTURO (não habilitado). Ver docs/ARQUITETURA.md → "Web Push".
