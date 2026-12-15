/**
 * Simulador de capacidade do Modo TV (SIMULAÇÃO, não medição de produção): TVs consultando o backend REAL (TvBoard.dashboard, Security.limit,
 * Users.tvGrant, AppCache) com planilha/cache em memória e relógio simulado. O comportamento do cliente (jitter, backoff, ≥ 60 s após limite)
 * é uma réplica das fórmulas do TvClient.html — o cliente de verdade é testado no navegador (tests/browser/tv.browser.js).
 */
const { createHarness, readProjectFile } = require('./harness');

const FILES = ['Utils.gs', 'Cache.gs', 'Database.gs', 'Validation.gs', 'Security.gs', 'AdminAudit.gs', 'CommercialPolicy.gs', 'Reputation.gs', 'Payments.gs',
  'ProfileService.gs', 'ServiceAudience.gs', 'Rules.gs', 'Schedule.gs', 'Users.gs', 'Availability.gs', 'Appointments.gs'];
const POLL = 30000, MAXB = 300000, LIMITED_MIN = 60000;

function mulberry32(a) { return function () { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
const keyOf = n => (n.toString(16).padStart(2, '0')).repeat(64).slice(0, 128);

/** options.limitCount: substitui o limite por minuto (para comparar com o valor antigo). */
function createWorld(professionals, options = {}) {
  const h = createHarness({ files: FILES, cacheTtl: true });
  // Relógio TOTALMENTE simulado e ancorado numa data fixa (meio-dia UTC, longe da meia-noite local). Antes ele era "relógio real + deslocamento":
  // o alinhamento com a janela de 60 s do limitador e com o TTL do cache mudava a cada execução (e com a carga da máquina), de modo que o
  // custo de "perder o cache" oscilava (2 a 11 leituras) e o teste que o compara com um limite oscilava junto. Agora só o deslocamento varia.
  const RealDate = Date, clock = { offset: 0 }, BASE_MS = Date.UTC(2026, 11, 15, 12, 0, 0);
  h.context.Date = class extends RealDate {
    constructor(...a) { if (a.length) super(...a); else super(BASE_MS + clock.offset); }
    static now() { return BASE_MS + clock.offset; }
  };
  let src = readProjectFile('TvBoard.gs');
  if (options.limitCount) src = src.replace(/count: 30,/, 'count: ' + options.limitCount + ',');
  if (options.budget) src = src.replace(/budget: 160000/, 'budget: ' + options.budget);
  h.run(src);
  h.run('this.api = {DB, Utils, AppCache, Security, TvBoard, Users};');
  const api = h.context.api; api.DB.ensureInitialized(true);
  const now = api.Utils.nowIso(), users = [];
  for (let p = 0; p < professionals; p++) {
    const id = 'pro_' + p;
    users.push({ user_id: id, name: 'Profissional ' + p, email: id + '@x.com', role: 'professional', status: 'active', slug: 'pro-' + p, tv_key_hash: api.Security.digest(keyOf(p + 1)), created_at: now, updated_at: now });
  }
  api.DB.appendRows('USERS', users);
  api.DB.appendRows('BUSINESS_HOURS', users.flatMap(u => [0, 1, 2, 3, 4, 5, 6].map(w => ({ id: 'bh' + u.user_id + w, user_id: u.user_id, weekday: String(w), start_time: '00:00', end_time: '23:59', break_start: '', break_end: '', appointment_duration: '30', buffer_minutes: '0', enabled: 'true' }))));
  api.DB.appendRows('SERVICES', users.map(u => ({ id: 'svc_' + u.user_id, user_id: u.user_id, name: 'Corte', duration: '30', enabled: 'true', price: '45', sort_order: '1', archived: 'false' })));
  return { h, api, clock, keyOf };
}

/**
 * tvs: [{pro, startOffsetMs?, aggressive?}] ; opts: {minutes, seed, reconnectAtS, cacheLossAtS}
 * Devolve estatísticas por cenário.
 */
function run(world, tvs, opts = {}) {
  const { api, clock, h } = world, rnd = mulberry32(opts.seed || 1), end = (opts.minutes || 30) * 60000;
  const state = tvs.map((t, i) => ({ i, slug: 'pro-' + t.pro, key: keyOf(t.pro + 1), version: '', failures: 0, next: t.aggressive ? 0 : rnd() * POLL, aggressive: !!t.aggressive,
    ok: 0, limited: 0, other: 0, lastOk: 0, maxGap: 0, staleMs: 0, consecutiveLimited: 0, maxConsecutiveLimited: 0 }));
  const readsBefore = api.DB.readCount(), locksBefore = h.lockStats.tryLock;
  let t = 0, executed = 0, cacheLost = false, reconnected = false;
  const base = Date.now();
  const stepTo = ms => { clock.offset = ms; };
  while (true) {
    let s = null; for (const x of state) if (!s || x.next < s.next) s = x;
    if (!s || s.next > end) break;
    t = s.next; stepTo(t);
    if (opts.cacheLossAtS && !cacheLost && t >= opts.cacheLossAtS * 1000) { cacheLost = true; h.cache.clear(); }
    if (opts.reconnectAtS && !reconnected && t >= opts.reconnectAtS * 1000) { // todas as TVs voltam ao mesmo tempo (queda de internet do local)
      reconnected = true; for (const x of state) if (!x.aggressive) x.next = t + rnd() * 1000;
      continue;
    }
    executed++;
    let result = 'ok', code = '';
    try { api.TvBoard.dashboard(s.slug, s.key, s.version); } catch (e) { result = 'err'; code = e.code || 'ERR'; }
    const gap = t - (s.lastOk || 0);
    if (result === 'ok') {
      s.ok++; s.failures = 0; s.consecutiveLimited = 0; s.lastOk = t; if (gap > s.maxGap && s.ok > 1) s.maxGap = gap;
      s.next = s.aggressive ? t + 1000 : t + POLL * (0.9 + rnd() * 0.2);
    } else {
      if (code === 'RATE_LIMIT') { s.limited++; s.consecutiveLimited++; s.maxConsecutiveLimited = Math.max(s.maxConsecutiveLimited, s.consecutiveLimited); } else s.other++;
      s.failures = Math.min(s.failures + 1, 6);
      const ceil = Math.min(MAXB, POLL * Math.pow(2, s.failures)), back = POLL + rnd() * (ceil - POLL);
      s.next = s.aggressive ? t + 1000 : t + (code === 'RATE_LIMIT' ? Math.max(back, LIMITED_MIN * (0.9 + rnd() * 0.2)) : back);
      if (gap > s.maxGap && s.lastOk) s.maxGap = gap;
    }
  }
  // tempo "desatualizado": tempo entre sucessos acima de 150 s (limite em que a TV mostra "Dados desatualizados")
  for (const x of state) { x.stale = Math.max(0, (x.maxGap - 150000)) / 1000; }
  clock.offset = 0;
  void base;
  const normal = state.filter(x => !x.aggressive), total = normal.reduce((a, x) => a + x.ok + x.limited + x.other, 0);
  return {
    requests: executed, ok: normal.reduce((a, x) => a + x.ok, 0), limited: normal.reduce((a, x) => a + x.limited, 0), other: normal.reduce((a, x) => a + x.other, 0),
    limitedPct: total ? Math.round(1000 * normal.reduce((a, x) => a + x.limited, 0) / total) / 10 : 0,
    maxGapS: Math.round(Math.max(0, ...normal.map(x => x.maxGap)) / 1000), maxConsecutiveLimited: Math.max(0, ...normal.map(x => x.maxConsecutiveLimited)),
    everyTvSucceeded: normal.every(x => x.ok > 0), sheetReads: api.DB.readCount() - readsBefore, lockCalls: h.lockStats.tryLock - locksBefore, perTv: state
  };
}
module.exports = { createWorld, run, keyOf, POLL };
