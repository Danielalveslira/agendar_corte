/**
 * TvBoard.gs — Tela de TV: configuração do estabelecimento, estado operacional do dia e payload consolidado (somente leitura).
 *
 * Princípios:
 *  - A TV é um consumidor público de leitura: autoriza-se por chave exclusiva e revogável (Users.tvGrant, com cache curto), nunca por token de sessão.
 *  - Disponibilidade vem de Availability.computeDayTimeline (única lógica oficial); aqui só se classifica o resultado.
 *  - O payload não contém telefone, e-mail, ids internos, valores financeiros nem observações. O nome do cliente já sai formatado.
 *  - Não existe estado "em atendimento" no sistema (agendamentos só passam por scheduled/confirmed/completed/...): a TV nunca afirma
 *    que um atendimento começou nem que o cliente está esperando. Separa apenas fatos da agenda: `current` = reserva cuja janela contém o
 *    horário atual ("horário atual na agenda"), `next`/`queue` = reservas futuras. Concluído/ausente/cancelado nunca aparece.
 *  - Revisão: `version` é um hash do conteúdo público do payload. A TV envia a versão que já tem; se nada mudou recebe só
 *    { unchanged, version, server } (≈0,1 KB). Mudanças de tempo (virada de minuto/dia, fim de reserva, vigência de promoção) entram na
 *    chave do cache (data + minuto) e em `next_change_time`, que diz à TV quando reconsultar sem que nenhum dado tenha sido gravado.
 */
