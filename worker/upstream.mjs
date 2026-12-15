// Cliente do gateway do Apps Script (servidor-a-servidor). Assina o envelope, segue SOMENTE o redirecionamento legítimo do
// Apps Script (script.googleusercontent.com), nunca reenvia uma escrita e nunca repassa credenciais do navegador.
import { canonicalString, hmacHex, randomToken } from './security.mjs';

export class UpstreamError extends Error {
  constructor(code, status, message, detail) {
    super(message);
    this.code = code; this.status = status; this.detail = detail || '';
  }
}

const MAX_RESPONSE_CHARS = 1500000;
const GATEWAY_REJECTIONS = new Set(['BAD_REQUEST', 'GATEWAY_NOT_CONFIGURED', 'INVALID_SIGNATURE', 'WRONG_ENVIRONMENT', 'EXPIRED_REQUEST', 'UNKNOWN_OPERATION', 'REPLAYED_REQUEST']);

/** A URL do gateway precisa ser o Web App do Apps Script (https, host script.google.com, caminho /macros/.../exec). */
export function validGatewayUrl(raw, env) {
  let url;
  try { url = new URL(String(raw || '')); } catch (_) { return null; }
  // Exclusivo do desenvolvimento local (APP_ENVIRONMENT=local, definido só em .dev.vars): backend simulado em http://localhost, sem TLS envolvido.
  // Em produção (APP_ENVIRONMENT=producao, wrangler.jsonc) esta exceção não existe: http e qualquer outro host são recusados.
  if (env && env.APP_ENVIRONMENT === 'local' && url.protocol === 'http:' && (url.hostname === '127.0.0.1' || url.hostname === 'localhost') && !url.username && !url.search && /^\/macros\/s\/[A-Za-z0-9_-]{20,}\/exec$/.test(url.pathname)) return url;
  if (url.protocol !== 'https:' || url.hostname !== 'script.google.com' || url.username || url.password || url.search || url.hash) return null;
  if (!/^\/(a\/macros\/[A-Za-z0-9.-]+\/)?macros\/s\/[A-Za-z0-9_-]{20,}\/exec$/.test(url.pathname)) return null;
  return url;
}

function allowedRedirect(location, base, env) {
  let url;
  try { url = new URL(location, base); } catch (_) { return null; }
  if (env && env.APP_ENVIRONMENT === 'local' && url.protocol === 'http:' && url.origin === base.origin) return url;   // eco do backend simulado local
  if (url.protocol !== 'https:' || url.username || url.password) return null;
  if (url.hostname !== 'script.googleusercontent.com' && url.hostname !== 'script.google.com') return null;
  return url;
}

async function buildEnvelope(env, op, args, rid, now) {
  const ts = now(), nonce = randomToken(18);
  const argsText = JSON.stringify(args);
  const sig = await hmacHex(env.GAS_API_SIGNING_SECRET, await canonicalString({ env: env.APP_ENVIRONMENT, kid: env.GAS_API_KEY_ID, op, ts, nonce, rid, argsText }));
  return JSON.stringify({ v: 1, env: env.APP_ENVIRONMENT, kid: env.GAS_API_KEY_ID, op, ts, nonce, rid, a: argsText, sig });
}

async function readLimited(response) {
  const text = await response.text();
  if (text.length > MAX_RESPONSE_CHARS) throw new UpstreamError('UPSTREAM_INVALID_RESPONSE', 502, 'Resposta do servidor grande demais.');
  return text;
}

