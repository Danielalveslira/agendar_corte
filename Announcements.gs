/**
 * Announcements.gs — Comunicados do superadmin para profissionais (not AD_CAMPAIGNS: no commerce, no sponsored profiles).
 *
 * Storage: ANNOUNCEMENTS (one row per announcement), ANNOUNCEMENT_TARGETS (normalized recipients of 'selected' announcements,
 * hard limit MAX_TARGETS) and ANNOUNCEMENT_READS (one row per professional/announcement). An audience 'all' never materializes
 * one row per professional: eligibility is derived from the account itself.
 *
 * All timestamps are local project-timezone strings ('YYYY-MM-DDTHH:mm:ss', same format as Utils.nowIso), so they compare
 * lexicographically. The temporal state (draft/scheduled/active/expired/closed) is derived at read time; no trigger is needed.
 *
 * VIEWING vs READING (metrics): showing the highlight on the home screen, loading the list or opening the detail NEVER counts as a read
 * and never writes. The only writer of ANNOUNCEMENT_READS is markRead (apiMarkAnnouncementRead), called by the client when the person
 * explicitly opens/acknowledges the announcement. "reads" in the superadmin metrics = unique professionals (announcement x user pairs,
 * row id `<announcement>__<user>`), so editing/closing/superseding never changes it; reads of accounts removed later are kept as history.
 * Free text is stored as plain text: cells that would start with = + - @ get a leading apostrophe (guard_) which unguard_ removes on read;
 * the three sheets are created with plain-text format so the apostrophe is literal and nothing is parsed as formula/date.
 * Account policy: access follows Auth.requireProfessional (status active, role professional); blocked/archived/removed accounts get
 * UNAUTHORIZED, an account whose approval is "suspended" keeps panel access and therefore keeps reading platform notices.
 *
 * Administrative mutations (save draft, publish, close) run through PlatformCommerce.run (operation journal, step-up
 * reauthentication, ScriptLock, AdminAudit). They call back into clean/preflight_/apply_/auditState_ below.
 */