const TvBoard = (function () {
  const FLAGS = ['show_next', 'show_queue', 'show_free', 'show_countdown', 'show_professional', 'show_logo', 'show_service', 'show_welcome', 'show_messages', 'show_qr', 'sound'];
  const DEFAULTS = Object.freeze({
    show_next: true, show_queue: true, show_free: true, show_countdown: true, show_professional: true, show_logo: true,
    show_service: false, show_welcome: true, show_messages: true, show_qr: true, sound: false, welcome_text: '', name_format: 'short', messages: []
  });
  const NAME_FORMATS = ['short', 'first', 'initials', 'anonymous'];
  const MESSAGE_KINDS = ['notice', 'promo'];
  const MAX_MESSAGES = 6, MAX_TITLE = 60, MAX_CONTENT = 220, MAX_WELCOME = 120, MAX_QUEUE = 12, MAX_GRID = 40;
  const CACHE_TTL = 70;
  // Limite de consultas da TV por profissional (janela fixa de 60 s) e fusível global por hora (orçamento diário ÷ 8). Medições em tests/measure-tv-capacity.js:
  // 30/min sustenta 10 TVs (20/min médios) com folga para reconexões; 20/min deixava 10 TVs sem margem. O fusível global é proteção própria, NÃO uma cota do Google.
  const POLL_LIMIT = Object.freeze({ count: 30, seconds: 60, budget: 160000 });
  // Política de sincronização informada à TV (a TV tem valores de reserva idênticos). poll: intervalo normal; stale: a partir daí
  // "dados desatualizados"; hide: a partir daí a TV oculta nomes e vagas e mostra só a identificação institucional.
  const SYNC_POLICY = Object.freeze({ poll_s: 30, stale_s: 150, hide_s: 600 });
  // Com o estabelecimento FECHADO (fora do expediente ou dia sem atendimento) nada muda na tela além das mensagens do próprio profissional:
  // a TV consulta a cada 120 s (e continua reconsultando ao cruzar next_change_time, ou seja, na abertura, e na virada do dia). Reduz ~50% das
  // consultas de uma TV ligada o dia todo sem alterar o que se vê durante o atendimento. "Desatualizado" só depois de 5,5 min nesse estado.
  const SYNC_POLICY_CLOSED = Object.freeze({ poll_s: 120, stale_s: 330, hide_s: 900 });

  function text_(value, max) {
    // Remove caracteres de controle; a renderização escapa HTML (textContent/esc), então não se descarta texto legítimo.
    return String(value == null ? '' : value).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
  }
  function dateOrEmpty_(value) {
    const raw = String(value || '').trim();
    if (!raw) return '';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null;
    const p = raw.split('-').map(Number), d = new Date(Date.UTC(p[0], p[1] - 1, p[2]));
    return d.getUTCFullYear() === p[0] && d.getUTCMonth() === p[1] - 1 && d.getUTCDate() === p[2] ? raw : null;
  }
  function newMessageId_() { return 'm_' + Utilities.getUuid().replace(/-/g, '').slice(0, 10); }

  /** Lê o JSON armazenado de forma tolerante: contas antigas (coluna vazia) recebem os padrões. */
  function parse_(raw) {
    let stored = {};
    try { stored = raw ? JSON.parse(raw) : {}; } catch (_) { stored = {}; }
    return normalize_(stored && typeof stored === 'object' ? stored : {}, false);
  }

  /** strict=true (gravação): rejeita entradas inválidas. strict=false (leitura): descarta o que não for válido. */
  function normalize_(input, strict) {
    const out = Object.assign({}, DEFAULTS, { messages: [] });
    for (const flag of FLAGS) {
      if (input[flag] === undefined) continue;
      if (typeof input[flag] !== 'boolean') { if (strict) Utils.throwError('Configuração da TV inválida.', 'INVALID_INPUT'); continue; }
      out[flag] = input[flag];
    }
    if (input.name_format !== undefined) {
      if (NAME_FORMATS.includes(input.name_format)) out.name_format = input.name_format;
      else if (strict) Utils.throwError('Formato de identificação inválido.', 'INVALID_INPUT');
    }
    if (input.welcome_text !== undefined) {
      const welcome = text_(input.welcome_text, MAX_WELCOME + 1);
      if (strict && welcome.length > MAX_WELCOME) Utils.throwError('A mensagem de boas-vindas deve ter até ' + MAX_WELCOME + ' caracteres.', 'INVALID_INPUT');
      out.welcome_text = welcome.slice(0, MAX_WELCOME);
    }
    const list = Array.isArray(input.messages) ? input.messages : [];
    if (strict && list.length > MAX_MESSAGES) Utils.throwError('Cadastre no máximo ' + MAX_MESSAGES + ' mensagens.', 'INVALID_INPUT');
    const seen = new Set();
    for (const item of list.slice(0, MAX_MESSAGES)) {
      if (!item || typeof item !== 'object') { if (strict) Utils.throwError('Mensagem inválida.', 'INVALID_INPUT'); continue; }
      const title = text_(item.title, MAX_TITLE + 1), content = text_(item.content, MAX_CONTENT + 1);
      const starts = dateOrEmpty_(item.starts_on), ends = dateOrEmpty_(item.ends_on);
      const priority = Number(item.priority === undefined ? 2 : item.priority);
      const kind = item.kind === undefined ? 'notice' : item.kind;
      let id = typeof item.id === 'string' && /^[a-z0-9_]{1,24}$/.test(item.id) && !seen.has(item.id) ? item.id : '';
      const invalid = !title || title.length > MAX_TITLE || content.length > MAX_CONTENT || starts === null || ends === null ||
        (starts && ends && ends < starts) || ![1, 2, 3].includes(priority) || !MESSAGE_KINDS.includes(kind) || typeof (item.active === undefined ? true : item.active) !== 'boolean';
      if (invalid) { if (strict) Utils.throwError('Revise as mensagens: título obrigatório, datas válidas e textos dentro do limite.', 'INVALID_INPUT'); continue; }
      if (!id) id = newMessageId_();
      seen.add(id);
      out.messages.push({ id: id, kind: kind, title: title, content: content, active: item.active === undefined ? true : item.active, starts_on: starts, ends_on: ends, priority: priority });
    }
    return out;
  }

  function displayName_(fullName, format) {
    const parts = String(fullName || '').trim().split(/\s+/).filter(Boolean);
    if (!parts.length || format === 'anonymous') return 'Cliente'; // anônimo: a TV nunca recebe o nome
    if (format === 'first' || parts.length === 1) return parts[0];
    const last = parts[parts.length - 1].charAt(0).toUpperCase();
    if (format === 'initials') return parts[0].charAt(0).toUpperCase() + '. ' + last + '.';
    return parts[0] + ' ' + last + '.';
  }

  function visibleMessages_(config, today) {
    if (!config.show_messages) return [];
    return config.messages
      .filter(m => m.active && (!m.starts_on || m.starts_on <= today) && (!m.ends_on || m.ends_on >= today))
      .sort((a, b) => b.priority - a.priority)
      .map(m => ({ id: m.id, kind: m.kind, title: m.title, content: m.content }));
  }

  function mm_(minutes) { return Utils.minutesToTime(minutes); }

  /**
   * Classificação pura do dia. Entradas já são dados oficiais (timeline de disponibilidade + agendamentos ativos de hoje).
   * input: { nowMin, timeline:{slots,breakStart,breakEnd,closedReason}, pending:[{start,end,status,name,service}] }
   */
  function classify_(input) {
    const nowMin = input.nowMin, timeline = input.timeline || {}, slots = timeline.slots || [];
    const pending = input.pending.filter(a => a.endMin > nowMin).sort((a, b) => a.startMin - b.startMin);
    const free = slots.filter(s => s.status === 'available');
    const grid = [];
    for (const s of slots) {
      const endMin = Utils.timeToMinutes(s.endTime);
      if (endMin <= nowMin) continue;
      if (s.status === 'available') grid.push({ t: s.time, s: 'free' });
      else if (s.status === 'occupied') grid.push({ t: s.time, s: 'busy' });
      else if (s.status === 'lunch') grid.push({ t: s.time, s: 'break' });
      else if (s.status === 'blocked' && s.label === 'Bloqueado') grid.push({ t: s.time, s: 'off' });
    }
    const dayStart = slots.length ? Utils.timeToMinutes(slots[0].time) : null;
    const dayEnd = slots.length ? Utils.timeToMinutes(slots[slots.length - 1].endTime) : null;
    const breakStart = timeline.breakStart ? Utils.timeToMinutes(timeline.breakStart) : null;
    const breakEnd = timeline.breakEnd ? Utils.timeToMinutes(timeline.breakEnd) : null;
    const inBreak = breakStart !== null && breakEnd !== null && nowMin >= breakStart && nowMin < breakEnd;

    let kind, reason = '', returnsAt = '', opensAt = '';
    if (!slots.length) { kind = 'closed'; reason = 'day_off'; }
    else if (nowMin < dayStart && !pending.length) { kind = 'closed'; reason = 'before_open'; opensAt = mm_(dayStart); }
    else if (nowMin >= dayEnd && !pending.length) { kind = 'closed'; reason = 'ended'; }
    else if (inBreak) { kind = 'break'; returnsAt = mm_(breakEnd); }
    else if (pending.length) kind = 'next';
    else if (free.length) kind = 'available';
    else kind = 'no_slots';

    // Próximo instante em que o estado derivado pode mudar sem nenhuma alteração de dados (a TV consulta de novo nesse momento).
    const edges = [];
    const push = m => { if (m !== null && m !== undefined && m > nowMin) edges.push(m); };
    if (dayStart !== null) { push(dayStart); push(dayEnd); }
    push(breakStart); push(breakEnd);
    if (pending.length) { push(pending[0].startMin); push(pending[0].endMin); }
    if (free.length) push(Utils.timeToMinutes(free[0].time));
    const nextChange = edges.length ? mm_(Math.min.apply(null, edges)) : '';

    return {
      kind: kind, reason: reason, returnsAt: returnsAt, opensAt: opensAt,
      pending: pending, free: free, grid: grid.slice(0, MAX_GRID), nextChange: nextChange,
      full: kind === 'next' && free.length === 0 && slots.some(s => s.status === 'occupied')
    };
  }

  /** Serviço de referência = o de menor duração (um horário livre para ele é livre para pelo menos um serviço ativo) + se as durações diferem. */
  function servicesInfo_(userId) {
    const services = Rules.services(userId, false) || [];
    let best = null;
    const durations = new Set();
    for (const s of services) { if (s.duration) { durations.add(s.duration); if (!best || s.duration < best.duration) best = s; } }
    return { service: best || services[0] || null, mixed: durations.size > 1, count: services.length };
  }

  function nextOpening_(userId, today, serviceId) {
    for (let i = 1; i <= 7; i++) {
      const date = Utils.addDays(today, i);
      let timeline;
      try { timeline = Availability.computeDayTimeline(userId, date, false, serviceId); } catch (_) { continue; }
      if (timeline && timeline.slots && timeline.slots.length) return { date: date, time: timeline.slots[0].time, weekday: Utils.getWeekday(date), days_ahead: i };
    }
    return null;
  }

  function build_(user, today, nowMin) {
    const config = parse_(user.tv_config_json);
    const info = servicesInfo_(user.user_id), service = info.service;
    const timeline = service
      ? Availability.computeDayTimeline(user.user_id, today, false, service.id)
      : { slots: [], isClosed: true, closedReason: 'Cadastre ao menos um serviço para exibir horários.' };
    const rows = DB.readColumns('APPOINTMENTS', ['user_id', 'customer_name', 'appointment_date', 'start_time', 'end_time', 'status', 'service_name']);
    const pending = [];
    for (const r of rows) {
      if (r.user_id !== user.user_id || r.appointment_date !== today || !['scheduled', 'confirmed'].includes(r.status)) continue;
      const startMin = Utils.timeToMinutes(r.start_time);
      if (startMin === null) continue;
      const endRaw = Utils.timeToMinutes(r.end_time);
      pending.push({ startMin: startMin, endMin: endRaw === null || endRaw <= startMin ? startMin + 1 : endRaw, start: r.start_time, end: r.end_time, status: r.status, name: r.customer_name, service: r.service_name });
    }
    const c = classify_({ nowMin: nowMin, timeline: timeline, pending: pending });
    // Reserva cuja janela contém o horário atual = "horário atual na agenda" (não afirma que o atendimento começou). As demais são futuras.
    const current = c.pending.length && c.pending[0].startMin <= nowMin ? c.pending[0] : null;
    const rest = current ? c.pending.slice(1) : c.pending, first = rest[0];
    const person = a => ({ start_time: a.start, end_time: a.end, status: a.status, name: displayName_(a.name, config.name_format), service: config.show_service ? text_(a.service, 60) : '' });
    const opening = c.kind === 'closed' && (c.reason === 'ended' || c.reason === 'day_off') && service ? nextOpening_(user.user_id, today, service.id) : null;
    const payload = {
      v: 1,
      date: today,
      establishment: {
        name: config.show_professional ? text_(user.name, 80) : '',
        subtitle: config.show_professional ? text_(user.specialty, 60) : '',
        logo_url: config.show_logo ? String(user.photo_url || '') : ''
      },
      display: { next: config.show_next, qr: config.show_qr, queue: config.show_queue, free: config.show_free, countdown: config.show_countdown, service: config.show_service, sound: config.sound },
      welcome: config.show_welcome ? config.welcome_text : '',
      messages: visibleMessages_(config, today),
      state: { kind: c.kind, reason: !service ? 'no_services' : c.reason, message: c.kind === 'closed' && c.reason === 'day_off' ? text_(timeline.closedReason, 120) : '', returns_at: c.returnsAt, opens_at: c.opensAt, next_opening: opening },
      current: config.show_next && current ? person(current) : null,
      next: config.show_next && first ? person(first) : null,
      queue: config.show_queue ? (config.show_next ? rest.slice(1) : rest).slice(0, MAX_QUEUE).map(a => ({ start_time: a.start, status: a.status, name: displayName_(a.name, config.name_format) })) : [],
      reference: { duration: service && service.duration ? service.duration : null, mixed: info.mixed },
      public_url: config.show_qr ? Utils.buildPublicUrl(user.slug) : '', // somente a página pública de agendamento: nunca a chave da TV
      sync: c.kind === 'closed' ? SYNC_POLICY_CLOSED : SYNC_POLICY,
      grid: config.show_free ? c.grid : [],
      free_count: config.show_free ? c.free.length : 0,
      full: c.full,
      next_change_time: c.nextChange
    };
    payload.version = Security.digest(JSON.stringify(payload)).slice(0, 12);
    return payload;
  }

  /** Endpoint de leitura da TV. Uma consulta consolidada por sincronização; payload em cache por minuto + versão da agenda/configuração. */
  function dashboard(slug, tvKey, knownVersion) {
    // Caminho quente: autorização em cache curto + revisões (1 getAll) + snapshot em cache = nenhuma leitura de planilha.
    const grant = Users.tvGrant(slug, tvKey);
    Security.limit('tv_poll', grant.user_id, POLL_LIMIT.count, POLL_LIMIT.seconds, POLL_LIMIT.budget);
    const tz = Utils.getTimezone(), today = Utils.todayStr(tz), hhmm = Utils.nowTimeStr(tz);
    const rev = AppCache.tvRevisions(grant.user_id);
    const key = AppCache.keys.tvBoard(grant.user_id, rev.schedule, rev.settings, today, hhmm);
    let payload = AppCache.get(key), cached = !!payload;
    if (!payload) {
      const user = Users.findById(grant.user_id);
      if (!user || user.status !== 'active' || !user.tv_key_hash) Utils.throwError('Chave do Modo TV inválida.', 'FORBIDDEN');
      payload = build_(user, today, Utils.timeToMinutes(hhmm));
      AppCache.put(key, payload, CACHE_TTL);
    }
    const server = { now_ms: Date.now(), date: today, time: hhmm, utc_offset_min: offsetMinutes_(tz), cached: cached };
    if (knownVersion && knownVersion === payload.version) return { unchanged: true, version: payload.version, server: server };
    return Object.assign({}, payload, { server: server });
  }

  function offsetMinutes_(tz) {
    try {
      const z = Utilities.formatDate(new Date(), tz, 'Z'), sign = z.charAt(0) === '-' ? -1 : 1;
      return sign * (Number(z.slice(1, 3)) * 60 + Number(z.slice(3, 5)));
    } catch (_) { return 0; }
  }

  /** Configurações atuais para a tela de edição do profissional (já autenticado). */
  function settingsFor(user) { return parse_(user.tv_config_json); }

  /** Valida e grava (somente a própria conta). Devolve a configuração normalizada. */
  function saveSettings(token, input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) Utils.throwError('Configuração da TV inválida.', 'INVALID_INPUT');
    const initial = Auth.requireProfessional(token);
    Security.limit('tv_settings', initial.user_id, 30, 3600, 2000);
    const config = normalize_(input, true);
    const lock = LockService.getScriptLock();
    if (!lock.tryLock(10000)) Utils.throwError('Sistema ocupado.', 'BUSY');
    try {
      const user = Auth.requireProfessional(token);
      if (!DB.updateRowByKey('USERS', 'user_id', user.user_id, { tv_config_json: JSON.stringify(config) })) Utils.throwError('Conta não encontrada.', 'NOT_FOUND');
      AppCache.remove(AppCache.keys.userById(user.user_id));
      AppCache.bumpTvVersion(user.user_id);
      return config;
    } finally { lock.releaseLock(); }
  }

  return { DEFAULTS: DEFAULTS, normalize: input => normalize_(input || {}, false), settingsFor: settingsFor, saveSettings: saveSettings, dashboard: dashboard, classify: classify_, displayName: displayName_ };
})();
