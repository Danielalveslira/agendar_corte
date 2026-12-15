// Cloudflare Worker "agenda-de-cortes": gateway da API (BFF) + entrega dos arquivos estáticos (binding ASSETS).
// Só /api e /api/* chegam aqui primeiro (wrangler.jsonc → assets.run_worker_first). Navegações a páginas vão direto aos Static Assets
// (gratuitos e ilimitados). O que chega aqui fora da API é uma requisição que NÃO é navegação e não casou com nenhum arquivo:
// deve ser um 404 de verdade (nunca o index.html do SPA no lugar de um .js/.css/.png ausente).
import { createRouter } from './router.mjs';
import { apiHeaders } from './security.mjs';


function isNavigation(request) {
  const mode = request.headers.get('Sec-Fetch-Mode');
  if (mode) return mode === 'navigate';
  return /\btext\/html\b/.test(request.headers.get('Accept') || '');   // navegadores sem Fetch Metadata
}

/** Fábrica (permite injetar fetch/relógio nos testes). O Worker publicado usa o padrão exportado abaixo. */
export function createWorker(deps) {
  const router = createRouter(deps);
  return {
    router,
    async fetch(request, env) {
      const url = new URL(request.url);
      if (url.pathname === '/api' || url.pathname.startsWith('/api/')) return router.handle(request, env);
      if ((request.method === 'GET' || request.method === 'HEAD') && isNavigation(request) && env.ASSETS && typeof env.ASSETS.fetch === 'function') {
        return env.ASSETS.fetch(request);
      }
      const headers = apiHeaders({ 'Content-Type': 'text/plain; charset=utf-8' });
      return new Response(request.method === 'HEAD' ? null : 'Não encontrado.', { status: 404, headers });
    }
  };
}

export default createWorker();
