// Rotas da API (BFF). Contrato público:
//   GET  /api/v1/health                 → estado do Worker (sem tocar no backend)
//   GET  /api/v1/session                → { hasSession, hasAdminSession, csrfToken } (renova o cookie CSRF)
//   GET  /api/v1/bootstrap?...          → abertura da página (apiGetBootstrap) + estado da sessão
//   POST /api/v1/rpc/:operation         → corpo { "args": [...] }, cabeçalho X-CSRF-Token; mesma lista de operações do backend
// Toda resposta: { ok:true, data, requestId } ou { ok:false, error:{ code, message }, requestId }.
import { OPERATIONS } from './operations.generated.mjs';
import { apiHeaders, isJsonContentType, originAllowed, randomToken, sha256Hex } from './security.mjs';
import {
  adminCookie, clearCookie, cookieNames, csrfCookie, csrfValid, issueCsrf, readSession, sessionCookie
} from './session.mjs';
import { UpstreamError, callGateway } from './upstream.mjs';
import { createLimiter } from './ratelimit.mjs';
import { callD1 } from './d1/operations.mjs';

const MAX_BODY_BYTES = 100000;
const MAX_ARGS = 12;
// Limites por operação (padrão 100 KB). apiUpdateProfile leva a foto JPEG ≤ 100 KB em base64 (≈ 140 KB), como valida ProfileService.gs.
const BODY_LIMITS = Object.freeze({ apiUpdateProfile: 200000 });
export const COOKIE_MARKER = '@cookie.';

/** Marcador PÚBLICO da sessão (8 hex do SHA-256 do token): sem valor de acesso; serve para o app detectar troca de conta entre abas. */
async function marker(token) { return token ? COOKIE_MARKER + (await sha256Hex(token)).slice(0, 8) : ''; }
async function sessionInfo_(sid, asid) { return { hasSession: !!sid, hasAdminSession: !!asid, marker: await marker(sid), adminMarker: await marker(asid) }; }

const STATUS_BY_CODE = Object.freeze({
  UNAUTHORIZED: 401, ADMIN_SESSION_EXPIRED: 401, INVALID_CREDENTIALS: 401, FORBIDDEN: 403, NOT_FOUND: 404,
  RATE_LIMIT: 429, LIMIT: 429, BUSY: 503, AI_UNAVAILABLE: 503, AI_CIRCUIT_OPEN: 503, INTERNAL_ERROR: 500,
  CONFLICT: 409, STALE_ACTION: 409, REQUEST_USED: 409, PRICE_CHANGED: 409, PROFILE_CONFLICT: 409, SUPERSEDED: 409,
  INVALID_STATE: 409, EXPIRED: 410, CONVERSATION_EXPIRED: 410, NOT_IMPLEMENTED: 501
});
export function statusForCode(code) { return STATUS_BY_CODE[code] || 400; }

const BOOTSTRAP_KEYS = ['page', 'p', 'code', 'date', 'view', 'appointment'];

function log(env, fields) {
  // Registro mínimo e estruturado. Nunca: argumentos, cookies, tokens, e-mails, comentários, conversas de IA.
  console.log(JSON.stringify(Object.assign({ event: 'api', env: env.APP_ENVIRONMENT || '' }, fields)));
}

/** Server-Timing (visível no DevTools e em PerformanceResourceTiming.serverTiming): tempo da chamada ao Apps Script, para separar rede/Worker de backend. Sem dados pessoais. */
function serverTiming(started) { return { 'Server-Timing': 'upstream;desc="Apps Script";dur=' + Math.max(0, Date.now() - started) }; }

function reply(status, body, rid, cookies, extraHeaders) {
  const headers = apiHeaders(Object.assign({ 'X-Request-Id': rid }, extraHeaders || {}));
  (cookies || []).forEach(value => headers.append('Set-Cookie', value));
  return new Response(JSON.stringify(Object.assign(body, { requestId: rid })), { status, headers });
}
function failure(status, code, message, rid, cookies, extraHeaders) {
  return reply(status, { ok: false, error: { code, message } }, rid, cookies, extraHeaders);
}

