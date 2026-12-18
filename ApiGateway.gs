/**
 * ApiGateway.gs — porta de entrada servidor-a-servidor (doPost) usada pelo Cloudflare Worker (BFF) da versão PWA.
 *
 * O Apps Script continua sendo a ÚNICA fonte das regras de negócio. Este arquivo só: (1) autentica o envelope assinado,
 * (2) impede repetição (replay), (3) resolve a operação numa lista explícita (ApiOperations.gs, gerada) e (4) devolve o
 * mesmo JSON de executeApi_. Nunca executa função por nome livre: nome fora da lista = recusa, sem tocar em nada.
 *
 * Envelope (corpo JSON do POST):
 *   { v:1, env, kid, op, ts, nonce, rid, a:"<array de argumentos serializado em JSON>", sig }
 * Assinatura: HMAC-SHA256 (hex minúsculo) da string canônica
 *   "AC1\n" + env + "\n" + kid + "\n" + op + "\n" + ts + "\n" + nonce + "\n" + rid + "\n" + sha256hex(a)
 * com o segredo da chave `kid`. `a` carrega também os tokens de sessão que o Worker injeta (cobertos pela assinatura).
 *
 * Propriedades de script (Project Settings → Script properties; quem edita o projeto as enxerga):
 *   GAS_API_KEY_ID / GAS_API_SIGNING_SECRET                     chave atual
 *   GAS_API_KEY_ID_PREVIOUS / GAS_API_SIGNING_SECRET_PREVIOUS   chave anterior (janela de rotação; apague depois)
 *   APP_ENVIRONMENT                                             ausente ou "producao" = produção
 * Sem chave configurada o gateway recusa tudo (fecha por padrão).
 */