const Announcements = (function () {
  const TYPES = ['informative', 'promotion', 'maintenance', 'important'];
  const AUDIENCES = ['all', 'selected'];
  const FILTERS = ['all', 'draft', 'scheduled', 'active', 'closed'];
  const LIMITS = { title: 100, body: 4000, ctaLabel: 60, ctaUrl: 500, summary: 140, reason: 500 };
  const MAX_TARGETS = 200;
  const PAGE_SIZE = 10;
  const ADMIN_PAGE_SIZE = 20;
  const INDEX_TTL = 600;
  const ID_RE = /^ann_[A-Za-z0-9_-]{8,80}$/;
  const USER_ID_RE = /^[A-Za-z0-9_-]{3,100}$/;
  // Everything except the (long) body: lists and the shareable cache never need it.
  const LIGHT = ['id', 'title', 'summary', 'type', 'audience_type', 'status', 'starts_at', 'ends_at', 'published_at', 'closed_at',
    'closed_by', 'cta_label', 'cta_url', 'supersedes_id', 'target_count', 'created_by', 'created_at', 'updated_at'];
  const FORMULA_START = /^'*\s*[=+@\-]/;
  // Bidirectional overrides/isolates can visually reorder a message (spoofing); they carry no legitimate meaning in plain text.
  const BIDI = /[\u202A-\u202E\u2066-\u2069]/g;

  const notFound = () => Utils.throwError('Comunicado indisponível.', 'NOT_FOUND');
  const invalid = (message, code) => Utils.throwError(message, code || 'INVALID_INPUT');

  /* ---------- text safety ---------- */
  // DB already prefixes cells that start with = + - @ ; this symmetric guard keeps the value exact when read back.
  function guard_(text) { const value = String(text == null ? '' : text); return FORMULA_START.test(value) ? "'" + value : value; }
  // Only a value that starts with the guard apostrophe is unwrapped: a stored text that begins directly with = + - @ was never
  // produced by guard_ (e.g. edited by hand, or an apostrophe consumed by the sheet) and must be returned untouched.
  function unguard_(text) { const value = String(text == null ? '' : text); return value.charAt(0) === "'" && FORMULA_START.test(value) ? value.slice(1) : value; }
  function rejectMarkup_(text, label) {
    if (/<\s*\/?\s*[A-Za-z!?]/.test(text)) invalid(label + ' não pode conter HTML ou marcações.');
    return text;
  }
  function cleanLine_(value, label, max, required) {
    if (value !== undefined && value !== null && typeof value !== 'string') invalid(label + ' inválido.');
    const text = String(value || '').replace(BIDI, '').replace(/[\u0000-\u001F\u007F\u2028\u2029]/g, ' ').replace(/\s+/g, ' ').trim();
    if (required && !text) invalid('Informe ' + label + '.');
    if (text.length > max) invalid(label + ' deve ter até ' + max + ' caracteres.');
    return rejectMarkup_(text, label);
  }
  function cleanBody_(value, required) {
    if (value !== undefined && value !== null && typeof value !== 'string') invalid('Mensagem inválida.');
    const text = String(value || '').replace(BIDI, '').replace(/\r\n?/g, '\n').replace(/\t/g, ' ')
      .replace(/[\u0000-\u0009\u000B-\u001F\u007F\u2028\u2029]/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
    if (required && !text) invalid('Informe a mensagem.');
    if (text.length > LIMITS.body) invalid('A mensagem deve ter até ' + LIMITS.body + ' caracteres.');
    return rejectMarkup_(text, 'A mensagem');
  }
  function summarize_(body) {
    const flat = String(body || '').replace(/\s+/g, ' ').trim();
    return flat.length > LIMITS.summary ? flat.slice(0, LIMITS.summary - 1).trimEnd() + '…' : flat;
  }

  /* ---------- CTA link policy: https only, no credentials, no admin routes, no nested redirects ---------- */
  const OWN_HOSTS = ['script.google.com', 'script.googleusercontent.com'];
  function ownHost_() {
    try { const m = /^https:\/\/([^\/?#:]+)/i.exec(ScriptApp.getService().getUrl() || ''); return m ? m[1].toLowerCase() : ''; } catch (_) { return ''; }
  }
  function cleanUrl_(raw) {
    if (raw === undefined || raw === null || raw === '') return '';
    if (typeof raw !== 'string') invalid('Link do botão inválido.');
    const url = raw.trim();
    if (!url) return '';
    if (url.length > LIMITS.ctaUrl || /[\s\u0000-\u001F\u007F<>"'`\\^|{}]/.test(url) || /%(?![0-9a-f]{2})/i.test(url))
      invalid('Link do botão inválido.');
    const m = /^https:\/\/([^\/?#]*)([^?#]*)(\?[^#]*)?(#.*)?$/i.exec(url);
    if (!m) invalid('Use um link seguro que comece com https://');
    if (m[1].indexOf('@') >= 0) invalid('O link não pode conter usuário ou senha.');
    const authority = /^((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63})(?::(\d{1,5}))?$/i.exec(m[1]);
    if (!authority || (authority[2] && authority[2] !== '443')) invalid('Endereço do link inválido.');
    const host = authority[1].toLowerCase(), path = m[2] || '', query = m[3] || '', hash = m[4] || '';
    if (/(?:^|\/)\.{1,2}(?:\/|$)|%2e|%5c|%2f%2f/i.test(path)) invalid('Link do botão inválido.');
    const tail = path + query + hash;
    let decoded = tail;
    try { decoded = decodeURIComponent(tail); } catch (_) { invalid('Link do botão inválido.'); }
    if (/(?:https?|javascript|data|vbscript)(?::|%3a)/i.test(tail) || /(?:https?|javascript|data|vbscript):/i.test(decoded))
      invalid('O link não pode conter outro endereço ou redirecionamento.');
    if (/(?:^|[\/?&=#])superadmin(?:[\/?&=#]|$)/i.test(decoded) ||
        ((OWN_HOSTS.indexOf(host) >= 0 || host === ownHost_()) && /admin/i.test(decoded)))
      invalid('O link não pode apontar para áreas administrativas.');
    return 'https://' + host + path + query + hash;
  }
  function validCtaUrl_(url) { try { return cleanUrl_(url) === url && !!url; } catch (_) { return false; } }

  /* ---------- dates (project timezone, lexicographic comparison) ---------- */
  function parseDateTime_(value, label) {
    if (typeof value !== 'string') invalid(label + ' inválido.', 'INVALID_DATE');
    const m = /^(\d{4}-\d{2}-\d{2})[T ]([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/.exec(value.trim());
    if (!m) invalid(label + ' inválido. Informe data e hora reais.', 'INVALID_DATE');
    Validation.validateDateStr(m[1], label);
    const year = Number(m[1].slice(0, 4));
    if (year < 2020 || year > 2100) invalid(label + ' fora do período permitido.', 'INVALID_DATE');
    return m[1] + 'T' + m[2] + ':' + m[3] + ':' + (m[4] || '00');
  }

  /* ---------- field normalization (shared by draft save and the publish revalidation) ---------- */
  function normalizeFields_(source, strict) {
    const p = source || {};
    const title = cleanLine_(p.title, 'o título', LIMITS.title, true);
    const body = cleanBody_(p.body, strict);
    const typeRaw = p.type === undefined || p.type === null || p.type === '' ? (strict ? '' : 'informative') : p.type;
    if (TYPES.indexOf(typeRaw) < 0) invalid('Tipo de comunicado inválido.');
    const audienceRaw = p.audience_type === undefined || p.audience_type === null || p.audience_type === '' ? (strict ? '' : 'all') : p.audience_type;
    if (AUDIENCES.indexOf(audienceRaw) < 0) invalid('Destinatários inválidos.');
    const startsAt = p.starts_at ? parseDateTime_(p.starts_at, 'Início da exibição') : '';
    const endsAt = p.ends_at ? parseDateTime_(p.ends_at, 'Fim da exibição') : '';
    if (strict && !endsAt) invalid('Informe o fim da exibição: comunicados sem prazo não são permitidos.', 'INVALID_DATE');
    if (startsAt && endsAt && endsAt <= startsAt) invalid('O fim da exibição deve ser posterior ao início.', 'INVALID_DATE');
    const ctaLabel = cleanLine_(p.cta_label, 'o texto do botão', LIMITS.ctaLabel, false);
    const ctaUrl = cleanUrl_(p.cta_url);
    if (!!ctaLabel !== !!ctaUrl) invalid('Informe o texto e o link do botão, ou deixe ambos vazios.');
    return { title, body, type: typeRaw, audience_type: audienceRaw, starts_at: startsAt, ends_at: endsAt, cta_label: ctaLabel, cta_url: ctaUrl };
  }
  function cleanTargets_(value, audience) {
    if (audience !== 'selected') return [];
    if (value === undefined || value === null) return [];
    if (!Array.isArray(value)) invalid('Lista de destinatários inválida.');
    const ids = [...new Set(value.map(id => {
      if (typeof id !== 'string' || !USER_ID_RE.test(id)) invalid('Destinatário inválido.');
      return id;
    }))].sort();
    if (ids.length > MAX_TARGETS) invalid('Selecione no máximo ' + MAX_TARGETS + ' contas. Para mais destinatários, use "Todos os profissionais".', 'LIMIT');
    return ids;
  }
  function cleanId_(value) {
    if (typeof value !== 'string' || !ID_RE.test(value)) notFound();
    return value;
  }

  /** Called by PlatformCommerce.clean for the announcement_* actions. */
  function clean(action, input) {
    const p = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
    if (typeof p.id !== 'string' || !ID_RE.test(p.id)) invalid('Identificador de comunicado inválido.');
    if (action === 'announcement_save') {
      const fields = normalizeFields_(p, false);
      const supersedes = p.supersedes_id ? (ID_RE.test(String(p.supersedes_id)) ? String(p.supersedes_id) : invalid('Comunicado anterior inválido.')) : '';
      if (supersedes === p.id) invalid('Comunicado anterior inválido.');
      return Object.assign({ id: p.id }, fields, { target_ids: cleanTargets_(p.target_ids, fields.audience_type), supersedes_id: supersedes });
    }
    return { id: p.id, reason: Validation.sanitizeText(p.reason || '', LIMITS.reason) };
  }

  /* ---------- derived state ---------- */
  function stateOf_(row, now) {
    if (row.status === 'draft') return 'draft';
    if (row.status === 'closed' || row.closed_at) return 'closed';
    if (row.status !== 'published') return 'draft';
    const start = row.starts_at || row.published_at;
    if (start && now < start) return 'scheduled';
    if (row.ends_at && now >= row.ends_at) return 'expired';
    return 'active';
  }
  const bucketOf_ = state => (state === 'expired' ? 'closed' : state);

  /* ---------- cache: only shareable metadata of audience 'all' (no body, no targeted content, no read state) ---------- */
  const versionKey_ = () => 'ann_ver_v1';
  function version_() {
    let value = AppCache.get(versionKey_());
    if (!value) { value = Utilities.getUuid(); AppCache.put(versionKey_(), value, 21600); }
    return String(value);
  }
  function bumpVersion_() { AppCache.put(versionKey_(), Utilities.getUuid(), 21600); }
  /** Public: PlatformCommerce calls it again after the final flush (apply_ bumps before the commit is durable). */
  function bumpVersion() { bumpVersion_(); }
  const shareable_ = row => ({ id: row.id, title: row.title, summary: row.summary, type: row.type, audience_type: row.audience_type,
    status: row.status, starts_at: row.starts_at, ends_at: row.ends_at, published_at: row.published_at, closed_at: row.closed_at });
  function loadIndex_() {
    const key = 'ann_idx_' + version_();
    const cached = AppCache.get(key);
    if (cached && Array.isArray(cached.global)) return cached;
    const now = Utils.nowIso();
    const live = DB.readColumns('ANNOUNCEMENTS', LIGHT).filter(row => row.status === 'published' && !row.closed_at &&
      !(row.ends_at && now >= row.ends_at));
    const index = {
      global: live.filter(row => row.audience_type === 'all').map(shareable_),
      hasTargeted: live.some(row => row.audience_type === 'selected')
    };
    AppCache.put(key, index, INDEX_TTL);
    return index;
  }

  /* ---------- professional side ---------- */
  function targetedFor_(userId) {
    const ids = new Set(DB.readColumns('ANNOUNCEMENT_TARGETS', ['announcement_id', 'user_id'])
      .filter(row => row.user_id === userId).map(row => row.announcement_id));
    if (!ids.size) return [];
    return DB.readColumns('ANNOUNCEMENTS', LIGHT).filter(row => ids.has(row.id) && row.audience_type === 'selected' &&
      row.status === 'published' && !row.closed_at).map(shareable_);
  }
  function readIds_(userId) {
    return new Set(DB.readColumns('ANNOUNCEMENT_READS', ['announcement_id', 'user_id'])
      .filter(row => row.user_id === userId).map(row => row.announcement_id));
  }
  function compareFeed_(a, b) {
    const rank = item => (!item.read && item.type === 'important' ? 0 : !item.read ? 1 : 2);
    const pa = String(a.published_at), pb = String(b.published_at); // plain (locale-independent) comparison of local ISO strings
    return rank(a) - rank(b) || (pa < pb ? 1 : pa > pb ? -1 : 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  }
  /** Ordered feed of the announcements currently visible to this account. readsOverride is used by markRead. */
  function feedFor_(userId, readsOverride) {
    const now = Utils.nowIso(), index = loadIndex_();
    const byId = new Map();
    index.global.concat(index.hasTargeted ? targetedFor_(userId) : []).forEach(row => { if (stateOf_(row, now) === 'active') byId.set(row.id, row); });
    if (!byId.size) return [];
    const reads = readsOverride || readIds_(userId);
    return [...byId.values()].map(row => ({ id: row.id, title: unguard_(row.title), summary: unguard_(row.summary), type: row.type,
      published_at: row.published_at, read: reads.has(row.id) })).sort(compareFeed_);
  }
  const unread_ = feed => feed.filter(item => !item.read).length;

  /** Compact summary for the professional boot. Never records a read and never breaks the boot. */
  function summaryForUser(user) {
    const empty = { unreadCount: 0, total: 0, featured: null };
    if (!user || user.role !== 'professional' || !user.user_id) return empty;
    try {
      const feed = feedFor_(user.user_id);
      return { unreadCount: unread_(feed), total: feed.length, featured: feed.length ? Object.assign({}, feed[0]) : null };
    } catch (err) {
      console.warn(JSON.stringify({ event: 'announcement_summary_failed', code: err && err.code || 'ERROR' }));
      return empty;
    }
  }
  function listForUser(token, filters) {
    const user = Auth.requireProfessional(token);
    const f = filters && typeof filters === 'object' && !Array.isArray(filters) ? filters : {};
    const feed = feedFor_(user.user_id), filter = f.filter === 'unread' ? 'unread' : 'all';
    const rows = filter === 'unread' ? feed.filter(item => !item.read) : feed;
    const totalPages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
    const page = Math.min(totalPages, Math.max(1, Math.floor(Number(f.page)) || 1));
    return { items: rows.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE), page, totalPages, total: rows.length, unreadCount: unread_(feed) };
  }
  /** Authoritative eligibility: fresh sheet data, never the cache. Every failure is the same generic NOT_FOUND. */
  function eligibleRow_(id, userId, now) {
    const row = DB.readByKey('ANNOUNCEMENTS', 'id', id);
    if (!row || stateOf_(row, now) !== 'active') return null;
    if (row.audience_type === 'all') return row;
    if (row.audience_type !== 'selected') return null;
    const targeted = DB.readColumns('ANNOUNCEMENT_TARGETS', ['announcement_id', 'user_id'])
      .some(target => target.announcement_id === id && target.user_id === userId);
    return targeted ? row : null;
  }
  function detailForUser(token, id) {
    const user = Auth.requireProfessional(token);
    Security.limit('announcement_view', user.user_id, 120, 300, 20000); // throttles id probing; a person opens a few per minute
    const row = typeof id === 'string' && ID_RE.test(id) ? eligibleRow_(id, user.user_id, Utils.nowIso()) : null;
    if (!row) notFound();
    const ctaUrl = unguard_(row.cta_url), ctaLabel = unguard_(row.cta_label);
    const cta = ctaLabel && validCtaUrl_(ctaUrl);
    return { id: row.id, title: unguard_(row.title), body: unguard_(row.body), type: row.type, published_at: row.published_at,
      starts_at: row.starts_at, cta_label: cta ? ctaLabel : '', cta_url: cta ? ctaUrl : '', read: readIds_(user.user_id).has(row.id) };
  }
  function markRead(token, id) {
    const first = Auth.requireProfessional(token);
    if (typeof id !== 'string' || !ID_RE.test(id)) notFound();
    Security.limit('announcement_read', first.user_id, 120, 300, 20000);
    const lock = LockService.getScriptLock();
    if (!lock.tryLock(10000)) Utils.throwError('Sistema ocupado. Tente novamente.', 'BUSY');
    try {
      const user = Auth.requireProfessional(token), now = Utils.nowIso();
      if (!eligibleRow_(id, user.user_id, now)) notFound();
      const reads = readIds_(user.user_id);
      if (!reads.has(id)) {
        DB.appendRows('ANNOUNCEMENT_READS', [{ id: id + '__' + user.user_id, announcement_id: id, user_id: user.user_id, read_at: now }]);
        SpreadsheetApp.flush();
        reads.add(id);
      }
      return { id, read: true, unreadCount: unread_(feedFor_(user.user_id, reads)) };
    } finally { lock.releaseLock(); }
  }

  /* ---------- admin views ---------- */
  function readerCounts_() {
    const counts = new Map(), seen = new Set();
    DB.readColumns('ANNOUNCEMENT_READS', ['announcement_id', 'user_id']).forEach(row => {
      const key = row.announcement_id + '\u0000' + row.user_id;
      if (seen.has(key)) return;
      seen.add(key);
      counts.set(row.announcement_id, (counts.get(row.announcement_id) || 0) + 1);
    });
    return counts;
  }
  function adminView_(row, now, counts) {
    const state = stateOf_(row, now);
    return { id: row.id, title: unguard_(row.title), type: row.type, audience_type: row.audience_type, status: row.status, state,
      target_count: row.audience_type === 'selected' ? Number(row.target_count) || 0 : null,
      starts_at: row.starts_at, ends_at: row.ends_at, published_at: row.published_at, closed_at: row.closed_at,
      supersedes_id: row.supersedes_id, created_at: row.created_at, updated_at: row.updated_at,
      reads: state === 'draft' || state === 'scheduled' ? null : (counts ? counts.get(row.id) || 0 : null) };
  }
  function adminList(filters) {
    const f = filters && typeof filters === 'object' && !Array.isArray(filters) ? filters : {};
    const filter = FILTERS.indexOf(f.filter) >= 0 ? f.filter : 'all';
    const query = String(f.query || '').trim().toLocaleLowerCase('pt-BR').slice(0, 100);
    const now = Utils.nowIso(), counts = readerCounts_();
    const all = DB.readColumns('ANNOUNCEMENTS', LIGHT).map(row => adminView_(row, now, counts));
    const bucketCounts = { all: all.length, draft: 0, scheduled: 0, active: 0, closed: 0 };
    all.forEach(item => { bucketCounts[bucketOf_(item.state)]++; });
    const rows = all.filter(item => (filter === 'all' || bucketOf_(item.state) === filter) &&
      (!query || item.title.toLocaleLowerCase('pt-BR').indexOf(query) >= 0))
      .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)) || (a.id < b.id ? -1 : 1));
    const pages = Math.max(1, Math.ceil(rows.length / ADMIN_PAGE_SIZE));
    const page = Math.min(pages, Math.max(1, Math.floor(Number(f.page)) || 1));
    return { items: rows.slice((page - 1) * ADMIN_PAGE_SIZE, page * ADMIN_PAGE_SIZE), page, pages, total: rows.length, counts: bucketCounts,
      max_targets: MAX_TARGETS };
  }
  function adminDetail(id) {
    const row = typeof id === 'string' && ID_RE.test(id) ? DB.readByKey('ANNOUNCEMENTS', 'id', id) : null;
    if (!row) Utils.throwError('Comunicado não encontrado.', 'NOT_FOUND');
    const now = Utils.nowIso(), view = adminView_(row, now, readerCounts_());
    let targets = [];
    if (row.audience_type === 'selected') {
      const ids = new Set(DB.readColumns('ANNOUNCEMENT_TARGETS', ['announcement_id', 'user_id']).filter(t => t.announcement_id === id).map(t => t.user_id));
      const users = new Map(DB.readColumns('USERS', ['user_id', 'name', 'specialty', 'city', 'state']).map(u => [u.user_id, u]));
      targets = [...ids].sort().map(userId => { const u = users.get(userId);
        return { user_id: userId, name: u ? u.name : 'Conta removida', specialty: u ? u.specialty : '', city: u ? u.city : '', state: u ? u.state : '' }; });
    }
    return Object.assign(view, { body: unguard_(row.body), cta_label: unguard_(row.cta_label), cta_url: unguard_(row.cta_url),
      targets, editable: row.status === 'draft', can_publish: row.status === 'draft', can_close: row.status === 'published' });
  }
  /** Account picker: professionals only, by id, reusing the superadmin account search. */
  function adminRecipients(filters) {
    const f = filters && typeof filters === 'object' && !Array.isArray(filters) ? filters : {};
    const result = PlatformAdmin.people({ role: 'professional', account_status: 'active', query: String(f.query || '').slice(0, 100),
      page: f.page, limit: 10 });
    return { items: result.items.filter(u => u.platform_role !== 'superadmin').map(u => ({ user_id: u.user_id, name: u.name, specialty: u.specialty,
      city: u.city, state: u.state, photo_url: u.photo_url })), page: result.page, pages: result.pages, total: result.total, max_targets: MAX_TARGETS };
  }
  function adminSummary_(id) {
    const row = DB.readByKey('ANNOUNCEMENTS', 'id', id);
    return row ? adminView_(row, Utils.nowIso(), null) : null;
  }

  /* ---------- mutations (executed inside PlatformCommerce.run: script lock + operation journal) ---------- */
  function saveDraft(token, adminToken, operationId, input) {
    AdminAuth.requireAdmin(token, adminToken, true); // authorization first: a non-admin never learns anything from input validation
    if (typeof operationId !== 'string' || !/^[A-Za-z0-9_-]{16,80}$/.test(operationId)) invalid('Identificador de operação inválido.');
    const data = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
    const id = data.id ? cleanId_(String(data.id)) : 'ann_' + operationId;
    return PlatformCommerce.run(token, adminToken, operationId, 'announcement_save', id, Object.assign({}, data, { id }));
  }
  function publish(token, adminToken, operationId, id, reason) {
    AdminAuth.requireAdmin(token, adminToken, true);
    return PlatformCommerce.run(token, adminToken, operationId, 'announcement_publish', typeof id === 'string' ? id : '', { id, reason });
  }
  function close(token, adminToken, operationId, id, reason) {
    AdminAuth.requireAdmin(token, adminToken, true);
    return PlatformCommerce.run(token, adminToken, operationId, 'announcement_close', typeof id === 'string' ? id : '', { id, reason });
  }
  function assertTargetsAvailable_(ids) {
    if (!ids.length) return;
    const users = new Map(DB.readColumns('USERS', ['user_id', 'role', 'status']).map(u => [u.user_id, u]));
    if (ids.some(id => { const u = users.get(id); return !u || u.role !== 'professional' || u.status !== 'active'; }))
      invalid('Há destinatários que não são profissionais ativos. Revise a seleção.');
  }
  function targetIds_(id) {
    return DB.readColumns('ANNOUNCEMENT_TARGETS', ['announcement_id', 'user_id']).filter(t => t.announcement_id === id).map(t => t.user_id).sort();
  }
  function draftFromRow_(row) {
    return Object.assign({}, row, { title: unguard_(row.title), body: unguard_(row.body), cta_label: unguard_(row.cta_label), cta_url: unguard_(row.cta_url) });
  }
  /** Full revalidation of a stored draft before it goes live (also catches data edited by hand in the sheet). */
  function validateForPublish_(row, now) {
    const fields = normalizeFields_(draftFromRow_(row), true);
    const targets = fields.audience_type === 'selected' ? targetIds_(row.id) : [];
    if (fields.audience_type === 'selected') {
      if (!targets.length) invalid('Selecione ao menos um profissional destinatário.');
      if (targets.length > MAX_TARGETS) invalid('Selecione no máximo ' + MAX_TARGETS + ' contas.', 'LIMIT');
      assertTargetsAvailable_(targets);
    }
    if (fields.ends_at <= now) invalid('O fim da exibição já passou.', 'INVALID_DATE');
    if (fields.starts_at && fields.ends_at <= fields.starts_at) invalid('O fim da exibição deve ser posterior ao início.', 'INVALID_DATE');
    return fields;
  }
  function preflight_(action, payload) {
    const row = DB.readByKey('ANNOUNCEMENTS', 'id', payload.id);
    if (action === 'announcement_save') {
      if (row && row.status !== 'draft') invalid('Comunicado publicado não pode ser editado. Crie uma nova versão.', 'INVALID_STATE');
      assertTargetsAvailable_(payload.target_ids);
      if (payload.supersedes_id) {
        const old = DB.readByKey('ANNOUNCEMENTS', 'id', payload.supersedes_id);
        if (!old || old.status === 'draft') invalid('Comunicado anterior inválido.');
      }
      return;
    }
    if (!row) Utils.throwError('Comunicado não encontrado.', 'NOT_FOUND');
    if (action === 'announcement_publish') {
      if (row.status === 'closed') invalid('Comunicado encerrado não pode ser publicado novamente. Crie uma nova versão.', 'INVALID_STATE');
      if (row.status === 'draft') validateForPublish_(row, Utils.nowIso());
      return;
    }
    if (row.status === 'draft') invalid('Rascunhos não publicados não podem ser encerrados.', 'INVALID_STATE');
  }
  function replaceTargets_(id, targets, now) {
    const current = targetIds_(id);
    if (JSON.stringify(current) === JSON.stringify(targets)) return;
    if (current.length) DB.deleteRowsWhere('ANNOUNCEMENT_TARGETS', 'announcement_id', id);
    if (targets.length) DB.appendRows('ANNOUNCEMENT_TARGETS', targets.map(userId => ({ id: id + '__' + userId, announcement_id: id, user_id: userId, created_at: now })));
  }
  function applySave_(payload, actorId) {
    const existing = DB.readByKey('ANNOUNCEMENTS', 'id', payload.id), now = Utils.nowIso();
    if (existing && existing.status !== 'draft') invalid('Comunicado publicado não pode ser editado. Crie uma nova versão.', 'INVALID_STATE');
    const row = { id: payload.id, title: guard_(payload.title), summary: guard_(summarize_(payload.body)), type: payload.type,
      audience_type: payload.audience_type, status: 'draft', starts_at: payload.starts_at, ends_at: payload.ends_at, published_at: '', closed_at: '',
      closed_by: '', cta_label: guard_(payload.cta_label), cta_url: payload.cta_url, supersedes_id: payload.supersedes_id,
      target_count: String(payload.target_ids.length), created_by: existing ? existing.created_by : actorId,
      created_at: existing ? existing.created_at : now, updated_at: now, body: guard_(payload.body) };
    if (existing) DB.updateRowByKey('ANNOUNCEMENTS', 'id', payload.id, row);
    else DB.appendRows('ANNOUNCEMENTS', [row]);
    replaceTargets_(payload.id, payload.target_ids, now);
    return adminSummary_(payload.id);
  }
  function closeSuperseded_(oldId, newId, opId, actorId, now) {
    const old = DB.readByKey('ANNOUNCEMENTS', 'id', oldId);
    if (!old || old.status !== 'published' || old.closed_at) return;
    const auditOp = opId + '_supersede';
    const before = { id: old.id, status: old.status, name: unguard_(old.title).slice(0, 100) };
    DB.updateRowByKey('ANNOUNCEMENTS', 'id', oldId, { status: 'closed', closed_at: now, closed_by: actorId, updated_at: now });
    if (!DB.readColumns('ADMIN_AUDIT', ['operation_id']).some(row => row.operation_id === auditOp))
      AdminAudit.record('announcement_close', actorId, oldId, before, Object.assign({}, before, { status: 'closed' }),
        'Substituído pelo comunicado ' + newId, 'success', auditOp);
  }
  function applyPublish_(payload, opId, actorId) {
    const row = DB.readByKey('ANNOUNCEMENTS', 'id', payload.id), now = Utils.nowIso();
    if (!row) Utils.throwError('Comunicado não encontrado.', 'NOT_FOUND');
    if (row.status === 'closed') invalid('Comunicado encerrado não pode ser publicado novamente. Crie uma nova versão.', 'INVALID_STATE');
    if (row.status === 'published') return Object.assign(adminSummary_(row.id), { unchanged: true });
    validateForPublish_(row, now);
    DB.updateRowByKey('ANNOUNCEMENTS', 'id', row.id, { status: 'published', published_at: now, starts_at: row.starts_at || now, updated_at: now });
    if (row.supersedes_id) closeSuperseded_(row.supersedes_id, row.id, opId, actorId, now);
    return adminSummary_(row.id);
  }
  function applyClose_(payload, actorId) {
    const row = DB.readByKey('ANNOUNCEMENTS', 'id', payload.id), now = Utils.nowIso();
    if (!row) Utils.throwError('Comunicado não encontrado.', 'NOT_FOUND');
    if (row.status === 'draft') invalid('Rascunhos não publicados não podem ser encerrados.', 'INVALID_STATE');
    if (row.status === 'closed') return Object.assign(adminSummary_(row.id), { unchanged: true });
    DB.updateRowByKey('ANNOUNCEMENTS', 'id', row.id, { status: 'closed', closed_at: now, closed_by: actorId, updated_at: now });
    return adminSummary_(row.id);
  }
  function apply_(action, payload, opId, actorId) {
    try {
      if (action === 'announcement_save') return applySave_(payload, actorId);
      if (action === 'announcement_publish') return applyPublish_(payload, opId, actorId);
      return applyClose_(payload, actorId);
    } finally { bumpVersion_(); }
  }
  /** Audit snapshot: identification and schedule only; the message body is never copied into the audit log. */
  function auditState_(payload) {
    const row = payload && payload.id ? DB.readByKey('ANNOUNCEMENTS', 'id', payload.id) : null;
    return row ? { id: row.id, name: unguard_(row.title).slice(0, 100), status: row.status, state: stateOf_(row, Utils.nowIso()), type: row.type,
      audience_type: row.audience_type, target_count: Number(row.target_count) || 0, starts_at: row.starts_at, ends_at: row.ends_at } : {};
  }

  return { clean, preflight_, apply_, auditState_, adminSummary_, summaryForUser, listForUser, detailForUser, markRead,
    adminList, adminDetail, adminRecipients, saveDraft, publish, close, stateOf_, bumpVersion, guard_, unguard_, MAX_TARGETS, TYPES };
})();
