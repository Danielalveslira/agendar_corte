/**
 * NotificationQueue.gs — persistência da fila de notificações (aba NOTIFICATION_QUEUE).
 *
 * Responsabilidade única: gravar, reservar (lease), atualizar com verificação de lease e aposentar itens. Não conhece regras
 * de negócio, templates nem provedor de e-mail. Chamadas ao MailApp NUNCA acontecem aqui nem dentro do ScriptLock.
 *
 * Modelo (Google Sheets não tem transação entre escritas separadas):
 *  - A fila é append-only e cronológica. Um cursor (Script Property NOTIF_QUEUE_CURSOR) aponta a primeira linha que ainda pode
 *    conter item aberto; o worker lê só dali em diante. Perder o cursor é seguro: volta-se à linha 2.
 *  - A identidade do evento (event_key) gera um notification_id determinístico: reprocessar a mesma intenção nunca cria 2 itens.
 *  - Estados: pending → processing → sent | retry_wait | failed | uncertain | suppressed.
 *    `phase` distingue 'reserved' (nada foi enviado) de 'sending' (a chamada ao provedor pode ter ocorrido).
 *  - Lease expirada em 'reserved' volta a pending; em 'sending' vira uncertain (nunca reenvio automático).
 */
const NotificationQueue = (() => {
  const SHEET = 'NOTIFICATION_QUEUE';
  const CURSOR_KEY = 'NOTIF_QUEUE_CURSOR';
  const OPEN = ['pending', 'retry_wait', 'processing'];
  const LEASE_MINUTES = 7;               // maior que o limite de execução de 6 min do Apps Script
  const RETENTION_DAYS = 90;
  const MAX_EXPIRED_PER_RESERVE = 60;

  const props_ = () => PropertiesService.getScriptProperties();
  const now_ = () => Utils.nowIso();
  /** Aritmética de relógio sobre strings ISO do fuso do projeto (sem offset): tudo é tratado como relógio de parede. */
  function shift(iso, minutes) {
    const base = Date.parse(String(iso) + 'Z');
    if (!Number.isFinite(base)) return String(iso);
    return new Date(base + Math.round(minutes * 60000)).toISOString().slice(0, 19);
  }
  function minutesBetween(fromIso, toIso) {
    const a = Date.parse(String(fromIso) + 'Z'), b = Date.parse(String(toIso) + 'Z');
    return Number.isFinite(a) && Number.isFinite(b) ? (b - a) / 60000 : 0;
  }

  /** Seção crítica curta. Nunca envolve MailApp. */
  function locked(timeoutMs, handler) {
    const lock = LockService.getScriptLock();
    if (!lock.tryLock(timeoutMs || 8000)) return { locked: false };
    try { return { locked: true, value: handler() }; } finally { lock.releaseLock(); }
  }

  function cursor() {
    const n = Math.floor(Number(props_().getProperty(CURSOR_KEY)));
    return Number.isFinite(n) && n >= 2 ? n : 2;
  }
  function setCursor(row) { props_().setProperty(CURSOR_KEY, String(Math.max(2, Math.floor(Number(row) || 2)))); }
  function lowerCursor(row) { if (row < cursor()) setCursor(row); }

  /** Identidade interna determinística derivada da chave do evento (mesma intenção = mesmo id). */
  function idFor(eventKey) { return 'ntf_' + Security.digest('notification:' + eventKey).slice(0, 24); }

  /** Chamar com o lock já retido. Deduplica por event_key e grava em lote. Devolve {created, deduped, rows}. */
  function materialize(rows) {
    if (!rows.length) return { created: 0, deduped: 0, rows: [] };
    const known = new Set(DB.readColumns(SHEET, ['event_key']).map(row => row.event_key));
    const fresh = [];
    let deduped = 0;
    for (const row of rows) {
      if (known.has(row.event_key)) { deduped++; continue; }
      known.add(row.event_key);
      fresh.push(row);
    }
    if (fresh.length) { DB.appendRows(SHEET, fresh); SpreadsheetApp.flush(); }
    return { created: fresh.length, deduped, rows: fresh };
  }

  function snapshot() { return DB.readRowsFrom(SHEET, cursor()); }

  /** Pontuação: prioridade (cancelamento < remarcação < confirmação < avaliação) com envelhecimento limitado contra starvation. */
  function score(row, nowIso) {
    const age = Math.max(0, minutesBetween(row.scheduled_at || row.created_at || nowIso, nowIso));
    return (Number(row.priority) || 9) * 240 - Math.min(age, 720);
  }

  /**
   * Seção crítica de reserva (com o lock): recupera leases vencidas, encerra itens expirados e reserva até `limit` itens
   * elegíveis. Persiste lease e estado antes de liberar o lock. Devolve {items, recovered, expired, uncertain}.
   */
  function reserve(limit, workerId) {
    const now = now_(), result = { items: [], recovered: 0, expired: 0, uncertain: 0 };
    const rows = snapshot();
    const patchRow = (row, patch) => DB.updateRowAt(SHEET, row._row, 'notification_id', row.notification_id, Object.assign({ updated_at: now }, patch));
    const eligible = [];
    for (const row of rows) {
      if (row.status === 'processing' && row.processing_until && row.processing_until <= now) {
        if (row.phase === 'sending') {
          patchRow(row, { status: 'uncertain', phase: '', lease_id: '', processing_until: '', last_error: 'LEASE_EXPIRED_AFTER_SEND_START' });
          result.uncertain++;
        } else {
          patchRow(row, { status: 'pending', phase: '', lease_id: '', processing_until: '' });
          row.status = 'pending'; row.phase = ''; row.lease_id = ''; row.processing_until = '';
          result.recovered++;
        }
      }
      if (row.status !== 'pending' && row.status !== 'retry_wait') continue;
      if (row.next_attempt_at && row.next_attempt_at > now) continue;
      if (row.expires_at && row.expires_at <= now) {
        if (result.expired < MAX_EXPIRED_PER_RESERVE) {
          patchRow(row, { status: 'suppressed', phase: '', lease_id: '', processing_until: '', last_error: 'EXPIRED' });
          result.expired++;
        }
        continue;
      }
      eligible.push(row);
    }
    eligible.sort((a, b) => score(a, now) - score(b, now) || String(a.created_at).localeCompare(String(b.created_at)) || a._row - b._row);
    const leaseUntil = shift(now, LEASE_MINUTES);
    for (const row of eligible.slice(0, Math.max(0, limit))) {
      const patch = { status: 'processing', phase: 'reserved', lease_id: workerId, processing_until: leaseUntil };
      const res = patchRow(row, patch);
      if (res.status === 'updated') result.items.push(Object.assign({}, row, patch, { updated_at: now }));
    }
    return result;
  }

  /** Atualiza um item reservado SOMENTE se a lease ainda for do chamador e o estado for 'processing'. */
  function updateIfLeased(item, patch) {
    const outcome = locked(8000, () => DB.updateRowAt(SHEET, item._row, 'notification_id', item.notification_id,
      Object.assign({ updated_at: now_() }, patch), current => current.lease_id === item.lease_id && current.status === 'processing'));
    if (!outcome.locked) return { ok: false, reason: 'LOCK_BUSY' };
    return { ok: outcome.value.status === 'updated', reason: outcome.value.status === 'updated' ? '' : (outcome.value.status === 'guard_failed' ? 'LEASE_LOST' : 'MISSING'),
      row: outcome.value.row };
  }
  /** Persistência de resultado com 1 nova tentativa (o envio externo, se houve, não pode ser desfeito). */
  function updateIfLeasedWithRetry(item, patch) {
    let res = updateIfLeased(item, patch);
    if (!res.ok && res.reason === 'LOCK_BUSY') res = updateIfLeased(item, patch);
    return res;
  }

  /** Devolve ao estado pending um item reservado que não chegou a ser processado (sem consumir tentativa). */
  function release(item) {
    return updateIfLeased(item, { status: 'pending', phase: '', lease_id: '', processing_until: '' });
  }

  /** Move o cursor até a primeira linha ainda aberta (ou até depois da última lida). Chamar após ler `rows` a partir do cursor. */
  function advanceCursor(rows) {
    const startedAt = cursor();
    const firstOpen = rows.find(row => OPEN.indexOf(row.status) !== -1);
    const target = firstOpen ? firstOpen._row : (rows.length ? rows[rows.length - 1]._row + 1 : startedAt);
    if (target > startedAt) setCursor(target);
    return Math.max(startedAt, target);
  }

  /**
   * Retenção: remove o bloco inicial de itens terminais com mais de RETENTION_DAYS. Para no primeiro item que não possa sair
   * (a fila é cronológica). Registros de atendimento e avaliações não são tocados. O diário (journal) das intenções já foi
   * esvaziado na materialização e descarta entradas com mais de 30 dias, portanto a limpeza não ressuscita eventos.
   */
  function purge(retentionDays) {
    const days = Number(retentionDays) > 0 ? Number(retentionDays) : RETENTION_DAYS;
    const cutoff = shift(now_(), -days * 1440);
    return locked(10000, () => {
      const rows = DB.readColumns(SHEET, ['status', 'created_at']);
      let count = 0;
      while (count < rows.length && OPEN.indexOf(rows[count].status) === -1 && rows[count].created_at && rows[count].created_at < cutoff) count++;
      if (!count) return { purged: 0 };
      const deleted = DB.deleteRowRange(SHEET, 2, count);
      setCursor(Math.max(2, cursor() - deleted));
      return { purged: deleted };
    });
  }

  /** Contagens para o painel. Leitura sob demanda; "Na fila" = pending + retry_wait + processing, sem dupla contagem. */
  function stats(today) {
    const rows = DB.readColumns(SHEET, ['event_at', 'status', 'phase', 'priority', 'attempts', 'scheduled_at', 'next_attempt_at', 'expires_at', 'lease_id', 'processing_until', 'created_at', 'updated_at', 'sent_at', 'last_error']);
    const out = { total: rows.length, queued: 0, pending: 0, retry_wait: 0, processing: 0, sent_today: 0, sent_total: 0, failed: 0, uncertain: 0, suppressed: 0, oldest_open_at: '', by_error: {} };
    for (const row of rows) {
      if (OPEN.indexOf(row.status) !== -1) {
        out.queued++; out[row.status]++;
        const eligibleAt = row.next_attempt_at || row.scheduled_at || row.created_at;
        if (eligibleAt && (!out.oldest_open_at || eligibleAt < out.oldest_open_at)) out.oldest_open_at = eligibleAt;
      } else if (row.status === 'sent') {
        out.sent_total++;
        if (row.sent_at && row.sent_at.slice(0, 10) === today) out.sent_today++;
      } else if (row.status === 'failed' || row.status === 'uncertain' || row.status === 'suppressed') {
        out[row.status]++;
        if (row.last_error) out.by_error[row.last_error] = (out.by_error[row.last_error] || 0) + 1;
      }
    }
    return out;
  }

  return { SHEET, OPEN, LEASE_MINUTES, RETENTION_DAYS, shift, minutesBetween, locked, cursor, setCursor, lowerCursor, idFor, materialize, snapshot, reserve, updateIfLeased,
    updateIfLeasedWithRetry, release, advanceCursor, purge, stats, score };
})();