/** Cria o tratador de requisições. `deps` permite testes com fetch/relógio/limitador simulados. */
export function createRouter(deps = {}) {
  const limiter = deps.limiter || createLimiter(deps.now || Date.now);

  async function csrfState(env, session, secure) {
    if (await csrfValid(env.GAS_API_SIGNING_SECRET, session, session.csrf)) return { token: session.csrf, cookies: [] };
    const token = await issueCsrf(env.GAS_API_SIGNING_SECRET, session);
    return { token, cookies: [csrfCookie(token, secure)] };
  }

  function upstreamOptions(env, retry) {
    return { fetch: deps.fetch, now: deps.now, timeoutMs: Number(env.UPSTREAM_TIMEOUT_MS) || 25000, retry, retryDelayMs: deps.retryDelayMs };
  }

  function upstreamFailure(err, rid, cookies) {
    if (err instanceof UpstreamError) {
      const retryAfter = err.code === 'UPSTREAM_TIMEOUT' || err.code === 'UPSTREAM_UNAVAILABLE' ? { 'Retry-After': '5' } : undefined;
      return { response: failure(err.status, err.code, err.message, rid, cookies, retryAfter), code: err.code, detail: err.detail };
    }
    return { response: failure(500, 'INTERNAL_ERROR', 'Ocorreu um erro inesperado. Tente novamente em instantes.', rid, cookies), code: 'INTERNAL_ERROR', detail: '' };
  }

  async function health(env, rid) {
    return reply(200, { ok: true, data: { status: 'ok', environment: env.APP_ENVIRONMENT || '', version: env.APP_VERSION || '' } }, rid);
  }

  async function sessionInfo(env, request, secure, rid) {
    const session = readSession(request, secure), csrf = await csrfState(env, session, secure);
    return reply(200, { ok: true, data: { csrfToken: csrf.token, session: await sessionInfo_(session.sid, session.asid) } }, rid, csrf.cookies);
  }

  async function bootstrap(env, request, url, secure, rid, ip) {
    if (env.DATA_BACKEND === 'd1') return failure(503, 'NOT_IMPLEMENTED', 'Abertura indisponível neste backend.', rid);
    const taken = limiter.take('read', 'boot|' + ip);
    if (!taken.allowed) return failure(429, 'RATE_LIMIT', 'Muitas requisições. Aguarde um instante.', rid, [], { 'Retry-After': String(taken.retryAfter) });
    const query = {};
    BOOTSTRAP_KEYS.forEach(key => { const v = url.searchParams.get(key); if (v) query[key] = v.slice(0, 200); });
    const session = readSession(request, secure), csrf = await csrfState(env, session, secure);
    try {
      const started = Date.now();
      const result = await callGateway(env, 'apiGetBootstrap', [query], rid, upstreamOptions(env, true));
      const timing = serverTiming(started);
      if (!result.ok) {
        const code = result.error && result.error.code || 'INTERNAL_ERROR';
        return failure(statusForCode(code), code, result.error && result.error.message || 'Falha ao abrir o aplicativo.', rid, csrf.cookies, timing);
      }
      const data = Object.assign({}, result.data, { session: await sessionInfo_(session.sid, session.asid), csrfToken: csrf.token });
      return reply(200, { ok: true, data }, rid, csrf.cookies, timing);
    } catch (err) {
      const f = upstreamFailure(err, rid, csrf.cookies);
      log(env, { rid, op: 'apiGetBootstrap', status: f.response.status, code: f.code, detail: f.detail });
      return f.response;
    }
  }

  /** Substitui qualquer valor enviado pelo navegador nas posições de sessão pelos cookies (o cliente nunca escolhe o token). */
  function buildArgs(spec, input, session) {
    const out = input.slice();
    const put = (index, value) => { if (index < 0) return; while (out.length <= index) out.push(null); out[index] = value; };
    put(spec.s, session.sid);
    put(spec.a, session.asid);
    return out;
  }

  async function rpc(env, request, url, secure, rid, ip, op) {
    if (request.method !== 'POST') return failure(405, 'METHOD_NOT_ALLOWED', 'Método não permitido.', rid, [], { Allow: 'POST' });
    const allowed = String(env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
    if (!originAllowed(request, url, allowed)) return failure(403, 'CSRF_INVALID', 'Origem não permitida.', rid);
    if (!isJsonContentType(request)) return failure(415, 'UNSUPPORTED_MEDIA_TYPE', 'Use application/json.', rid);
    const session = readSession(request, secure);
    if (!(await csrfValid(env.GAS_API_SIGNING_SECRET, session, request.headers.get('X-CSRF-Token')))) {
      const fresh = await csrfState(env, session, secure);
      return failure(403, 'CSRF_INVALID', 'Sessão de segurança expirada. Tente novamente.', rid, fresh.cookies, { 'X-CSRF-Token': fresh.token });
    }
    if (!Object.prototype.hasOwnProperty.call(OPERATIONS, op)) return failure(404, 'UNKNOWN_OPERATION', 'Operação desconhecida.', rid);
    const spec = OPERATIONS[op];
    const limit = BODY_LIMITS[op] || MAX_BODY_BYTES;
    const declared = Number(request.headers.get('Content-Length'));
    if (declared > limit) return failure(413, 'PAYLOAD_TOO_LARGE', 'Requisição grande demais.', rid);
    const raw = await request.text();
    if (raw.length > limit) return failure(413, 'PAYLOAD_TOO_LARGE', 'Requisição grande demais.', rid);
    let body;
    try { body = JSON.parse(raw); } catch (_) { return failure(400, 'BAD_REQUEST', 'JSON inválido.', rid); }
    if (!body || typeof body !== 'object' || !Array.isArray(body.args) || body.args.length > Math.min(spec.p, MAX_ARGS)) {
      return failure(400, 'BAD_REQUEST', 'Argumentos inválidos.', rid);
    }
    const bucket = spec.area === 'admin' ? 'admin' : spec.bucket;
    const identity = bucket === 'auth' || !session.sid ? ip : ip + '|' + session.sid.slice(0, 16);
    const taken = limiter.take(bucket, identity);
    if (!taken.allowed) return failure(429, 'RATE_LIMIT', 'Muitas requisições. Aguarde um instante.', rid, [], { 'Retry-After': String(taken.retryAfter) });

    const started = Date.now();
    let result;
    try {
      result = env.DATA_BACKEND === 'd1'
        ? await callD1(env, op)
        : await callGateway(env, op, buildArgs(spec, body.args, session), rid, upstreamOptions(env, spec.retry === true));
    } catch (err) {
      const f = upstreamFailure(err, rid, []);
      log(env, { rid, op, status: f.response.status, code: f.code, detail: f.detail, ms: Date.now() - started });
      return f.response;
    }

    // Estado da sessão depois da operação (emissão, revogação ou expiração).
    let nextSid = session.sid, nextAsid = session.asid, adminHours = 0;
    const cookies = [], names = cookieNames(secure);
    if (result.ok && result.data && typeof result.data === 'object') {
      if (spec.issues && spec.issues.indexOf('authToken') !== -1 && typeof result.data.authToken === 'string' && result.data.authToken) {
        nextSid = result.data.authToken; nextAsid = ''; result.data.authToken = await marker(nextSid);
      }
      if (spec.issues && spec.issues.indexOf('admin_token') !== -1 && typeof result.data.admin_token === 'string' && result.data.admin_token) {
        nextAsid = result.data.admin_token; adminHours = result.data.absolute_hours; result.data.admin_token = await marker(nextAsid);
      }
    }
    const code = !result.ok && result.error ? result.error.code : '';
    if (spec.revokes === 'session') { nextSid = ''; nextAsid = ''; }
    if (spec.revokes === 'admin') nextAsid = '';
    if (code === 'UNAUTHORIZED' && spec.s >= 0 && session.sid) { nextSid = ''; nextAsid = ''; }
    if (code === 'ADMIN_SESSION_EXPIRED') nextAsid = '';

    const sessionChanged = nextSid !== session.sid || nextAsid !== session.asid;
    if (nextSid !== session.sid) cookies.push(nextSid ? sessionCookie(nextSid, secure) : clearCookie(names.sid, secure, true));
    if (nextAsid !== session.asid) cookies.push(nextAsid ? adminCookie(nextAsid, secure, adminHours) : clearCookie(names.asid, secure, true));
    let csrfToken = '';
    if (sessionChanged) {   // nova sessão = novo token CSRF (impede fixação e reutilização entre contas)
      csrfToken = await issueCsrf(env.GAS_API_SIGNING_SECRET, { sid: nextSid, asid: nextAsid });
      cookies.push(csrfCookie(csrfToken, secure));
    }
    const extra = Object.assign(serverTiming(started), csrfToken ? { 'X-CSRF-Token': csrfToken } : {});
    const sessionState = sessionChanged ? await sessionInfo_(nextSid, nextAsid) : null;
    log(env, { rid, op, status: result.ok ? 200 : statusForCode(code), code, ms: Date.now() - started });
    if (result.ok) {
      const payload = { ok: true, data: result.data === undefined ? null : result.data };
      if (result.correlation_id) payload.correlation_id = result.correlation_id;
      if (csrfToken) payload.csrfToken = csrfToken;
      if (sessionState) payload.session = sessionState;
      return reply(200, payload, rid, cookies, extra);
    }
    const error = { code: code || 'INTERNAL_ERROR', message: result.error && result.error.message || 'Falha na operação.' };
    if (result.error && result.error.correlation_id) error.correlation_id = result.error.correlation_id;
    const payload = { ok: false, error };
    if (csrfToken) payload.csrfToken = csrfToken;
    if (sessionState) payload.session = sessionState;
    return reply(statusForCode(error.code), payload, rid, cookies, extra);
  }

  async function handle(request, env) {
    const url = new URL(request.url), rid = randomToken(12), secure = url.protocol === 'https:';
    const ip = request.headers.get('CF-Connecting-IP') || 'local';
    const path = url.pathname.replace(/\/+$/, '');
    try {
      if (path === '/api/v1/health') return request.method === 'GET' ? await health(env, rid) : failure(405, 'METHOD_NOT_ALLOWED', 'Método não permitido.', rid, [], { Allow: 'GET' });
      if (path === '/api/v1/session') return request.method === 'GET' ? await sessionInfo(env, request, secure, rid) : failure(405, 'METHOD_NOT_ALLOWED', 'Método não permitido.', rid, [], { Allow: 'GET' });
      if (path === '/api/v1/bootstrap') return request.method === 'GET' ? await bootstrap(env, request, url, secure, rid, ip) : failure(405, 'METHOD_NOT_ALLOWED', 'Método não permitido.', rid, [], { Allow: 'GET' });
      const match = /^\/api\/v1\/rpc\/([A-Za-z0-9]{1,64})$/.exec(path);
      if (match) return await rpc(env, request, url, secure, rid, ip, match[1]);
      return failure(404, 'NOT_FOUND', 'Recurso não encontrado.', rid);
    } catch (err) {
      log(env, { rid, status: 500, code: 'INTERNAL_ERROR', detail: err && err.name || 'Error' });
      return failure(500, 'INTERNAL_ERROR', 'Ocorreu um erro inesperado. Tente novamente em instantes.', rid);
    }
  }

  return { handle };
}