const ApiGateway = (() => {
  const PROTOCOL = 'AC1';
  const VERSION = 1;
  const WINDOW_MS = 60 * 1000;            // tolerância de relógio entre Worker e Apps Script
  const NONCE_TTL_S = 150;                // maior que 2 × janela
  const MAX_BODY = 200000;                // caracteres do corpo bruto
  const MAX_ARGS = 150000;                // caracteres do campo "a"
  const NONCE_SHARDS = 16;
  const NONCE_SHARD_MAX = 8000;           // propriedades têm teto de ~9 KB por valor
  const PRODUCTION_NAMES = ['', 'producao', 'produção', 'production', 'prod'];
  const SECRET_MIN = 32;

  function props_() { return PropertiesService.getScriptProperties(); }

  function environment() {
    const raw = String(props_().getProperty('APP_ENVIRONMENT') || '').trim().toLowerCase();
    return PRODUCTION_NAMES.indexOf(raw) !== -1 ? 'producao' : raw;
  }

  /** Chaves aceitas (atual + anterior). Segredo curto demais é ignorado: nunca aceita chave fraca. */
  function keys_() {
    const p = props_(), list = [];
    [['GAS_API_KEY_ID', 'GAS_API_SIGNING_SECRET'], ['GAS_API_KEY_ID_PREVIOUS', 'GAS_API_SIGNING_SECRET_PREVIOUS']].forEach(pair => {
      const id = String(p.getProperty(pair[0]) || '').trim(), secret = String(p.getProperty(pair[1]) || '');
      if (/^[A-Za-z0-9_-]{1,32}$/.test(id) && secret.length >= SECRET_MIN) list.push({ id: id, secret: secret });
    });
    return list;
  }

  function sha256Hex_(text) {
    return Utils.bytesToHex(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(text), Utilities.Charset.UTF_8));
  }

  function canonical(env, kid, op, ts, nonce, rid, argsText) {
    return [PROTOCOL, env, kid, op, String(ts), nonce, rid, sha256Hex_(argsText)].join('\n');
  }

  function sign(secret, text) {
    return Utils.bytesToHex(Utilities.computeHmacSha256Signature(String(text), String(secret), Utilities.Charset.UTF_8)).toLowerCase();
  }

  function fail_(code, message, rid) {
    return { ok: false, error: { code: code, message: message, correlation_id: rid || '' } };
  }

  /** Corrige o tipo de qualquer lixo no envelope antes de usar. */
  function parseEnvelope_(raw) {
    if (typeof raw !== 'string' || !raw || raw.length > MAX_BODY) return null;
    let body;
    try { body = JSON.parse(raw); } catch (_) { return null; }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
    const must = ['env', 'kid', 'op', 'nonce', 'rid', 'a', 'sig'];
    for (let i = 0; i < must.length; i++) if (typeof body[must[i]] !== 'string') return null;
    if (body.v !== VERSION || typeof body.ts !== 'number' || !isFinite(body.ts) || Math.floor(body.ts) !== body.ts) return null;
    if (!/^[A-Za-z0-9_-]{1,32}$/.test(body.kid) || !/^[a-z]{3,20}$/.test(body.env)) return null;
    if (!/^[A-Za-z0-9_-]{16,64}$/.test(body.nonce) || !/^[A-Za-z0-9_-]{8,64}$/.test(body.rid)) return null;
    if (!/^api[A-Za-z0-9]{1,60}$/.test(body.op) || body.a.length > MAX_ARGS || !/^[0-9a-f]{64}$/.test(body.sig)) return null;
    return body;
  }

  function hasForbiddenKey_(value, depth) {
    if (depth > 8) return true;
    if (Array.isArray(value)) return value.some(item => hasForbiddenKey_(item, depth + 1));
    if (value && typeof value === 'object') {
      return Object.keys(value).some(key => key === '__proto__' || key === 'constructor' || key === 'prototype' || hasForbiddenKey_(value[key], depth + 1));
    }
    return false;
  }

  /**
   * Reserva o nonce. Leituras: só cache (melhor esforço; repetir uma leitura não muda estado).
   * Escritas/autenticação: cache + registro persistente em propriedades fragmentadas sob trava curta, para que um
   * pedido de escrita capturado não possa ser reproduzido nem se o cache for descartado dentro da janela.
   */
  function claimNonce_(kid, nonce, now, persistent) {
    const cache = CacheService.getScriptCache(), key = 'gwn:' + kid + ':' + nonce;
    if (cache.get(key)) return false;
    if (!persistent) { cache.put(key, '1', NONCE_TTL_S); return true; }
    const lock = LockService.getScriptLock();
    if (!lock.tryLock(5000)) return null;
    try {
      const p = props_(), shard = 'GW_NONCE_' + (nonce.charCodeAt(0) + nonce.charCodeAt(nonce.length - 1)) % NONCE_SHARDS;
      let entries = [];
      try { entries = JSON.parse(p.getProperty(shard) || '[]'); } catch (_) { entries = []; }
      if (!Array.isArray(entries)) entries = [];
      const limit = now - NONCE_TTL_S * 1000;
      entries = entries.filter(item => Array.isArray(item) && item[1] > limit);
      const id = kid + ':' + nonce;
      if (entries.some(item => item[0] === id)) return false;
      entries.push([id, now]);
      while (JSON.stringify(entries).length > NONCE_SHARD_MAX) entries.shift();
      p.setProperty(shard, JSON.stringify(entries));
      cache.put(key, '1', NONCE_TTL_S);
      return true;
    } finally { try { lock.releaseLock(); } catch (_) {} }
  }

  /** Núcleo testável: recebe o corpo bruto e devolve o objeto de resposta (nunca lança). */
  function handle(raw, nowMs) {
    const now = typeof nowMs === 'number' ? nowMs : Date.now();
    let rid = '';
    try {
      const envelope = parseEnvelope_(raw);
      if (!envelope) return fail_('BAD_REQUEST', 'Requisição inválida.');
      rid = envelope.rid;
      const keys = keys_();
      if (!keys.length) return fail_('GATEWAY_NOT_CONFIGURED', 'Gateway não configurado.', rid);
      const key = keys.filter(item => item.id === envelope.kid)[0];
      // Chave desconhecida e assinatura errada recebem a MESMA resposta (não revela quais ids existem).
      const expected = key ? sign(key.secret, canonical(envelope.env, envelope.kid, envelope.op, envelope.ts, envelope.nonce, rid, envelope.a)) : sign('x'.repeat(SECRET_MIN), 'x');
      const signatureOk = Utils.constantTimeEquals(expected, envelope.sig) && !!key;
      if (!signatureOk) return fail_('INVALID_SIGNATURE', 'Assinatura inválida.', rid);
      if (envelope.env !== environment()) return fail_('WRONG_ENVIRONMENT', 'Ambiente incorreto.', rid);
      if (Math.abs(now - envelope.ts) > WINDOW_MS) return fail_('EXPIRED_REQUEST', 'Requisição expirada.', rid);
      if (!Object.prototype.hasOwnProperty.call(ApiOperations, envelope.op)) return fail_('UNKNOWN_OPERATION', 'Operação desconhecida.', rid);
      const spec = ApiOperations[envelope.op];
      let args;
      try { args = JSON.parse(envelope.a); } catch (_) { return fail_('BAD_REQUEST', 'Argumentos inválidos.', rid); }
      if (!Array.isArray(args) || args.length > spec.params || hasForbiddenKey_(args, 0)) return fail_('BAD_REQUEST', 'Argumentos inválidos.', rid);
      const claimed = claimNonce_(envelope.kid, envelope.nonce, now, !spec.read);
      if (claimed === null) return fail_('BUSY', 'Sistema ocupado. Tente novamente.', rid);
      if (!claimed) return fail_('REPLAYED_REQUEST', 'Requisição repetida.', rid);
      const result = spec.run.apply(null, args);
      if (result && typeof result === 'object') result.request_id = rid;
      return result;
    } catch (err) {
      console.error(JSON.stringify({ event: 'gateway_error', request_id: rid, error_type: err && err.name || 'Error' }));
      return fail_('INTERNAL_ERROR', 'Ocorreu um erro inesperado. Tente novamente em instantes.', rid);
    }
  }

  function respond(raw) {
    return ContentService.createTextOutput(JSON.stringify(handle(raw))).setMimeType(ContentService.MimeType.JSON);
  }

  /** Há chave de assinatura válida configurada: o Apps Script está servindo a PWA (Worker) como gateway. */
  function configured() { return keys_().length > 0; }

  return { handle: handle, respond: respond, configured: configured, canonical: canonical, sign: sign, environment: environment, PROTOCOL: PROTOCOL, VERSION: VERSION, WINDOW_MS: WINDOW_MS };
})();

/** Ponto de entrada HTTP POST do Web App. Só o gateway assinado responde aqui: não existe outro uso de POST. */
function doPost(e) {
  const raw = e && e.postData && typeof e.postData.contents === 'string' ? e.postData.contents : '';
  return ApiGateway.respond(raw);
}
