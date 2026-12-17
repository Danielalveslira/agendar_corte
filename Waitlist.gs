/**
 * Waitlist.gs — lista de espera inteligente.
 *
 * A lista de espera NÃO é agendamento: não bloqueia horário, não dá direito exclusivo à vaga e nunca reserva sozinha. Ela só guarda o
 * interesse do cliente e, quando uma vaga compatível realmente surge, enfileira um aviso pelo mesmo caminho dos demais e-mails
 * (NOTIFICATION_QUEUE + worker). A reserva continua sendo a operação normal (Appointments.createAppointment), que valida tudo de novo
 * e decide a concorrência: quem confirmar primeiro e for elegível leva o horário.
 *
 * Detecção de vagas (sem depender do navegador e sem bloquear cancelamento/remarcação):
 *   cancelamento/remarcação persistidos ──► diário `waitlist_journal` gravado na MESMA escrita da linha do atendimento
 *   worker de notificações ──► drain(): lê os diários, acha solicitações ativas compatíveis, confere a vaga com o mecanismo oficial
 *                              de disponibilidade e enfileira avisos deduplicados ──► só então esvazia o diário.
 * Falha entre os dois passos é repetida com segurança (dedupe por event_key). Nada aqui envia e-mail ou usa IA.
 */
const Waitlist = (() => {
  const SHEET = 'WAITLIST';
  const JOURNAL_MAX_ENTRIES = 6;
  const DRAIN_MAX_ENTRIES = 40;
  const JOURNAL_MAX_AGE_MINUTES = 24 * 60;
  const CLOSED_VIEW_LIMIT = 10;
  const PAGE_SIZES = [20, 50];
  const REQUEST_ID = /^[a-zA-Z0-9_-]{16,80}$/;

  const isOpen_ = (row, today) => row.status === 'active' && String(row.date_end) >= today;
  const statusOf_ = (row, today) => (row.status === 'active' && String(row.date_end) < today ? 'expired' : row.status);
  const daysBetween_ = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000);
  const byAdhesion_ = (a, b) => String(a.created_at).localeCompare(String(b.created_at)) || String(a.id).localeCompare(String(b.id));

  /** O que o cliente vê da própria solicitação: nada de IDs internos de cliente ou de operação. */
  function clientView_(row, today, pro) {
    return { id: row.id, professional: pro ? { name: pro.name, slug: pro.slug } : null, service_id: row.service_id, service_name: row.service_name,
      date_start: row.date_start, date_end: row.date_end, period: row.period, period_label: Engagement.PERIOD_LABELS[row.period] || '', status: statusOf_(row, today),
      notices: Number(row.notify_count) || 0, created_at: row.created_at, closed_reason: row.closed_reason || '' };
  }

  /** Valida janela de interesse no fuso do sistema (nunca no relógio do navegador): hoje..max, até `horizon_days` dias, dentro da agenda real. */
  function window_(startInput, endInput, proId, cfg) {
    const today = Utils.todayStr();
    const start = Validation.validateDateStr(startInput, 'Data');
    const end = endInput ? Validation.validateDateStr(endInput, 'Data final') : start;
    if (start < today) Utils.throwError('Escolha uma data a partir de hoje.', 'INVALID_DATE');
    if (end < start) Utils.throwError('A data final deve ser igual ou posterior à inicial.', 'INVALID_DATE');
    const maxDate = Utils.addDays(today, Rules.config(proId, false).max_advance_days);
    if (end > maxDate) Utils.throwError('Fora da janela de agendamento deste profissional.', 'INVALID_DATE');
    if (daysBetween_(start, end) + 1 > cfg.horizon_days) Utils.throwError('Escolha um intervalo de até ' + cfg.horizon_days + ' dias.', 'INVALID_DATE');
    return { start, end, today };
  }
  const overlaps_ = (a, b) => a.date_start <= b.date_end && b.date_start <= a.date_end;

  /* ---------------------------------------------------------------- cliente */

  function create(token, payload) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) Utils.throwError('Dados inválidos.', 'INVALID_INPUT');
    const requestId = Engagement.requestId_(payload.request_id);
    const period = Engagement.validPeriod(payload.period);
    if (!period) Utils.throwError('Escolha o período desejado.', 'INVALID_INPUT');
    if (typeof payload.slug !== 'string' || !payload.slug) Utils.throwError('Profissional inválido.', 'INVALID_INPUT');
    return Engagement.withLock_(() => {
      const user = Auth.requireAuth(token);
      if (user.role !== 'client') Utils.throwError('A lista de espera é exclusiva para clientes.', 'FORBIDDEN');
      Engagement.requireFeature_('waitlist');
      Security.limit('waitlist_create', user.user_id, 8, 3600, 40);
      const cfg = Engagement.config().waitlist;
      const rows = DB.readWhere(SHEET, ['client_user_id'], row => row.client_user_id === user.user_id);   // leitura seletiva: só as linhas do próprio cliente
      const today = Utils.todayStr();
      const replay = rows.find(row => row.request_id === requestId);
      if (replay) {      // mesmo request_id com outro conteúdo não é reenvio: recusa, como nos agendamentos
        let same = false;
        try { same = Availability.resolveProfessional(payload.slug).user_id === replay.user_id && String(payload.service_id || '') === replay.service_id && period === replay.period; } catch (_) { same = false; }
        if (!same) Utils.throwError('Este identificador de operação já foi usado em outra solicitação.', 'REQUEST_USED');
        return { created: true, replayed: true, request: clientView_(replay, today, Users.findById(replay.user_id)) };
      }
      const pro = Availability.resolveProfessional(payload.slug);
      if (payload.origin_slug && !Users.colleagues(Availability.resolveProfessional(payload.origin_slug)).some(item => item.user_id === pro.user_id)) Utils.throwError('Profissional não pertence mais ao estabelecimento.', 'FORBIDDEN');
      const fresh = Users.findById(pro.user_id, true);
      if (!Users.isPublicProfessional(fresh)) Utils.throwError('Profissional indisponível.', 'NOT_FOUND');
      const service = Rules.service(pro.user_id, payload.service_id, true);
      const win = window_(payload.date_start || payload.date, payload.date_end, pro.user_id, cfg);
      const open = rows.filter(row => isOpen_(row, today));
      const candidate = { date_start: win.start, date_end: win.end };
      if (open.some(row => row.user_id === pro.user_id && row.service_id === service.id && row.period === period && overlaps_(row, candidate))) {
        Utils.throwError('Você já está na lista de espera para este período. Atualize a solicitação existente.', 'WAITLIST_EXISTS');
      }
      if (open.length >= cfg.max_active_per_client) Utils.throwError('Você atingiu o limite de ' + cfg.max_active_per_client + ' listas de espera ativas. Saia de uma delas para entrar em outra.', 'WAITLIST_LIMIT');
      // Já existe vaga compatível agora: mostrar a reserva em vez de criar espera desnecessária (sem prometer que seguirá livre).
      const days = Availability.range(pro.user_id, service.id, win.start, win.end).days;
      for (const day of days) {
        const slot = day.slots.find(item => Engagement.matchesPeriod(period, item.time));
        if (slot) return { created: false, available: { date: day.date, time: slot.time } };
      }
      const now = Utils.nowIso();
      const row = { id: Utils.generateId('wl'), client_user_id: user.user_id, user_id: pro.user_id, service_id: service.id, service_name: service.name, date_start: win.start, date_end: win.end,
        period, status: 'active', created_at: now, updated_at: now, last_notified_at: '', notify_count: '0', closed_reason: '', closed_at: '', fulfilled_appointment_id: '', fulfilled_after_notice: '', request_id: requestId };
      DB.appendRows(SHEET, [row]);
      SpreadsheetApp.flush();
      Security.audit('waitlist_created', row.id);
      return { created: true, replayed: false, request: clientView_(row, today, fresh) };
    });
  }

  function ownOpen_(rows, userId, id) {
    const found = rows.find(row => row.id === id && row.client_user_id === userId);
    return found || null;
  }
  /** Atualização validada de período/datas. Profissional e serviço não mudam: para outro escopo, sair da lista e entrar de novo. */
  function update(token, id, payload) {
    const cleanId = Validation.requireString(id, 'solicitação', 3, 80);
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) Utils.throwError('Dados inválidos.', 'INVALID_INPUT');
    const period = Engagement.validPeriod(payload.period);
    if (!period) Utils.throwError('Escolha o período desejado.', 'INVALID_INPUT');
    return Engagement.withLock_(() => {
      const user = Auth.requireAuth(token);
      Engagement.requireFeature_('waitlist');
      Security.limit('waitlist_edit', user.user_id, 30, 3600, 150);
      const today = Utils.todayStr();
      const rows = DB.readWhere(SHEET, ['client_user_id'], row => row.client_user_id === user.user_id);
      const row = ownOpen_(rows, user.user_id, cleanId);
      if (!row) Utils.throwError('Solicitação não encontrada.', 'NOT_FOUND');
      if (!isOpen_(row, today)) Utils.throwError('Esta solicitação não está mais ativa.', 'INVALID_STATUS');
      const cfg = Engagement.config().waitlist;
      let start = row.date_start, end = row.date_end;
      if (payload.date_start || payload.date || payload.date_end) { const win = window_(payload.date_start || payload.date || row.date_start, payload.date_end || '', row.user_id, cfg); start = win.start; end = win.end; }
      const candidate = { date_start: start, date_end: end };
      if (rows.some(other => other.id !== row.id && other.client_user_id === user.user_id && isOpen_(other, today) && other.user_id === row.user_id && other.service_id === row.service_id && other.period === period && overlaps_(other, candidate))) {
        Utils.throwError('Você já está na lista de espera para este período.', 'WAITLIST_EXISTS');
      }
      const updated = DB.updateRowByKey(SHEET, 'id', row.id, { date_start: start, date_end: end, period, updated_at: Utils.nowIso() });
      SpreadsheetApp.flush();
      return { request: clientView_(updated, today, Users.findById(updated.user_id)) };
    });
  }
  /** Idempotente: cancelar de novo uma solicitação já cancelada devolve o mesmo resultado. Permitido mesmo com o módulo desligado. */
  function cancel(token, id) {
    const cleanId = Validation.requireString(id, 'solicitação', 3, 80);
    return Engagement.withLock_(() => {
      const user = Auth.requireAuth(token);
      Security.limit('waitlist_edit', user.user_id, 30, 3600, 150);
      const row = ownOpen_(DB.readWhere(SHEET, ['client_user_id'], item => item.client_user_id === user.user_id), user.user_id, cleanId);
      if (!row) Utils.throwError('Solicitação não encontrada.', 'NOT_FOUND');
      const today = Utils.todayStr();
      if (row.status === 'active') {
        const now = Utils.nowIso();
        const updated = DB.updateRowByKey(SHEET, 'id', row.id, { status: 'cancelled', closed_reason: 'client_cancelled', closed_at: now, updated_at: now });
        SpreadsheetApp.flush();
        Security.audit('waitlist_cancelled', row.id);
        return { request: clientView_(updated, today, Users.findById(updated.user_id)) };
      }
      return { request: clientView_(row, today, Users.findById(row.user_id)) };
    });
  }
  /** Minhas solicitações: abertas primeiro (por data), depois as últimas encerradas. Somente leitura. */
  function mine(token) {
    const user = Auth.requireAuth(token);
    const today = Utils.todayStr();
    const rows = DB.readWhere(SHEET, ['client_user_id'], row => row.client_user_id === user.user_id);
    const open = rows.filter(row => isOpen_(row, today)).sort((a, b) => String(a.date_start).localeCompare(String(b.date_start)) || byAdhesion_(a, b));
    const closed = rows.filter(row => !isOpen_(row, today)).sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at))).slice(0, CLOSED_VIEW_LIMIT);
    const pros = new Map();
    const pro = id => { if (!pros.has(id)) pros.set(id, Users.findById(id)); return pros.get(id); };
    return { features: Engagement.features(), max_active: Engagement.config().waitlist.max_active_per_client,
      active: open.map(row => clientView_(row, today, pro(row.user_id))), recent: closed.map(row => clientView_(row, today, pro(row.user_id))) };
  }

  /* ---------------------------------------------------------------- ciclo de vida do atendimento (sem lock próprio, nunca lançam) */

  /** Cliente reservou (ou remarcou para) um horário compatível: encerra a solicitação correspondente. Chamar com o lock do agendamento retido. */
  function onBooked(clientId, apt) {
    try {
      if (!clientId || !apt || !Engagement.waitlistOn()) return;
      // Roda em TODA reserva com o módulo ligado: só as colunas de filtro são lidas e, das linhas, apenas as do próprio cliente ainda ativas.
      const matches = DB.readWhere(SHEET, ['client_user_id', 'status'], row => row.client_user_id === clientId && row.status === 'active').filter(row => row.user_id === apt.user_id && row.service_id === apt.service_id &&
        String(row.date_start) <= apt.appointment_date && apt.appointment_date <= String(row.date_end) && Engagement.matchesPeriod(row.period, apt.start_time));
      const now = Utils.nowIso();
      for (const row of matches) {
        DB.updateRowByKey(SHEET, 'id', row.id, { status: 'fulfilled', closed_reason: 'booked', closed_at: now, updated_at: now, fulfilled_appointment_id: apt.appointment_id,
          fulfilled_after_notice: Number(row.notify_count) > 0 ? 'true' : 'false' });
      }
      if (matches.length) SpreadsheetApp.flush();
    } catch (error) {
      console.warn(JSON.stringify({ event: 'waitlist_on_booked_failed', error_type: error && error.name || 'Error' }));
    }
  }

  function parseJournal_(text) {
    if (!text) return { entries: [], valid: true };
    try {
      const list = JSON.parse(text);
      return Array.isArray(list) ? { entries: list.filter(item => item && typeof item === 'object' && item.k && item.u && item.d && item.s && item.e), valid: true } : { entries: [], valid: false };
    } catch (_) { return { entries: [], valid: false }; }
  }
  /**
   * Calcula a alteração da coluna waitlist_journal que acompanha a escrita do atendimento (NÃO escreve). Só para cancelamento e
   * remarcação cujo intervalo liberado ainda está no futuro; módulo desligado ou erro => {} (a operação nunca falha por causa disto).
   */
  function recordRelease(before, kind, ctx) {
    try {
      if (!before || !before.appointment_id || !before.user_id || ['cancelled', 'rescheduled'].indexOf(kind) === -1) return {};
      if (!Engagement.waitlistOn()) return {};
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(before.appointment_date || ''))) return {};
      if (Rules.minutesUntil(before.appointment_date, before.end_time) <= 0) return {};
      const revision = String((ctx && ctx.revision) || '');
      if (!revision) return {};
      const entry = { k: 'rel:' + before.appointment_id + ':' + kind + ':' + revision, t: kind, u: before.user_id, d: before.appointment_date, s: before.start_time, e: before.end_time, at: (ctx && ctx.at) || Utils.nowIso() };
      const journal = parseJournal_(before.waitlist_journal);
      if (journal.entries.some(item => item.k === entry.k)) return {};
      journal.entries.push(entry);
      return { waitlist_journal: JSON.stringify(journal.entries.slice(-JOURNAL_MAX_ENTRIES)) };
    } catch (error) {
      console.warn(JSON.stringify({ event: 'waitlist_intent_failed', error_type: error && error.name || 'Error' }));
      return {};
    }
  }

  /* ---------------------------------------------------------------- processamento das vagas liberadas */

  function clientsWithActiveBooking_(today) {
    const set = new Set();
    DB.readColumns('APPOINTMENTS', ['client_user_id', 'status', 'appointment_date', 'end_time']).forEach(row => {
      if (['scheduled', 'confirmed'].indexOf(row.status) !== -1 && row.client_user_id && String(row.appointment_date) >= today && Rules.minutesUntil(row.appointment_date, row.end_time) > 0) set.add(row.client_user_id);
    });
    return set;
  }
  /** Primeiro horário LIVRE agora (mecanismo oficial) que intersecta o intervalo liberado, atende a duração do serviço e o período pedido. */
  function freeSlotFor_(cache, entry, wait) {
    const key = wait.user_id + '|' + entry.d + '|' + wait.service_id;
    if (!cache.has(key)) {
      let timeline = null;
      try { timeline = Availability.computeDayTimeline(wait.user_id, entry.d, true, wait.service_id); } catch (_) { timeline = null; }
      cache.set(key, timeline);
    }
    const timeline = cache.get(key);
    if (!timeline || timeline.isClosed) return null;
    const from = Utils.timeToMinutes(entry.s), to = Utils.timeToMinutes(entry.e);
    return timeline.slots.find(slot => slot.status === 'available' && Utils.timeToMinutes(slot.time) < to && Utils.timeToMinutes(slot.endTime) > from && Engagement.matchesPeriod(wait.period, slot.time)) || null;
  }

  /** Mapa liberação (chave do diário) → solicitações que já têm aviso gravado. A chave do evento é engage:waitlist:<solicitação>:<liberação>:<HH:MM>. */
  function noticedByRelease_(needed) {
    const map = new Map();
    if (!needed) return map;
    DB.readColumns(NotificationQueue.SHEET, ['event_key']).forEach(row => {
      const key = String(row.event_key || '');
      if (key.indexOf('engage:waitlist:') !== 0) return;
      const rest = key.slice(16), cut = rest.indexOf(':');
      if (cut < 1) return;
      const release = rest.slice(cut + 1).replace(/:\d{2}:\d{2}$/, '');
      if (!map.has(release)) map.set(release, new Set());
      map.get(release).add(rest.slice(0, cut));
    });
    return map;
  }

  /** Chamar com o lock da fila retido (NotificationQueue.locked). Idempotente: repetir não duplica avisos nem apaga diários não processados. */
  function drainLocked_() {
    const report = { entries: 0, candidates: 0, queued: 0, deduped: 0, dropped: 0, invalid: 0 };
    const column = DB.readColumns('APPOINTMENTS', ['appointment_id', 'waitlist_journal']).filter(cell => cell.waitlist_journal);
    if (!column.length) return report;
    const work = [], invalidCells = [];
    for (const cell of column) {
      const journal = parseJournal_(cell.waitlist_journal);
      if (!journal.valid) { report.invalid++; invalidCells.push(cell.appointment_id); continue; }
      for (const entry of journal.entries) { if (work.length < DRAIN_MAX_ENTRIES) work.push({ id: cell.appointment_id, entry }); }
      if (work.length >= DRAIN_MAX_ENTRIES) break;
    }
    const cfg = Engagement.config().waitlist;
    const today = Utils.todayStr(), now = Utils.nowIso();
    const waits = cfg.enabled && work.length ? DB.readAll(SHEET).filter(row => isOpen_(row, today)) : [];
    const byProfessional = new Map(), waitById = new Map();     // índices montados uma vez por ciclo (evita varrer todas as solicitações por liberação)
    waits.forEach(row => { waitById.set(row.id, row); if (!byProfessional.has(row.user_id)) byProfessional.set(row.user_id, []); byProfessional.get(row.user_id).push(row); });
    const busy = waits.length ? clientsWithActiveBooking_(today) : new Set();
    const cache = new Map(), rows = [], proCache = new Map();
    // Avisos já gravados para cada liberação (uma nova tentativa após falha parcial não pode abrir outro lote por causa do cooldown).
    const noticed = noticedByRelease_(work.length && waits.length);
    const healed = [], notifiedNow = new Set();     // notifiedNow: o cooldown vale também entre liberações do MESMO ciclo (os contadores só são gravados no fim)
    const proOf = id => { if (!proCache.has(id)) proCache.set(id, Users.findById(id, true)); return proCache.get(id); };
    for (const item of work) {
      const entry = item.entry;
      report.entries++;
      if (!cfg.enabled || NotificationQueue.minutesBetween(entry.at || now, now) > JOURNAL_MAX_AGE_MINUTES || Rules.minutesUntil(entry.d, entry.e) <= 0) { report.dropped++; continue; }
      const candidates = (byProfessional.get(entry.u) || []).filter(row => String(row.date_start) <= entry.d && entry.d <= String(row.date_end)).sort(byAdhesion_);
      if (!candidates.length) continue;
      const pro = proOf(entry.u);
      if (!pro || !Users.isPublicProfessional(pro)) { report.dropped++; continue; }
      const already = noticed.get(entry.k) || new Set();
      let picked = 0;
      for (const wait of candidates) {
        if (already.has(wait.id)) {
          picked++; notifiedNow.add(wait.id);
          if (!wait.last_notified_at || String(wait.last_notified_at) < String(entry.at || '')) healed.push(wait.id);   // aviso gravado, contador perdido na falha anterior
          continue;
        }
        if (picked >= cfg.batch_per_release) break;
        if (busy.has(wait.client_user_id) || notifiedNow.has(wait.id)) continue;
        if ((Number(wait.notify_count) || 0) >= cfg.max_notices_per_request) continue;
        if (wait.last_notified_at && NotificationQueue.minutesBetween(wait.last_notified_at, now) < cfg.cooldown_minutes) continue;
        const slot = freeSlotFor_(cache, entry, wait);
        if (!slot) continue;
        const built = Notifications.engagementRow('waitlist_slot', wait.client_user_id, 'waitlist:' + wait.id + ':' + entry.k + ':' + slot.time,
          { w: wait.id, u: wait.user_id, d: entry.d, s: slot.time, e: slot.endTime, n: wait.service_name || '', sv: wait.service_id }, entry.d + 'T' + slot.time + ':00');
        if (!built) continue;     // módulo de notificações/tipo desligado ou anterior à ativação: o evento é consumido, nunca retroativo
        picked++; report.candidates++; notifiedNow.add(wait.id);
        rows.push({ row: built, waitId: wait.id });
      }
    }
    const stored = NotificationQueue.materialize(rows.map(item => item.row));
    report.queued = stored.created; report.deduped = stored.deduped;
    const freshKeys = new Set(stored.rows.map(row => row.event_key));
    // Um único incremento por solicitação (avisos novos + contadores recuperados), a partir do contador lido no início do ciclo.
    const increments = new Map();
    rows.forEach(item => { if (freshKeys.has(item.row.event_key)) increments.set(item.waitId, (increments.get(item.waitId) || 0) + 1); });
    healed.forEach(id => { if (!increments.has(id)) increments.set(id, 1); });
    increments.forEach((count, id) => {
      const wait = waitById.get(id);
      DB.updateRowByKey(SHEET, 'id', id, { last_notified_at: now, notify_count: String((Number(wait && wait.notify_count) || 0) + count), updated_at: now });
    });
    // Só depois de a fila estar gravada o diário é esvaziado.
    const done = new Map();
    work.forEach(item => { const list = done.get(item.id) || []; list.push(item.entry.k); done.set(item.id, list); });
    for (const [appointmentId, keys] of done.entries()) {
      const apt = DB.readByKey('APPOINTMENTS', 'appointment_id', appointmentId);
      if (!apt) continue;
      const remaining = parseJournal_(apt.waitlist_journal).entries.filter(entry => keys.indexOf(entry.k) === -1);
      DB.updateRowByKey('APPOINTMENTS', 'appointment_id', appointmentId, { waitlist_journal: remaining.length ? JSON.stringify(remaining) : '' });
    }
    invalidCells.forEach(id => DB.updateRowByKey('APPOINTMENTS', 'appointment_id', id, { waitlist_journal: '' }));
    if (done.size || invalidCells.length || rows.length) SpreadsheetApp.flush();
    return report;
  }
  function drain() {
    const out = NotificationQueue.locked(10000, drainLocked_);
    return out.locked ? out.value : { skipped: 'LOCK_BUSY', entries: 0, candidates: 0, queued: 0, deduped: 0, dropped: 0, invalid: 0 };
  }
  /** Rotina diária: persiste a expiração (a leitura já trata janelas vencidas como expiradas). */
  function expireDue() {
    const today = Utils.todayStr(), now = Utils.nowIso();
    const guarded = NotificationQueue.locked(10000, () => DB.updateRowsWhere(SHEET, row => row.status === 'active' && /^\d{4}-\d{2}-\d{2}$/.test(String(row.date_end)) && String(row.date_end) < today,
      () => ({ status: 'expired', closed_reason: 'window_ended', closed_at: now, updated_at: now })));     // com o lock: um cancelamento simultâneo não é sobrescrito
    return guarded.locked ? guarded.value.length : 0;
  }

  /**
   * Revalidação IMEDIATAMENTE antes do envio (chamada pelo worker). Devolve {reason} para suprimir ou {model} com os dados do e-mail.
   * Aviso entregue nunca garante disponibilidade: a mensagem diz isso e a tela carrega a disponibilidade atual ao abrir.
   */
  function checkNotice(payload, recipient) {
    if (!Engagement.waitlistOn()) return { reason: 'MODULE_DISABLED' };
    const today = Utils.todayStr();
    const wait = DB.readByKey(SHEET, 'id', payload.w);
    if (!wait || wait.client_user_id !== recipient.user_id) return { reason: 'WAITLIST_MISSING' };
    if (!isOpen_(wait, today)) return { reason: 'WAITLIST_INACTIVE' };
    if (!(String(wait.date_start) <= payload.d && payload.d <= String(wait.date_end))) return { reason: 'WAITLIST_INACTIVE' };
    if (Rules.minutesUntil(payload.d, payload.s) <= 0) return { reason: 'EXPIRED' };
    if (clientsWithActiveBooking_(today).has(recipient.user_id)) return { reason: 'CLIENT_HAS_ACTIVE_BOOKING' };
    const pro = Users.findById(wait.user_id, true);
    if (!pro || !Users.isPublicProfessional(pro)) return { reason: 'PROFESSIONAL_UNAVAILABLE' };
    let timeline = null;
    try { timeline = Availability.computeDayTimeline(wait.user_id, payload.d, true, wait.service_id); } catch (_) { return { reason: 'SERVICE_UNAVAILABLE' }; }
    const slot = timeline && !timeline.isClosed ? timeline.slots.find(item => item.time === payload.s && item.status === 'available') : null;
    if (!slot) return { reason: 'SLOT_TAKEN' };
    return { model: { professional_name: pro.name, slug: pro.slug, service_name: wait.service_name, date: payload.d, start: slot.time, end: slot.endTime } };
  }

  /* ---------------------------------------------------------------- profissional (somente o próprio escopo) */

  const noticeCounts_ = userId => {
    let sent = 0, queued = 0;
    DB.readColumns('NOTIFICATION_QUEUE', ['type', 'status', 'event_payload_json']).forEach(row => {
      if (row.type !== 'waitlist_slot_available') return;
      let payload = null;
      try { payload = JSON.parse(row.event_payload_json || '{}'); } catch (_) { payload = null; }
      if (!payload || payload.u !== userId) return;
      queued++;
      if (row.status === 'sent') sent++;
    });
    return { generated: queued, sent };
  };

  function forProfessional(token, filters) {
    const user = Auth.requireProfessional(token);
    const f = filters && typeof filters === 'object' && !Array.isArray(filters) ? filters : {};
    const enabled = Engagement.waitlistOn();
    const today = Utils.todayStr();
    const own = DB.readAll(SHEET).filter(row => row.user_id === user.user_id);
    const open = own.filter(row => isOpen_(row, today));
    const size = PAGE_SIZES.indexOf(Number(f.limit)) !== -1 ? Number(f.limit) : 20;
    const mode = ['active', 'fulfilled', 'all'].indexOf(f.status) !== -1 ? f.status : 'active';
    const listed = (mode === 'active' ? open : mode === 'fulfilled' ? own.filter(row => row.status === 'fulfilled') : own)
      .sort((a, b) => String(a.date_start).localeCompare(String(b.date_start)) || byAdhesion_(a, b));
    const total = listed.length, pages = Math.max(1, Math.ceil(total / size)), page = Math.min(pages, Math.max(1, Math.floor(Number(f.page)) || 1));
    const slice = listed.slice((page - 1) * size, page * size);
    const names = new Map(DB.readColumns('USERS', ['user_id', 'name']).map(row => [row.user_id, row.name]));
    // Oportunidades reais: solicitações abertas para as quais JÁ existe horário livre hoje (por exemplo, cliente com reserva ativa ou aviso ainda não enviado).
    const opportunities = new Set();
    if (enabled) {
      const byService = new Map();
      open.slice(0, 100).forEach(row => { const list = byService.get(row.service_id) || []; list.push(row); byService.set(row.service_id, list); });
      for (const [serviceId, list] of byService.entries()) {
        let days = [];
        try { days = Availability.range(user.user_id, serviceId, list.reduce((min, row) => (row.date_start < min ? row.date_start : min), list[0].date_start), list.reduce((max, row) => (row.date_end > max ? row.date_end : max), list[0].date_end)).days; } catch (_) { days = []; }
        list.forEach(row => { if (days.some(day => day.date >= row.date_start && day.date <= row.date_end && day.slots.some(slot => Engagement.matchesPeriod(row.period, slot.time)))) opportunities.add(row.id); });
      }
    }
    const periods = { morning: 0, afternoon: 0, evening: 0, any: 0 };
    open.forEach(row => { periods[row.period] = (periods[row.period] || 0) + 1; });
    const fulfilled30 = own.filter(row => row.status === 'fulfilled' && String(row.closed_at).slice(0, 10) >= Utils.addDays(today, -30));
    return { enabled, summary: { active: open.length, periods, opportunities: opportunities.size, fulfilled_30d: fulfilled30.length, fulfilled_after_notice_30d: fulfilled30.filter(row => row.fulfilled_after_notice === 'true').length,
        notices: enabled ? noticeCounts_(user.user_id) : { generated: 0, sent: 0 } },
      items: slice.map(row => ({ id: row.id, client_name: names.get(row.client_user_id) || 'Cliente', service_name: row.service_name, date_start: row.date_start, date_end: row.date_end, period: row.period,
        period_label: Engagement.PERIOD_LABELS[row.period] || '', status: statusOf_(row, today), notices: Number(row.notify_count) || 0, opportunity: opportunities.has(row.id) })),
      page, pages, total, status: mode };
  }

  /* ---------------------------------------------------------------- superadmin (agregados e Central Individual) */

  function adminSummary(startDate) {
    const today = Utils.todayStr();
    const rows = DB.readAll(SHEET);
    const since = startDate || Utils.addDays(today, -30);
    const inWindow = rows.filter(row => String(row.created_at).slice(0, 10) >= since);
    const queue = { generated: 0, sent: 0, failed: 0, suppressed: 0 };
    DB.readColumns('NOTIFICATION_QUEUE', ['type', 'status', 'event_at']).forEach(row => {
      if (row.type !== 'waitlist_slot_available' || String(row.event_at).slice(0, 10) < since) return;
      queue.generated++;
      if (row.status === 'sent') queue.sent++;
      else if (row.status === 'failed' || row.status === 'uncertain') queue.failed++;
      else if (row.status === 'suppressed') queue.suppressed++;
    });
    const pending = DB.readColumns('APPOINTMENTS', ['waitlist_journal']).filter(row => row.waitlist_journal).length;
    return { period_start: since, requests_created: inWindow.length, active: rows.filter(row => isOpen_(row, today)).length, fulfilled: inWindow.filter(row => row.status === 'fulfilled').length,
      fulfilled_after_notice: inWindow.filter(row => row.status === 'fulfilled' && row.fulfilled_after_notice === 'true').length, cancelled: inWindow.filter(row => row.status === 'cancelled').length,
      notices: queue, pending_releases: pending };
  }
  /** Central Individual: cliente => suas solicitações; profissional => contagem do próprio escopo. Sem e-mail/telefone de ninguém. */
  function forUser(userId) {
    const today = Utils.todayStr();
    const rows = DB.readAll(SHEET);
    const mineRows = rows.filter(row => row.client_user_id === userId).sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))).slice(0, 20);
    const proRows = rows.filter(row => row.user_id === userId);
    return { as_client: mineRows.map(row => clientView_(row, today, Users.findById(row.user_id))), as_professional: { active: proRows.filter(row => isOpen_(row, today)).length, fulfilled: proRows.filter(row => row.status === 'fulfilled').length } };
  }

  return { create, update, cancel, mine, onBooked, recordRelease, drain, expireDue, checkNotice, forProfessional, adminSummary, forUser, REQUEST_ID };
})();
