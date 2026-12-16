/**
 * Utils.gs — Funções utilitárias de datas, horários, identificadores, URLs e erros.
 */

const Utils = (function () {
  function getTimezone() {
    try {
      const settings = DB.getSettings();
      return (settings && settings.timezone) ? settings.timezone : 'America/Sao_Paulo';
    } catch (_) {
      return 'America/Sao_Paulo';
    }
  }

  function nowIso() {
    return Utilities.formatDate(new Date(), getTimezone(), "yyyy-MM-dd'T'HH:mm:ss");
  }

  function todayStr(tz) {
    return Utilities.formatDate(new Date(), tz || getTimezone(), 'yyyy-MM-dd');
  }

  function nowTimeStr(tz) {
    return Utilities.formatDate(new Date(), tz || getTimezone(), 'HH:mm');
  }

  function nowMinutes(tz) {
    return timeToMinutes(nowTimeStr(tz));
  }

  function normalizeDateStr(val, tz) {
    if (!val && val !== 0) return '';
    if (Object.prototype.toString.call(val) === '[object Date]') {
      return Utilities.formatDate(val, tz || getTimezone(), 'yyyy-MM-dd');
    }
    const str = String(val).trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(str)) return str;
    if (/^\d{4}-\d{2}-\d{2}T/.test(str)) return str.slice(0, 10);
    return str;
  }

  function normalizeTimeStr(val, tz) {
    if (!val && val !== 0) return '';
    if (Object.prototype.toString.call(val) === '[object Date]') {
      return Utilities.formatDate(val, tz || getTimezone(), 'HH:mm');
    }
    const str = String(val).trim();
    const match = str.match(/^(\d{1,2}):(\d{2})/);
    if (match) {
      return match[1].padStart(2, '0') + ':' + match[2];
    }
    return str;
  }

  function timeToMinutes(timeStr) {
    if (!timeStr || typeof timeStr !== 'string') return null;
    const match = timeStr.trim().match(/^([01]\d|2[0-3]):([0-5]\d)$/);
    if (!match) return null;
    return parseInt(match[1], 10) * 60 + parseInt(match[2], 10);
  }

  function minutesToTime(totalMinutes) {
    const clamped = Math.max(0, Math.min(1439, Math.floor(totalMinutes)));
    const hh = String(Math.floor(clamped / 60)).padStart(2, '0');
    const mm = String(clamped % 60).padStart(2, '0');
    return hh + ':' + mm;
  }

  function parseDateParts(dateStr) {
    const parts = String(dateStr).split('-');
    return {
      year: parseInt(parts[0], 10),
      month: parseInt(parts[1], 10),
      day: parseInt(parts[2], 10)
    };
  }

  function getWeekday(dateStr) {
    const p = parseDateParts(dateStr);
    return new Date(p.year, p.month - 1, p.day, 12, 0, 0).getDay();
  }

  function addDays(dateStr, deltaDays) {
    const p = parseDateParts(dateStr);
    const dt = new Date(p.year, p.month - 1, p.day + deltaDays, 12, 0, 0);
    const y = dt.getFullYear();
    const m = String(dt.getMonth() + 1).padStart(2, '0');
    const d = String(dt.getDate()).padStart(2, '0');
    return y + '-' + m + '-' + d;
  }

  function daysInMonth(year, month1Based) {
    return new Date(year, month1Based, 0, 12, 0, 0).getDate();
  }

  function calculateAge(birthDateStr, referenceDateStr) {
    const clean = normalizeDateStr(birthDateStr);
    if (!clean || !/^\d{4}-\d{2}-\d{2}$/.test(clean)) return null;
    const bp = parseDateParts(clean);
    const check = new Date(bp.year, bp.month - 1, bp.day, 12, 0, 0);
    if (check.getFullYear() !== bp.year || check.getMonth() + 1 !== bp.month || check.getDate() !== bp.day) {
      return null;
    }
    const ref = normalizeDateStr(referenceDateStr) || todayStr();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(ref) || clean > ref) return null;
    const rp = parseDateParts(ref);
    let age = rp.year - bp.year;
    if (rp.month < bp.month || (rp.month === bp.month && rp.day < bp.day)) {
      age--;
    }
    return age >= 0 ? age : null;
  }

  function generateId(prefix) {
    const raw = Utilities.getUuid().replace(/-/g, '').slice(0, 16);
    return (prefix ? prefix + '_' : '') + raw;
  }

  function generateConfirmationToken() {
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    const uuidBytes = Utilities.computeDigest(
      Utilities.DigestAlgorithm.SHA_256,
      Utilities.getUuid() + ':' + Date.now() + ':' + Math.random()
    );
    let out = '';
    for (let i = 0; i < 10; i++) {
      const idx = (uuidBytes[i] & 0xff) % alphabet.length;
      out += alphabet[idx];
      if (i === 3 || i === 7) out += '-';
    }
    return out;
  }

  function slugify(text) {
    const base = String(text || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 34);
    return base.length >= 3 ? base : 'agenda-' + base;
  }

  function cleanPhone(phone) {
    return String(phone || '').replace(/\D+/g, '');
  }

  /** URL pública configurada (APP_PUBLIC_BASE_URL): https, sem credenciais, consulta ou fragmento. Inválida/ausente = ''. */
  function publicBaseUrl() {
    let raw = '';
    try { raw = String(PropertiesService.getScriptProperties().getProperty('APP_PUBLIC_BASE_URL') || '').trim(); } catch (_) { raw = ''; }
    if (!raw || raw.length > 200) return '';
    const m = /^https:\/\/([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}(:\d{1,5})?(\/[A-Za-z0-9._~-]*)*$/i.exec(raw);
    return m ? raw.replace(/\/+$/, '') + '/' : '';
  }

  /**
   * Modo PWA: o gateway assinado do Worker está configurado (chave e segredo). Nele a interface pública é a Cloudflare, nunca o Apps Script.
   * Reversão total para o sistema antigo (docs/ROLLBACK.md): PUBLIC_LINKS = legacy desliga este modo e os links voltam ao endereço do Web App.
   */
  function pwaMode() {
    try {
      if (String(PropertiesService.getScriptProperties().getProperty('PUBLIC_LINKS') || '').trim().toLowerCase() === 'legacy') return false;
      return typeof ApiGateway !== 'undefined' && ApiGateway.configured();
    } catch (_) { return false; }
  }

  /**
   * Base ÚNICA dos links públicos (perfil, TV, QR, e-mails): APP_PUBLIC_BASE_URL. Em modo PWA ela é obrigatória: sem ela devolve '' e NENHUM link é
   * criado (em vez de apontar em silêncio para script.google.com); o diagnóstico do editor acusa a propriedade ausente. Só quando o gateway não está
   * configurado (versão legada dentro do Apps Script) cai no endereço do Web App, como sempre foi.
   */
  function appBaseUrl() {
    const configured = publicBaseUrl();
    if (configured) return configured;
    if (pwaMode()) return '';
    try { return ScriptApp.getService().getUrl() || ''; } catch (_) { return ''; }
  }

  /** Perfil público de agendamento: <base>?p=<slug>. '' quando não há base confiável. */
  function buildPublicUrl(slug) {
    const base = appBaseUrl();
    return base ? base + '?p=' + encodeURIComponent(slug) : '';
  }

  /** Modo TV: <base>tv/?p=<slug> na Cloudflare (a chave vai só no fragmento, acrescentada por quem a emite). No Apps Script legado: ?p=<slug>&page=tv. */
  function buildTvUrl(slug) {
    const base = appBaseUrl();
    if (!base) return '';
    return publicBaseUrl() ? base + 'tv/?p=' + encodeURIComponent(slug) : base + '?p=' + encodeURIComponent(slug) + '&page=tv';
  }

  function bytesToHex(bytes) {
    let hex = '';
    for (let i = 0; i < bytes.length; i++) {
      const b = (bytes[i] < 0 ? bytes[i] + 256 : bytes[i]).toString(16);
      hex += b.length === 1 ? '0' + b : b;
    }
    return hex;
  }

  function constantTimeEquals(a, b) {
    const strA = String(a || '');
    const strB = String(b || '');
    if (strA.length !== strB.length) return false;
    let diff = 0;
    for (let i = 0; i < strA.length; i++) {
      diff |= strA.charCodeAt(i) ^ strB.charCodeAt(i);
    }
    return diff === 0;
  }

  function throwError(message, code) {
    const err = new Error(message);
    err.isAppError = true;
    err.code = code || 'VALIDATION_ERROR';
    throw err;
  }

  return {
    getTimezone: getTimezone,
    nowIso: nowIso,
    todayStr: todayStr,
    nowTimeStr: nowTimeStr,
    nowMinutes: nowMinutes,
    normalizeDateStr: normalizeDateStr,
    normalizeTimeStr: normalizeTimeStr,
    timeToMinutes: timeToMinutes,
    minutesToTime: minutesToTime,
    parseDateParts: parseDateParts,
    getWeekday: getWeekday,
    addDays: addDays,
    daysInMonth: daysInMonth,
    calculateAge: calculateAge,
    generateId: generateId,
    generateConfirmationToken: generateConfirmationToken,
    slugify: slugify,
    cleanPhone: cleanPhone,
    buildPublicUrl: buildPublicUrl,
    buildTvUrl: buildTvUrl,
    pwaMode: pwaMode,
    publicBaseUrl: publicBaseUrl,
    appBaseUrl: appBaseUrl,
    bytesToHex: bytesToHex,
    constantTimeEquals: constantTimeEquals,
    throwError: throwError
  };
})();