/** Um envio: POST assinado + (no máximo) dois redirecionamentos GET validados. */
async function once(env, op, args, rid, options) {
  const target = validGatewayUrl(env.GAS_API_URL, env);
  if (!target) throw new UpstreamError('CONFIG_ERROR', 500, 'Servidor mal configurado.', 'GAS_API_URL inválida');
  if (!env.GAS_API_SIGNING_SECRET || !env.GAS_API_KEY_ID || !env.APP_ENVIRONMENT) throw new UpstreamError('CONFIG_ERROR', 500, 'Servidor mal configurado.', 'segredo/ids ausentes');
  const body = await buildEnvelope(env, op, args, rid, options.now);
  const signal = AbortSignal.timeout(options.timeoutMs);
  const doFetch = options.fetch;
  let response;
  try {
    response = await doFetch(target.toString(), { method: 'POST', body, redirect: 'manual', signal, headers: { 'Content-Type': 'text/plain;charset=utf-8' } });
    for (let hop = 0; hop < 2 && response.status >= 300 && response.status < 400; hop++) {
      const next = allowedRedirect(response.headers.get('Location'), target, env);
      if (!next) throw new UpstreamError('UPSTREAM_INVALID_RESPONSE', 502, 'Resposta inesperada do servidor.', 'redirecionamento não permitido');
      // O POST já foi processado no Apps Script; o redirecionamento só busca a saída (GET, sem corpo, sem credenciais).
      response = await doFetch(next.toString(), { method: 'GET', redirect: 'manual', signal });
    }
  } catch (err) {
    if (err instanceof UpstreamError) throw err;
    const timeout = err && (err.name === 'TimeoutError' || err.name === 'AbortError');
    throw new UpstreamError(timeout ? 'UPSTREAM_TIMEOUT' : 'UPSTREAM_UNAVAILABLE', timeout ? 504 : 502, timeout ? 'O servidor demorou para responder.' : 'Servidor indisponível no momento.', err && err.name || 'erro');
  }
  if (response.status >= 500) throw new UpstreamError('UPSTREAM_UNAVAILABLE', 502, 'Servidor indisponível no momento.', 'HTTP ' + response.status);
  if (response.status !== 200) throw new UpstreamError('UPSTREAM_INVALID_RESPONSE', 502, 'Resposta inesperada do servidor.', 'HTTP ' + response.status);
  let parsed;
  try { parsed = JSON.parse(await readLimited(response)); } catch (err) {
    if (err instanceof UpstreamError) throw err;
    throw new UpstreamError('UPSTREAM_INVALID_RESPONSE', 502, 'Resposta inesperada do servidor.', 'não é JSON');   // p.ex. página de erro/cota do Google
  }
  if (!parsed || typeof parsed !== 'object' || typeof parsed.ok !== 'boolean') throw new UpstreamError('UPSTREAM_INVALID_RESPONSE', 502, 'Resposta inesperada do servidor.', 'formato');
  if (parsed.request_id && parsed.request_id !== rid) throw new UpstreamError('UPSTREAM_INVALID_RESPONSE', 502, 'Resposta inesperada do servidor.', 'request_id divergente');
  if (!parsed.ok && parsed.error && GATEWAY_REJECTIONS.has(parsed.error.code)) {
    throw new UpstreamError('UPSTREAM_REJECTED', 502, 'O servidor recusou a requisição.', parsed.error.code);
  }
  return parsed;
}

/**
 * Executa a operação. Leituras seguras (retry=true) têm UMA nova tentativa, com envelope novo (nonce novo), apenas se a primeira
 * falhou por indisponibilidade/tempo/resposta inválida. Escritas NUNCA são reenviadas: o resultado seria incerto.
 */
export async function callGateway(env, op, args, rid, options) {
  const settings = { fetch: options.fetch || fetch, now: options.now || Date.now, timeoutMs: options.timeoutMs || 25000 };
  try {
    return await once(env, op, args, rid, settings);
  } catch (err) {
    const retryable = options.retry === true && err instanceof UpstreamError && ['UPSTREAM_UNAVAILABLE', 'UPSTREAM_TIMEOUT', 'UPSTREAM_INVALID_RESPONSE'].indexOf(err.code) !== -1;
    if (!retryable) throw err;
    await new Promise(resolve => setTimeout(resolve, options.retryDelayMs == null ? 250 : options.retryDelayMs));
    return once(env, op, args, rid, settings);
  }
}
