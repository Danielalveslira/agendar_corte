// Primitivas de segurança do Worker: criptografia (WebCrypto), comparação em tempo constante, cabeçalhos e verificação de origem.
// Nenhum segredo é registrado em log nem devolvido ao navegador.

const encoder = new TextEncoder();

export function toHex(buffer) {
  const bytes = new Uint8Array(buffer);
  let out = '';
  for (let i = 0; i < bytes.length; i++) out += bytes[i].toString(16).padStart(2, '0');
  return out;
}

export async function sha256Hex(text) {
  return toHex(await crypto.subtle.digest('SHA-256', encoder.encode(String(text))));
}

export async function hmacHex(secret, text) {
  const key = await crypto.subtle.importKey('raw', encoder.encode(String(secret)), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return toHex(await crypto.subtle.sign('HMAC', key, encoder.encode(String(text))));
}

/** Aleatório criptográfico em base64url (sem preenchimento). 18 bytes = 24 caracteres. */
export function randomToken(bytes = 18) {
  const data = crypto.getRandomValues(new Uint8Array(bytes));
  let binary = '';
  for (let i = 0; i < data.length; i++) binary += String.fromCharCode(data[i]);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Comparação sem saída antecipada pelo conteúdo (o tamanho diferente já revela apenas o tamanho). */
export function timingSafeEqual(a, b) {
  const x = String(a == null ? '' : a), y = String(b == null ? '' : b);
  if (x.length !== y.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return diff === 0;
}

/**
 * String canônica assinada. DEVE ser idêntica à de ApiGateway.gs (testada com o gateway real):
 *   AC1 \n env \n kid \n op \n ts \n nonce \n rid \n sha256hex(argsText)
 */
export async function canonicalString({ env, kid, op, ts, nonce, rid, argsText }) {
  return ['AC1', env, kid, op, String(ts), nonce, rid, await sha256Hex(argsText)].join('\n');
}

/** Cabeçalhos de toda resposta da API: nada é guardado em cache, nada é interpretado como página. */
export function apiHeaders(extra) {
  const headers = new Headers({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
    'Strict-Transport-Security': 'max-age=31536000'
  });
  if (extra) for (const [key, value] of Object.entries(extra)) headers.set(key, value);
  return headers;
}

/**
 * Defesa contra CSRF em requisições que alteram estado (camada 1: origem). A camada 2 (token) está em session.mjs.
 *  - Origin, quando enviado, precisa ser exatamente a origem do próprio Worker (ou uma origem permitida);
 *  - Sec-Fetch-Site, quando enviado, precisa ser same-origin;
 *  - sem Origin e sem Sec-Fetch-Site (cliente que não é navegador) a requisição segue, mas ainda exige o token CSRF.
 */
export function originAllowed(request, url, allowedOrigins) {
  const origin = request.headers.get('Origin');
  const site = request.headers.get('Sec-Fetch-Site');
  if (site && site !== 'same-origin') return false;
  if (origin) {
    if (origin === url.origin) return true;
    return Array.isArray(allowedOrigins) && allowedOrigins.indexOf(origin) !== -1;
  }
  return true;
}

export function isJsonContentType(request) {
  return /^application\/json\s*(;|$)/i.test(request.headers.get('Content-Type') || '');
}
