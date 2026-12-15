// Limitador de taxa de MELHOR ESFORÇO, em memória do isolate. Reduz abuso e protege a cota do Apps Script, mas NÃO é um contador
// global: cada isolate do Cloudflare tem o seu, e eles são reiniciados. A autoridade dos limites comerciais e de segurança
// (tentativas de login, cotas de e-mail/IA, limites por plano) continua sendo o backend. Ver docs/SEGURANCA.md.

export const LIMITS = Object.freeze({
  auth: { max: 10, windowMs: 60000 },    // login, cadastro, verificação, recuperação de senha
  ai: { max: 15, windowMs: 60000 },
  write: { max: 40, windowMs: 60000 },
  read: { max: 180, windowMs: 60000 },
  admin: { max: 60, windowMs: 60000 }
});

const MAX_KEYS = 5000;

export function createLimiter(now = Date.now) {
  const hits = new Map();
  function prune(t) {
    if (hits.size < MAX_KEYS) return;
    for (const [key, entry] of hits) if (entry.reset <= t) hits.delete(key);
    while (hits.size >= MAX_KEYS) hits.delete(hits.keys().next().value);
  }
  /** Retorna { allowed, retryAfter } e conta a tentativa. */
  function take(bucket, identity) {
    const rule = LIMITS[bucket] || LIMITS.write, t = now(), key = bucket + '|' + identity;
    let entry = hits.get(key);
    if (!entry || entry.reset <= t) { prune(t); entry = { count: 0, reset: t + rule.windowMs }; hits.set(key, entry); }
    entry.count++;
    return entry.count > rule.max ? { allowed: false, retryAfter: Math.max(1, Math.ceil((entry.reset - t) / 1000)) } : { allowed: true, retryAfter: 0 };
  }
  return { take, size: () => hits.size };
}
