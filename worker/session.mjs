// Sessão por cookie (padrão BFF): o navegador nunca vê o token de sessão do Apps Script; o Worker o guarda em cookie HttpOnly e
// o injeta nos argumentos da operação. O token CSRF fica num cookie legível por JS e é validado em toda escrita.
import { hmacHex, randomToken, timingSafeEqual } from './security.mjs';

const SESSION_MAX_AGE = 14 * 24 * 60 * 60;   // igual ao TOKEN_TTL_MS de Auth.gs (14 dias)
const ADMIN_MAX_AGE_DEFAULT = 12 * 60 * 60;

/** Em HTTPS os cookies levam o prefixo __Host- (Secure, Path=/, sem Domain). Em http://localhost (dev) o prefixo é impossível. */
export function cookieNames(secure) {
  const p = secure ? '__Host-' : '';
  return { sid: p + 'sid', asid: p + 'asid', csrf: p + 'csrf' };
}

export function parseCookies(header) {
  const out = Object.create(null);
  String(header || '').split(';').forEach(part => {
    const i = part.indexOf('=');
    if (i < 1) return;
    const name = part.slice(0, i).trim(), value = part.slice(i + 1).trim();
    if (name && !(name in out)) out[name] = value;
  });
  return out;
}

function cookie(name, value, { secure, httpOnly, sameSite, maxAge }) {
  return [name + '=' + value, 'Path=/', 'Max-Age=' + maxAge, 'SameSite=' + sameSite, httpOnly ? 'HttpOnly' : '', secure ? 'Secure' : '']
    .filter(Boolean).join('; ');
}

const SAFE_TOKEN = /^[A-Za-z0-9._~+\-=]{8,4096}$/;

/** Lê os tokens de sessão do cookie. Valor com caracteres estranhos é tratado como ausente. */
export function readSession(request, secure) {
  const names = cookieNames(secure), jar = parseCookies(request.headers.get('Cookie'));
  const ok = v => (typeof v === 'string' && SAFE_TOKEN.test(v) ? v : '');
  return { sid: ok(jar[names.sid]), asid: ok(jar[names.asid]), csrf: typeof jar[names.csrf] === 'string' ? jar[names.csrf] : '' };
}

export function sessionCookie(token, secure, maxAge) {
  return cookie(cookieNames(secure).sid, token, { secure, httpOnly: true, sameSite: 'Lax', maxAge: maxAge || SESSION_MAX_AGE });
}
export function adminCookie(token, secure, hours) {
  const maxAge = Math.min(Math.max(Math.floor(Number(hours) * 3600) || ADMIN_MAX_AGE_DEFAULT, 60), 24 * 3600);
  return cookie(cookieNames(secure).asid, token, { secure, httpOnly: true, sameSite: 'Strict', maxAge });
}
export function csrfCookie(token, secure) {
  return cookie(cookieNames(secure).csrf, token, { secure, httpOnly: false, sameSite: 'Strict', maxAge: SESSION_MAX_AGE });
}
export function clearCookie(name, secure, httpOnly) {
  return cookie(name, '', { secure, httpOnly, sameSite: 'Lax', maxAge: 0 });
}

/** Token CSRF = aleatório + HMAC(chave derivada, aleatório + sessão). Trocar de sessão invalida o token anterior. */
async function csrfMac(secret, random, session) {
  return hmacHex('csrf-v1|' + secret, random + '|' + session.sid + '|' + session.asid);
}
export async function issueCsrf(secret, session) {
  const random = randomToken(18);
  return random + '.' + (await csrfMac(secret, random, session));
}
/** Valida: cabeçalho presente, igual ao cookie (duplo envio) e assinado para a sessão atual. */
export async function csrfValid(secret, session, headerValue) {
  const header = String(headerValue || '');
  if (!header || !session.csrf || !timingSafeEqual(header, session.csrf)) return false;
  const dot = header.indexOf('.');
  if (dot < 8) return false;
  return timingSafeEqual(header.slice(dot + 1), await csrfMac(secret, header.slice(0, dot), session));
}
