/**
 * Notifications.gs — e-mails transacionais da Agenda de Cortes: regras de evento, elegibilidade, worker e administração.
 *
 * Fluxo (nenhum MailApp dentro de lock de agendamento nem na resposta ao usuário):
 *   transição legítima (Appointments.gs) ──► intenção gravada na MESMA escrita da linha do atendimento (coluna notify_journal)
 *   worker (gatilho único) ──► reconcile: intenção → item NOTIFICATION_QUEUE (idempotente por event_key) → limpa o diário
 *                          ──► reserva (lease) ──► revalida tudo ──► template ──► EmailService (fora de lock) ──► resultado
 *
 * Garantias e limites (ver docs/CONFIGURACAO_NOTIFICACOES.md): a intenção sobrevive a falhas entre a escrita do atendimento
 * e a fila; `sent` = chamada ao MailApp sem exceção (não é entrega); não existe envio exatamente-uma-vez; falha ambígua é
 * `uncertain` e nunca é reenviada automaticamente; há uma janela residual entre a revalidação e a chamada ao provedor.
 */
const Notifications = (() => {
  const CONFIG_KEY = 'NOTIFICATIONS_CONFIG_V1';
  const LAST_RUN_KEY = 'NOTIF_LAST_RUN';
  const LAST_OK_KEY = 'NOTIF_LAST_OK_AT';
  const WORKER_LEASE_KEY = 'NOTIF_WORKER_LEASE';
  const PAUSED_KEY = 'NOTIFICATIONS_PAUSED';
  const HANDLER = 'processarNotificacoesEmail_';

  const BATCH_LIMIT = 15;                 // 10–20 itens por execução
  const RUNTIME_BUDGET_MS = 240000;       // não inicia novos envios depois de 4 min (limite do Apps Script: 6 min)
  const WORKER_LEASE_MS = 390000;
  const MAX_ATTEMPTS = 4;                 // primeira tentativa + 3 retries
  const RETRY_MINUTES = [5, 15, 60];
  const JOURNAL_MAX_ENTRIES = 12;
  const JOURNAL_MAX_AGE_MINUTES = 30 * 1440;
  const RECONCILE_MAX_ENTRIES = 100;
  const SILENT_AFTER_MINUTES = 10;

  const SHORT = ['confirmed', 'rescheduled', 'cancelled', 'review'];
  const EVENTS = {
    confirmed: { type: 'appointment_confirmed', priority: 3, label: 'Confirmação de agendamento', switch: 'Confirmação' },
    rescheduled: { type: 'appointment_rescheduled', priority: 2, label: 'Remarcação', switch: 'Remarcação' },
    cancelled: { type: 'appointment_cancelled', priority: 1, label: 'Cancelamento', switch: 'Cancelamento' },
    review: { type: 'review_requested', priority: 4, label: 'Solicitação de avaliação', switch: 'Solicitação de avaliação' }
  };
  /* E-mails comerciais do profissional (ativação e assinatura). Mesma fila, mesmo worker, mesma cota e mesma idempotência (event_key);
     ficam DESLIGADOS por padrão e só valem para eventos posteriores à ativação do módulo e do tipo (nunca retroativos). */
  const COMMERCIAL = ['pro_welcome', 'pro_approved', 'promo_granted', 'trial_started', 'payment_confirmed'];
  Object.assign(EVENTS, {
    pro_welcome: { type: 'professional_welcome', priority: 5, label: 'Boas-vindas ao profissional', switch: 'Boas-vindas ao profissional' },
    pro_approved: { type: 'professional_approved', priority: 4, label: 'Cadastro aprovado', switch: 'Cadastro aprovado' },
    promo_granted: { type: 'promotion_granted', priority: 4, label: 'Condição promocional concedida', switch: 'Condição promocional concedida' },
    trial_started: { type: 'trial_started', priority: 4, label: 'Período gratuito iniciado', switch: 'Período gratuito iniciado' },
    payment_confirmed: { type: 'subscription_payment_confirmed', priority: 3, label: 'Pagamento de assinatura confirmado', switch: 'Pagamento de assinatura confirmado' }
  });
  /* Avisos de engajamento (lista de espera e fidelidade): mesma fila, worker, cota e idempotência. Desligados por padrão como os comerciais. */
  const ENGAGE = ['waitlist_slot', 'loyalty_reward'];
  Object.assign(EVENTS, {
    waitlist_slot: { type: 'waitlist_slot_available', priority: 3, label: 'Vaga disponível (lista de espera)', switch: 'Vaga disponível (lista de espera)' },
    loyalty_reward: { type: 'loyalty_reward_earned', priority: 4, label: 'Recompensa de fidelidade conquistada', switch: 'Recompensa de fidelidade conquistada' }
  });
  const OPT_IN = COMMERCIAL.concat(ENGAGE);
  const ENGAGE_WINDOW_MINUTES = 3 * 1440;     // aviso de engajamento pendente expira em 3 dias (o de vaga expira antes, no início do horário)
  const ALL = SHORT.concat(COMMERCIAL, ENGAGE);
  const SHORT_BY_TYPE = Object.fromEntries(ALL.map(key => [EVENTS[key].type, key]));
  const COMMERCIAL_WINDOW_MINUTES = 7 * 1440;   // e-mail comercial pendente expira em 7 dias
  const CANCEL_WINDOW_MINUTES = 24 * 60;      // cancelamento: até 24 h após o evento
  const REVIEW_WINDOW_MINUTES = 7 * 1440;     // convite de avaliação: 7 dias após a conclusão

  const REASON_LABELS = {
    EXPIRED: 'Expirada antes do envio', MODULE_DISABLED: 'Módulo desativado', TYPE_DISABLED: 'Tipo desativado', BEFORE_ACTIVATION: 'Anterior à ativação',
    APPOINTMENT_MISSING: 'Atendimento não encontrado', RECIPIENT_MISMATCH: 'Destinatário divergente', SUPERSEDED: 'Substituída por alteração posterior',
    SUPERSEDED_BY_CANCELLATION: 'Substituída por cancelamento', SUPERSEDED_BY_CONFIRMATION: 'Substituída por confirmação posterior', INVALID_STATE: 'Situação do atendimento incompatível',
    NOT_COMPLETED: 'Atendimento não concluído', ALREADY_REVIEWED: 'Avaliação já registrada', RECIPIENT_MISSING: 'Conta não encontrada', RECIPIENT_INACTIVE: 'Conta inativa',
    RECIPIENT_INVALID_ROLE: 'Conta inelegível', EMAIL_NOT_VERIFIED: 'E-mail não verificado', EMAIL_INVALID: 'E-mail inválido', RECIPIENT_CHANGED: 'E-mail da conta alterado',
    DRY_RUN: 'Simulação (nenhum e-mail enviado)', LINK_BASE_UNAVAILABLE: 'URL pública não configurada', INVALID_RECIPIENT: 'Destinatário recusado pelo provedor',
    INVALID_MESSAGE: 'Mensagem inválida', MAX_ATTEMPTS: 'Tentativas esgotadas', LEASE_EXPIRED_AFTER_SEND_START: 'Resultado desconhecido (envio pode ter ocorrido)',
    PROVIDER_UNKNOWN: 'Falha ambígua do provedor (envio pode ter ocorrido)', RESULT_NOT_PERSISTED: 'Resultado não gravado (envio pode ter ocorrido)',
    TEMPLATE_ERROR: 'Erro ao montar a mensagem', PROVIDER_QUOTA: 'Cota do provedor',
    WAITLIST_MISSING: 'Solicitação de espera não encontrada', WAITLIST_INACTIVE: 'Solicitação de espera encerrada', CLIENT_HAS_ACTIVE_BOOKING: 'Cliente já possui agendamento ativo',
    PROFESSIONAL_UNAVAILABLE: 'Profissional indisponível', SERVICE_UNAVAILABLE: 'Serviço indisponível', SLOT_TAKEN: 'Horário já ocupado antes do envio', REWARD_UNAVAILABLE: 'Recompensa não está mais disponível'
  };
  /** Modelos de envio imediato (conta e avisos da rotina): só pré-visualização; não têm interruptor nem passam pela fila. */
  const ACCOUNT_LABELS = { verify_email: 'Confirmação de e-mail (código)', verify_resend: 'Reenvio do código de verificação', password_reset: 'Recuperação de senha (código)',
    register_exists: 'Aviso de cadastro com e-mail existente', contract_expiring: 'Aviso: contratação próxima do vencimento', contract_expired: 'Aviso: contratação vencida' };
  const reasonLabel_ = code => REASON_LABELS[code] || String(code || '');

  const props_ = () => PropertiesService.getScriptProperties();
  const now_ = () => Utils.nowIso();
  const log_ = (event, fields) => console.info(JSON.stringify(Object.assign({ event }, fields || {})));

  /* ---------------------------------------------------------------- configuração */

  function defaults_() {
    return { enabled: false, activated_at: '', revision: 0, updated_at: '', last_operation: '',
      types: Object.fromEntries(ALL.map(key => [key, { on: OPT_IN.indexOf(key) === -1, since: '' }])) };
  }
  /** Modo seguro por padrão: enabled=false. Dados corrompidos caem no padrão seguro, nunca em "ligado". */
  function config() {
    const base = defaults_();
    let saved = null;
    try { saved = JSON.parse(props_().getProperty(CONFIG_KEY) || 'null'); } catch (_) { saved = null; }
    if (!saved || typeof saved !== 'object') return base;
    base.enabled = saved.enabled === true;
    base.activated_at = typeof saved.activated_at === 'string' ? saved.activated_at : '';
    base.revision = Math.max(0, Math.floor(Number(saved.revision) || 0));
    base.updated_at = typeof saved.updated_at === 'string' ? saved.updated_at : '';
    base.last_operation = typeof saved.last_operation === 'string' ? saved.last_operation : '';
    ALL.forEach(key => {
      const item = saved.types && saved.types[key];
      if (item && typeof item === 'object') base.types[key] = { on: OPT_IN.indexOf(key) === -1 ? item.on !== false : item.on === true, since: typeof item.since === 'string' ? item.since : '' };
    });
    return base;
  }
  /** Primeiro instante em que eventos de um tipo podem gerar e-mail (ativação do módulo e do tipo; nunca retroativo). */
  function floorFor_(cfg, key) {
    const a = cfg.activated_at || '', s = (cfg.types[key] && cfg.types[key].since) || '';
    return a > s ? a : s;
  }
  function isActive_(cfg, key) { return cfg.enabled === true && cfg.types[key] && cfg.types[key].on === true; }
  function publicConfig_(cfg) {
    return { enabled: cfg.enabled, revision: cfg.revision, activated_at: cfg.activated_at, updated_at: cfg.updated_at,
      types: Object.fromEntries(ALL.map(key => [key, { on: cfg.types[key].on, since: cfg.types[key].since, label: EVENTS[key].switch }])) };
  }

  /* ---------------------------------------------------------------- intenções (diário na linha do atendimento) */

  function eventKey_(appointmentId, key, revision) {
    const suffix = key === 'review' ? 'completed:review' : key + ':' + revision;
    return 'appointment:' + appointmentId + ':' + suffix;
  }
  function parseJournal_(text) {
    if (!text) return { entries: [], valid: true };
    try {
      const list = JSON.parse(text);
      return Array.isArray(list) ? { entries: list.filter(item => item && typeof item === 'object' && item.k && item.t && item.a), valid: true } : { entries: [], valid: false };
    } catch (_) { return { entries: [], valid: false }; }
  }

  /**
   * Calcula a alteração da coluna notify_journal que acompanha a escrita do atendimento. NÃO escreve nada sozinha: o chamador
   * inclui o resultado no mesmo `patch` da linha (uma única gravação). Desativado, tipo desligado ou erro => {} (a operação de
   * agendamento nunca falha por causa da notificação).
   *   before: linha antes da mudança; ctx: { revision, at, after? } onde `after` é a linha resultante (remarcação).
   */
  function recordIntent(before, key, ctx) {
    try {
      if (SHORT.indexOf(key) === -1 || !before || !before.appointment_id || !before.client_user_id) return {};
      const cfg = config();
      if (!isActive_(cfg, key)) return {};
      const at = (ctx && ctx.at) || now_();
      const after = (ctx && ctx.after) || before;
      const payload = { d: after.appointment_date, s: after.start_time, e: after.end_time, n: after.service_name || '', v: after.service_price === '' || after.service_price == null ? '' : String(after.service_price) };
      if (key === 'rescheduled') Object.assign(payload, { pd: before.appointment_date, ps: before.start_time, pe: before.end_time });
      if (key === 'cancelled') Object.assign(payload, { d: before.appointment_date, s: before.start_time, e: before.end_time, n: before.service_name || '' });
      const revision = key === 'review' ? 'review' : String((ctx && ctx.revision) || '');
      if (key !== 'review' && !revision) return {};
      const entry = { k: eventKey_(before.appointment_id, key, revision), t: key, a: before.appointment_id, u: before.client_user_id, at, r: revision, p: payload };
      const journal = parseJournal_(before.notify_journal);
      if (!journal.valid) log_('notification_journal_invalid', { appointment: String(before.appointment_id).slice(0, 40) });
      if (journal.entries.some(item => item.k === entry.k)) return {};
      journal.entries.push(entry);
      const kept = journal.entries.slice(-JOURNAL_MAX_ENTRIES);
      return { notify_journal: JSON.stringify(kept) };
    } catch (error) {
      console.warn(JSON.stringify({ event: 'notification_intent_failed', error_type: error && error.name || 'Error' }));
      return {};
    }
  }

  /**
   * Registra um e-mail comercial na fila DEPOIS de a operação comercial já estar gravada. Nunca lança: falhar aqui não pode desfazer
   * nem atrasar pagamento, aprovação ou concessão. Idempotente por (tipo, referência): repetir a operação não duplica o e-mail.
   * options.locked = o chamador já retém o ScriptLock (ex.: PlatformCommerce.run). Não envia nada: o worker envia depois, fora de lock.
   */
  function enqueueCommercial(key, userId, refId, extra, options) {
    try {
      if (COMMERCIAL.indexOf(key) === -1 || !userId || !refId) return { queued: false, reason: 'INVALID' };
      const cfg = config();
      if (!isActive_(cfg, key)) return { queued: false, reason: 'DISABLED' };
      const recipient = DB.readByKey('USERS', 'user_id', userId);
      if (!recipient || recipient.role !== 'professional') return { queued: false, reason: 'NO_RECIPIENT' };
      const at = now_(), eventKey = 'commercial:' + key + ':' + refId;
      if (at < floorFor_(cfg, key)) return { queued: false, reason: 'BEFORE_ACTIVATION' };
      const payload = Object.assign({}, extra || {}, { id: identityTag_(recipient) });
      const row = { notification_id: NotificationQueue.idFor(eventKey), event_key: eventKey, appointment_id: '', recipient_user_id: userId, type: EVENTS[key].type,
        event_revision: String(refId), event_at: at, event_payload_json: JSON.stringify(payload), status: 'pending', phase: '', priority: String(EVENTS[key].priority), attempts: '0',
        scheduled_at: at, next_attempt_at: '', expires_at: NotificationQueue.shift(at, COMMERCIAL_WINDOW_MINUTES), lease_id: '', processing_until: '', created_at: at, updated_at: at,
        sent_at: '', last_error: '' };
      const store = () => NotificationQueue.materialize([row]);
      const out = options && options.locked ? { locked: true, value: store() } : NotificationQueue.locked(5000, store);
      return out.locked ? { queued: out.value.created > 0, deduped: out.value.deduped > 0 } : { queued: false, reason: 'LOCK_BUSY' };
    } catch (error) {
      console.warn(JSON.stringify({ event: 'notification_commercial_enqueue_failed', type: String(key), error_type: error && error.name || 'Error' }));
      return { queued: false, reason: 'ERROR' };
    }
  }

  /**
   * Linha da fila para um aviso de engajamento (lista de espera / recompensa). NÃO grava: o chamador a entrega a NotificationQueue.materialize
   * (que deduplica por event_key) com o lock da fila retido. null = módulo/tipo desligado ou evento anterior à ativação (nunca retroativo).
   */
  function engagementRow(key, recipientId, refKey, payload, expiresAt) {
    try {
      if (ENGAGE.indexOf(key) === -1 || !recipientId || !refKey) return null;
      const cfg = config();
      if (!isActive_(cfg, key)) return null;
      const at = now_();
      if (at < floorFor_(cfg, key)) return null;
      const recipient = DB.readByKey('USERS', 'user_id', recipientId);
      if (!recipient) return null;
      const eventKey = 'engage:' + refKey;
      const body = Object.assign({}, payload || {}, { id: identityTag_(recipient) });
      return { notification_id: NotificationQueue.idFor(eventKey), event_key: eventKey, appointment_id: '', recipient_user_id: recipientId, type: EVENTS[key].type,
        event_revision: String(refKey).slice(0, 80), event_at: at, event_payload_json: JSON.stringify(body), status: 'pending', phase: '', priority: String(EVENTS[key].priority), attempts: '0',
        scheduled_at: at, next_attempt_at: '', expires_at: expiresAt || NotificationQueue.shift(at, ENGAGE_WINDOW_MINUTES), lease_id: '', processing_until: '', created_at: at, updated_at: at,
        sent_at: '', last_error: '' };
    } catch (error) {
      console.warn(JSON.stringify({ event: 'notification_engagement_row_failed', type: String(key), error_type: error && error.name || 'Error' }));
      return null;
    }
  }
  /** Aviso de engajamento avulso (ex.: recompensa conquistada) DEPOIS de a operação já estar gravada. Nunca lança; idempotente por refKey. */
  function enqueueEngagement(key, recipientId, refKey, payload, options) {
    try {
      const row = engagementRow(key, recipientId, refKey, payload, options && options.expiresAt);
      if (!row) return { queued: false, reason: 'DISABLED' };
      const store = () => NotificationQueue.materialize([row]);
      const out = options && options.locked ? { locked: true, value: store() } : NotificationQueue.locked(5000, store);
      return out.locked ? { queued: out.value.created > 0, deduped: out.value.deduped > 0 } : { queued: false, reason: 'LOCK_BUSY' };
    } catch (error) {
      console.warn(JSON.stringify({ event: 'notification_engagement_enqueue_failed', type: String(key), error_type: error && error.name || 'Error' }));
      return { queued: false, reason: 'ERROR' };
    }
  }

  /* ---------------------------------------------------------------- links de implantação */

  /** URL base confiável: configurada no servidor, https, host do Apps Script (ou allowlist), sem credenciais, consulta ou fragmento. */
  const LEARNED_URL_KEY = 'NOTIFICATIONS_BASE_URL_LEARNED';
  /**
   * Ordem: APP_PUBLIC_BASE_URL (endereço central da PWA na Cloudflare: fonte única dos links públicos) → NOTIFICATIONS_BASE_URL (URL /exec explícita,
   * só vale ENQUANTO a PWA não estiver configurada) → URL /exec detectada AGORA → URL /exec memorizada por uma
   * requisição web do superadmin (learnBaseUrl_). A última existe porque o gatilho temporal (worker) não enxerga a URL /exec da
   * implantação: sem ela, todo item ficaria "adiado" (LINK_BASE_UNAVAILABLE) para sempre, mesmo com o módulo ativado com sucesso.
   * A origem é sempre o servidor (nunca o cliente) e passa pela mesma validação de host.
   */
  function baseUrl() {
    const configured = Utils.publicBaseUrl();   // APP_PUBLIC_BASE_URL: URL central da PWA (já validada: https, sem credenciais). Vence a explícita: após a migração todo link vai para a Cloudflare.
    if (configured) return configured;
    if (Utils.pwaMode()) return '';   // PWA: link de e-mail nunca aponta ao Apps Script. Sem APP_PUBLIC_BASE_URL os itens ficam adiados (LINK_BASE_UNAVAILABLE) até ela ser definida.
    let raw = String(props_().getProperty('NOTIFICATIONS_BASE_URL') || '').trim();
    if (!raw) {
      try { raw = String(ScriptApp.getService().getUrl() || '').trim(); } catch (_) { raw = ''; }
      if (!/\/exec$/.test(raw)) raw = String(props_().getProperty(LEARNED_URL_KEY) || '').trim();   // /dev é a versão de teste do editor: nunca vai para um cliente
      if (!/\/exec$/.test(raw)) return '';
    }
    return validBase_(raw);
  }
  /** Origem da URL usada nos links (diagnóstico): explicit | central | live | learned | none. */
  function baseUrlSource_() {
    if (Utils.publicBaseUrl()) return 'central';
    if (Utils.pwaMode()) return 'none';
    if (String(props_().getProperty('NOTIFICATIONS_BASE_URL') || '').trim()) return validBase_(String(props_().getProperty('NOTIFICATIONS_BASE_URL')).trim()) ? 'explicit' : 'none';
    let live = '';
    try { live = String(ScriptApp.getService().getUrl() || '').trim(); } catch (_) { live = ''; }
    if (/\/exec$/.test(live) && validBase_(live)) return 'live';
    return validBase_(String(props_().getProperty(LEARNED_URL_KEY) || '').trim()) ? 'learned' : 'none';
  }
  /** URL /exec vista AGORA pelo servidor (só existe em requisição web da implantação; no editor/gatilho vem vazia ou /dev). */
  function liveBaseUrl_() {
    try {
      const live = String(ScriptApp.getService().getUrl() || '').trim();
      return /\/exec$/.test(live) ? validBase_(live) : '';
    } catch (_) { return ''; }
  }
  /**
   * Chamado só em requisição web autenticada do superadmin: memoriza a URL /exec que o próprio servidor detecta, para o gatilho usar.
   * Só grava quando AINDA NÃO há URL memorizada nem explícita: uma URL válida nunca é substituída em silêncio (por exemplo, se o superadmin
   * abrir outra implantação). Se a URL de hoje divergir da usada nos links, o diagnóstico acusa LINK_BASE_MISMATCH e a correção é humana
   * (definir NOTIFICATIONS_BASE_URL ou apagar NOTIFICATIONS_BASE_URL_LEARNED).
   */
  function learnBaseUrl_() {
    try {
      if (String(props_().getProperty('NOTIFICATIONS_BASE_URL') || '').trim()) return;
      if (validBase_(String(props_().getProperty(LEARNED_URL_KEY) || '').trim())) return;
      const live = liveBaseUrl_();
      if (live) props_().setProperty(LEARNED_URL_KEY, live);
    } catch (_) { /* melhor esforço */ }
  }
  function validBase_(raw) {
    if (!raw || raw.length > 400) return '';
    const match = /^https:\/\/([a-z0-9.-]+)(\/[A-Za-z0-9._~!$&'()*+,;=:@%\/-]*)?$/i.exec(raw);
    if (!match) return '';
    const host = match[1].toLowerCase();
    const extra = String(props_().getProperty('NOTIFICATIONS_ALLOWED_HOSTS') || '').split(/[,;\s]+/).map(item => item.trim().toLowerCase()).filter(Boolean);
    if (host !== 'script.google.com' && extra.indexOf(host) === -1) return '';
    if (!match[2] || match[2] === '/') return '';
    if (host === 'script.google.com' && !/\/exec$/.test(match[2])) return '';   // /dev (versão de teste do editor) e demais caminhos temporários nunca vão para um cliente
    return raw;
  }
  function appLink_(base, view, appointmentId) {
    if (!base) return '';
    return base + '?view=' + encodeURIComponent(view) + '&appointment=' + encodeURIComponent(appointmentId);
  }

  /* ---------------------------------------------------------------- reconciliação (diário → fila) */

  function identityTag_(user) {
    const secret = String(props_().getProperty('AUTH_HMAC_SECRET') || '');
    const sig = Utilities.computeHmacSha256Signature('notif-recipient|' + String(user.email || '').toLowerCase() + '|' + String(user.email_verified || ''), secret, Utilities.Charset.UTF_8);
    return Utils.bytesToHex(sig).slice(0, 16);
  }
  function startIso_(payload) {
    return /^\d{4}-\d{2}-\d{2}$/.test(payload.d || '') && /^\d{2}:\d{2}$/.test(payload.s || '') ? payload.d + 'T' + payload.s + ':00' : '';
  }
  function expiresAt_(key, at, payload) {
    if (key === 'cancelled') return NotificationQueue.shift(at, CANCEL_WINDOW_MINUTES);
    if (key === 'review') return NotificationQueue.shift(at, REVIEW_WINDOW_MINUTES);
    return startIso_(payload) || NotificationQueue.shift(at, 24 * 60);   // confirmação/remarcação expiram no início do atendimento
  }

  /** Chamar com o lock retido. Idempotente: repetir a reconciliação não cria itens nem apaga intenções ainda não materializadas. */
  function reconcileLocked_(cfg) {
    const report = { scanned: 0, found: 0, created: 0, deduped: 0, dropped: 0, invalid: 0 };
    const column = DB.readColumns('APPOINTMENTS', ['notify_journal']);
    report.scanned = column.length;
    const work = [];
    for (const cell of column) {
      if (!cell.notify_journal) continue;
      const journal = parseJournal_(cell.notify_journal);
      if (!journal.valid) { report.invalid++; continue; }
      for (const entry of journal.entries) { if (work.length < RECONCILE_MAX_ENTRIES) work.push(entry); }
      if (work.length >= RECONCILE_MAX_ENTRIES) break;
    }
    report.found = work.length;
    if (!work.length) return report;
    const now = now_(), rows = [], done = new Map();
    const markDone = entry => { const list = done.get(entry.a) || []; list.push(entry.k); done.set(entry.a, list); };
    for (const entry of work) {
      const key = SHORT.indexOf(entry.t) !== -1 ? entry.t : '';
      const age = NotificationQueue.minutesBetween(entry.at || now, now);
      const before = !key || !isActive_(cfg, key) || String(entry.at || '') < floorFor_(cfg, key);
      if (!key || age > JOURNAL_MAX_AGE_MINUTES || before) { report.dropped++; markDone(entry); continue; }
      const recipient = DB.readByKey('USERS', 'user_id', entry.u);
      const payload = Object.assign({}, entry.p || {});
      if (recipient) payload.id = identityTag_(recipient);
      const expires = expiresAt_(key, entry.at || now, payload);
      const expired = expires && expires <= now;
      rows.push({ notification_id: NotificationQueue.idFor(entry.k), event_key: entry.k, appointment_id: entry.a, recipient_user_id: entry.u, type: EVENTS[key].type,
        event_revision: String(entry.r || ''), event_at: entry.at || now, event_payload_json: JSON.stringify(payload), status: expired ? 'suppressed' : 'pending', phase: '',
        priority: String(EVENTS[key].priority), attempts: '0', scheduled_at: now, next_attempt_at: '', expires_at: expires, lease_id: '', processing_until: '',
        created_at: now, updated_at: now, sent_at: '', last_error: expired ? 'EXPIRED' : '' });
      markDone(entry);
    }
    const stored = NotificationQueue.materialize(rows);
    report.created = stored.created; report.deduped = stored.deduped;
    // Só depois de a fila estar gravada o diário é esvaziado: falha entre os dois passos é repetida com segurança (dedupe por event_key).
    for (const [appointmentId, keys] of done.entries()) {
      const apt = DB.readByKey('APPOINTMENTS', 'appointment_id', appointmentId);
      if (!apt) continue;
      const remaining = parseJournal_(apt.notify_journal).entries.filter(item => keys.indexOf(item.k) === -1);
      DB.updateRowByKey('APPOINTMENTS', 'appointment_id', appointmentId, { notify_journal: remaining.length ? JSON.stringify(remaining) : '' });
    }
    if (done.size) SpreadsheetApp.flush();
    return report;
  }
  function reconcile() {
    const cfg = config();
    const out = NotificationQueue.locked(10000, () => reconcileLocked_(cfg));
    return out.locked ? out.value : { skipped: 'LOCK_BUSY', scanned: 0, found: 0, created: 0, deduped: 0, dropped: 0, invalid: 0 };
  }

  /* ---------------------------------------------------------------- avaliação de um item imediatamente antes do envio */

  const suppress_ = reason => ({ action: 'suppress', reason });

  function isPast_(apt, now) {
    const end = apt.appointment_date && apt.end_time ? apt.appointment_date + 'T' + apt.end_time + ':00' : '';
    return !!end && end <= now;
  }

  /**
   * Revalida proprietário, e-mail, revisão atual, estado e preferências e monta a mensagem. Devolve
   *   {action:'send', to, message} | {action:'suppress', reason} | {action:'defer', reason, minutes}.
   * Lança em falha de leitura (tratada pelo chamador como falha transitória ANTES do envio).
   */
  function evaluate_(item, ctx) {
    const key = SHORT_BY_TYPE[item.type];
    if (!key) return suppress_('INVALID_STATE');
    const cfg = ctx.cfg, now = ctx.now;
    if (!cfg.enabled) return suppress_('MODULE_DISABLED');
    if (!cfg.types[key].on) return suppress_('TYPE_DISABLED');
    if (String(item.event_at || '') < floorFor_(cfg, key)) return suppress_('BEFORE_ACTIVATION');
    if (item.expires_at && item.expires_at <= now) return suppress_('EXPIRED');
    let payload = {};
    try { payload = JSON.parse(item.event_payload_json || '{}') || {}; } catch (_) { return suppress_('INVALID_STATE'); }

    if (COMMERCIAL.indexOf(key) !== -1) return evaluateCommercial_(item, key, payload);
    if (ENGAGE.indexOf(key) !== -1) return evaluateEngagement_(item, key, payload);

    const apt = DB.readByKey('APPOINTMENTS', 'appointment_id', item.appointment_id);
    if (!apt) return suppress_('APPOINTMENT_MISSING');
    if (apt.client_user_id !== item.recipient_user_id) return suppress_('RECIPIENT_MISMATCH');

    let awaiting = false;
    if (key === 'confirmed') {
      if (apt.status === 'cancelled') return suppress_('SUPERSEDED_BY_CANCELLATION');
      if (apt.status !== 'confirmed' || apt.last_request_id !== item.event_revision) return suppress_('SUPERSEDED');
      if (isPast_(apt, now)) return suppress_('EXPIRED');
    } else if (key === 'rescheduled') {
      if (apt.status === 'cancelled') return suppress_('SUPERSEDED_BY_CANCELLATION');
      if (['scheduled', 'confirmed'].indexOf(apt.status) === -1 || apt.appointment_date !== payload.d || apt.start_time !== payload.s) return suppress_('SUPERSEDED');
      if (isPast_(apt, now)) return suppress_('EXPIRED');
      awaiting = apt.status === 'scheduled';
      if (apt.status === 'confirmed' && ctx.laterConfirmation(item)) return suppress_('SUPERSEDED_BY_CONFIRMATION');
    } else if (key === 'cancelled') {
      if (apt.status !== 'cancelled') return suppress_('INVALID_STATE');
    } else if (key === 'review') {
      if (apt.status !== 'completed') return suppress_('NOT_COMPLETED');
      if (DB.readByKey('REVIEWS', 'appointment_id', item.appointment_id)) return suppress_('ALREADY_REVIEWED');
    }

    const recipient = DB.readByKey('USERS', 'user_id', item.recipient_user_id);
    if (!recipient) return suppress_('RECIPIENT_MISSING');
    if (recipient.status !== 'active') return suppress_('RECIPIENT_INACTIVE');
    if (['client', 'professional'].indexOf(recipient.role) === -1) return suppress_('RECIPIENT_INVALID_ROLE');
    if (recipient.email_verified !== 'verified') return suppress_('EMAIL_NOT_VERIFIED');
    const address = String(recipient.email || '').trim().toLowerCase();
    if (!EmailService.isValidAddress(address)) return suppress_('EMAIL_INVALID');
    if (payload.id && payload.id !== identityTag_(recipient)) return suppress_('RECIPIENT_CHANGED');

    const base = baseUrl();
    if (!base) return { action: 'defer', reason: 'LINK_BASE_UNAVAILABLE', minutes: 15 };
    const pro = DB.readByKey('USERS', 'user_id', apt.user_id) || {};
    const model = { first_name: recipient.name, professional_name: pro.name || '', service_name: payload.n || apt.service_name || '', price: payload.v === '' || payload.v == null ? null : Number(payload.v),
      date: payload.d || apt.appointment_date, start: payload.s || apt.start_time, end: payload.e || apt.end_time };
    if (key === 'confirmed') {
      model.cta_url = appLink_(base, 'booking', apt.appointment_id);
      try { model.maps_url = typeof ProfileService !== 'undefined' ? ProfileService.maps(pro) : ''; } catch (_) { model.maps_url = ''; }
      try { model.address = model.maps_url ? String(ProfileService.address(pro) || '') : ''; } catch (_) { model.address = ''; }
    } else if (key === 'rescheduled') {
      Object.assign(model, { prev_date: payload.pd, prev_start: payload.ps, prev_end: payload.pe, awaiting_confirmation: awaiting, cta_url: appLink_(base, 'booking', apt.appointment_id) });
    } else if (key === 'cancelled') {
      let rebook = base;
      try { if (pro.slug && Users.isPublicProfessional(pro)) rebook = base + '?p=' + encodeURIComponent(pro.slug); } catch (_) { rebook = base; }
      model.price = null; model.cta_url = rebook;
    } else {
      model.price = null; model.cta_url = appLink_(base, 'review', apt.appointment_id);
    }
    let rendered;
    try { rendered = EmailTemplates.render(key, model); } catch (_) { return { action: 'fail', reason: 'TEMPLATE_ERROR' }; }
    return { action: 'send', to: address, message: { to: address, subject: rendered.subject, body: rendered.text, htmlBody: rendered.html } };
  }

  /** Revalida destinatário (cliente) e o fato de engajamento imediatamente antes do envio. Aviso entregue nunca garante vaga nem desconto. */
  function evaluateEngagement_(item, key, payload) {
    const recipient = DB.readByKey('USERS', 'user_id', item.recipient_user_id);
    if (!recipient) return suppress_('RECIPIENT_MISSING');
    if (recipient.status !== 'active') return suppress_('RECIPIENT_INACTIVE');
    if (recipient.role !== 'client') return suppress_('RECIPIENT_INVALID_ROLE');
    if (recipient.email_verified !== 'verified') return suppress_('EMAIL_NOT_VERIFIED');
    const address = String(recipient.email || '').trim().toLowerCase();
    if (!EmailService.isValidAddress(address)) return suppress_('EMAIL_INVALID');
    if (payload.id && payload.id !== identityTag_(recipient)) return suppress_('RECIPIENT_CHANGED');
    const base = baseUrl();
    if (!base) return { action: 'defer', reason: 'LINK_BASE_UNAVAILABLE', minutes: 15 };
    const checked = key === 'waitlist_slot' ? Waitlist.checkNotice(payload, recipient) : Loyalty.checkRewardNotice(payload, recipient);
    if (checked.reason) return suppress_(checked.reason);
    const model = Object.assign({ first_name: recipient.name, cta_url: base }, checked.model);
    if (key === 'waitlist_slot' && checked.model.slug) model.cta_url = base + '?p=' + encodeURIComponent(checked.model.slug) + '&date=' + encodeURIComponent(checked.model.date);
    let rendered;
    try { rendered = EmailTemplates.render(key, model); } catch (_) { return { action: 'fail', reason: 'TEMPLATE_ERROR' }; }
    return { action: 'send', to: address, message: { to: address, subject: rendered.subject, body: rendered.text, htmlBody: rendered.html } };
  }

  /** Revalida destinatário e fato comercial (contrato/pagamento) imediatamente antes do envio e monta a mensagem. Sem valores fixos: tudo vem do banco/payload gravado. */
  function evaluateCommercial_(item, key, payload) {
    const recipient = DB.readByKey('USERS', 'user_id', item.recipient_user_id);
    if (!recipient) return suppress_('RECIPIENT_MISSING');
    if (recipient.status !== 'active') return suppress_('RECIPIENT_INACTIVE');
    if (recipient.role !== 'professional') return suppress_('RECIPIENT_INVALID_ROLE');
    if (recipient.email_verified !== 'verified') return suppress_('EMAIL_NOT_VERIFIED');
    const address = String(recipient.email || '').trim().toLowerCase();
    if (!EmailService.isValidAddress(address)) return suppress_('EMAIL_INVALID');
    if (payload.id && payload.id !== identityTag_(recipient)) return suppress_('RECIPIENT_CHANGED');
    const base = baseUrl();
    if (!base) return { action: 'defer', reason: 'LINK_BASE_UNAVAILABLE', minutes: 15 };
    const ref = item.event_revision, model = { first_name: recipient.name, cta_url: base };
    const own = row => row && row.user_id === recipient.user_id;
    if (key === 'pro_approved') {
      if (recipient.approval_status !== 'approved') return suppress_('INVALID_STATE');
      model.paid = payload.paid === true;
    } else if (key === 'promo_granted') {
      const contract = DB.readByKey('PLATFORM_CONTRACTS', 'id', ref);
      if (!own(contract) || contract.kind !== 'promotion' || contract.status !== 'reserved') return suppress_('INVALID_STATE');
      Object.assign(model, { promo_cents: Number(contract.amount_cents) || 0, promo_months: Number(String(contract.plan).split(':')[1]) || 0, regular_cents: Number(payload.reg) || 0 });
    } else if (key === 'trial_started') {
      const contract = DB.readByKey('PLATFORM_CONTRACTS', 'id', ref);
      if (!own(contract) || contract.kind !== 'trial' || ['trial'].indexOf(contract.status) === -1) return suppress_('INVALID_STATE');
      Object.assign(model, { trial_start: contract.start_date, trial_end: contract.end_date });
    } else if (key === 'payment_confirmed') {
      const payment = DB.readByKey('PLATFORM_PAYMENTS', 'id', ref);
      if (!own(payment) || payment.kind !== 'receipt') return suppress_('INVALID_STATE');
      if (DB.readColumns('PLATFORM_PAYMENTS', ['kind', 'related_payment_id']).some(row => row.kind === 'reversal' && row.related_payment_id === ref)) return suppress_('SUPERSEDED');
      const contract = DB.readByKey('PLATFORM_CONTRACTS', 'id', payment.contract_id) || {};
      Object.assign(model, { amount_cents: Number(payment.amount_cents) || 0, paid_date: payment.paid_date, valid_until: contract.end_date || '', reference: payment.reference || '' });
    }
    let rendered;
    try { rendered = EmailTemplates.render(key, model); } catch (_) { return { action: 'fail', reason: 'TEMPLATE_ERROR' }; }
    return { action: 'send', to: address, message: { to: address, subject: rendered.subject, body: rendered.text, htmlBody: rendered.html } };
  }

  /* ---------------------------------------------------------------- worker */

  function acquireWorkerLease_(workerId) {
    const out = NotificationQueue.locked(5000, () => {
      const parts = String(props_().getProperty(WORKER_LEASE_KEY) || '').split('|'), until = Number(parts[1]) || 0;
      if (parts[0] && until > Date.now()) return false;
      props_().setProperty(WORKER_LEASE_KEY, workerId + '|' + (Date.now() + WORKER_LEASE_MS));
      return true;
    });
    return out.locked && out.value === true;
  }
  function releaseWorkerLease_(workerId) {
    NotificationQueue.locked(5000, () => {
      if (String(props_().getProperty(WORKER_LEASE_KEY) || '').split('|')[0] === workerId) props_().deleteProperty(WORKER_LEASE_KEY);
    });
  }
  function writeLastRun_(record) {
    try {
      props_().setProperty(LAST_RUN_KEY, JSON.stringify(record));
      if (!record.error && record.state !== 'busy') props_().setProperty(LAST_OK_KEY, record.finished_at);
    } catch (_) { /* o diagnóstico não pode derrubar o worker */ }
  }
  function environmentGuard_() {
    const env = EmailService.environment();
    if (env.production) return '';
    if (env.name === 'homologacao') {
      const expected = String(props_().getProperty('HOMOLOGATION_SPREADSHEET_ID') || '').trim();
      let actual = '';
      try { actual = String(DB.getSpreadsheet().getId() || ''); } catch (_) { actual = ''; }
      if (!expected || expected !== actual) return 'HOMOLOGATION_MISMATCH';
    }
    return '';
  }
  function retryDelay_(attempts) {
    const base = RETRY_MINUTES[Math.min(Math.max(attempts, 1), RETRY_MINUTES.length) - 1];
    return base + Math.floor(base * 0.2 * Math.random());     // jitter limitado (até 20%)
  }

  /**
   * Um ciclo do worker. `options`: { limit, runtimeMs } (testes). Retorna o relatório agregado (sem PII).
   * Nunca lança por falha de item: cada item é isolado e a execução termina dentro do orçamento de tempo.
   */
  function runWorker(options) {
    const opts = options || {};
    const started = Date.now(), workerId = Utils.generateId('wrk');
    const report = { state: 'ok', started_at: now_(), finished_at: '', duration_ms: 0, reconciled: 0, reserved: 0, sent: 0, simulated: 0, suppressed: 0, failed: 0, uncertain: 0,
      retried: 0, deferred_quota: 0, deferred_other: 0, recovered: 0, persist_failed: 0, expired: 0, quota_unknown: false, quota: null, error: '' };
    const finish = state => {
      report.state = state || report.state;
      report.finished_at = now_(); report.duration_ms = Date.now() - started;
      writeLastRun_(report);
      log_('notification_worker', { state: report.state, sent: report.sent, suppressed: report.suppressed, failed: report.failed, uncertain: report.uncertain, ms: report.duration_ms });
      return report;
    };
    const guard = environmentGuard_();
    if (guard) { report.error = guard; return finish('blocked'); }
    if (String(props_().getProperty(PAUSED_KEY) || '') === 'true') return finish('paused');
    const cfg = config();
    if (!cfg.enabled) return finish('disabled');
    if (!acquireWorkerLease_(workerId)) return finish('busy');
    try {
      try { const drained = typeof Waitlist !== 'undefined' ? Waitlist.drain() : null; report.waitlist_queued = drained ? drained.queued || 0 : 0; } catch (_) { report.waitlist_queued = 0; }   // vagas liberadas -> avisos (melhor esforço; nunca derruba o worker)
      try { const rewards = typeof Loyalty !== 'undefined' ? Loyalty.drain() : null; report.loyalty_queued = rewards ? rewards.queued || 0 : 0; } catch (_) { report.loyalty_queued = 0; }   // recompensas emitidas -> avisos (idempotente por recompensa)
      report.reconciled = reconcile().created || 0;
      const quota = EmailService.quota();
      report.quota = { known: quota.known, remaining: quota.remaining, at: quota.at, reserve: EmailService.reserve() };
      const budget = EmailService.budget(quota);
      const limit = Math.min(Number(opts.limit) > 0 ? Number(opts.limit) : BATCH_LIMIT, budget);
      const reserved = NotificationQueue.locked(10000, () => NotificationQueue.reserve(limit, workerId));
      if (!reserved.locked) { report.error = 'LOCK_BUSY'; return finish('error'); }
      const batch = reserved.value;
      report.recovered = batch.recovered; report.expired = batch.expired; report.uncertain += batch.uncertain; report.reserved = batch.items.length;
      if (!quota.known) report.quota_unknown = true;    // cota desconhecida: nada é enviado (fail-closed)
      const snapshot = NotificationQueue.snapshot();
      const context = { cfg, now: now_(), laterConfirmation: item => snapshot.some(row => row.appointment_id === item.appointment_id && row.type === EVENTS.confirmed.type &&
        row.event_at >= item.event_at && ['pending', 'retry_wait', 'processing', 'sent'].indexOf(row.status) !== -1) };
      const budgetMs = Number(opts.runtimeMs) > 0 ? Number(opts.runtimeMs) : RUNTIME_BUDGET_MS;
      let sendsLeft = budget;
      for (const item of batch.items) {
        if (Date.now() - started > budgetMs || sendsLeft <= 0) { NotificationQueue.release(item); report.deferred_other++; continue; }
        const outcome = processItem_(item, context, report);
        if (outcome === 'sent' || outcome === 'sending_uncertain') sendsLeft--;
      }
      NotificationQueue.advanceCursor(NotificationQueue.snapshot());
      return finish(report.state);
    } catch (error) {
      report.error = String(error && error.code || error && error.name || 'ERROR').slice(0, 40);
      console.error(JSON.stringify({ event: 'notification_worker_error', error_type: error && error.name || 'Error' }));
      return finish('error');
    } finally {
      releaseWorkerLease_(workerId);
    }
  }

  function closePatch_(status, code) { return { status, phase: '', lease_id: '', processing_until: '', last_error: code || '' }; }

  /** Pipeline de um item reservado. Devolve o desfecho resumido; contadores vão para `report`. */
  function processItem_(item, context, report) {
    let decision;
    try {
      decision = evaluate_(item, context);
    } catch (_) {
      return transient_(item, report);
    }
    if (decision.action === 'suppress') { persist_(item, closePatch_('suppressed', decision.reason), report); report.suppressed++; return 'suppressed'; }
    if (decision.action === 'fail') { persist_(item, closePatch_('failed', decision.reason), report); report.failed++; return 'failed'; }
    if (decision.action === 'defer') {
      persist_(item, Object.assign(closePatch_('pending', decision.reason), { next_attempt_at: NotificationQueue.shift(now_(), decision.minutes) }), report);
      report.deferred_other++; return 'deferred';
    }
    const before = Number(item.attempts) || 0;
    // 1) Fase de envio persistida ANTES de chamar o provedor: se o processo morrer daqui em diante, a lease vencida vira `uncertain`.
    const marked = NotificationQueue.updateIfLeased(item, { phase: 'sending', attempts: String(before + 1) });
    if (!marked.ok) {
      if (marked.reason === 'LEASE_LOST' || marked.reason === 'MISSING') return 'lease_lost';
      return transient_(item, report);
    }
    // 2) Chamada ao provedor, fora de qualquer lock.
    const result = EmailService.send(decision.message);
    // 3) Resultado persistido com verificação de lease.
    if (result.ok && result.mode === 'dry_run') {
      persist_(item, Object.assign(closePatch_('suppressed', 'DRY_RUN'), { attempts: String(before) }), report); report.simulated++; return 'dry_run';
    }
    if (result.ok) {
      const saved = NotificationQueue.updateIfLeasedWithRetry(item, Object.assign(closePatch_('sent', ''), { sent_at: now_() }));
      if (!saved.ok) { report.persist_failed++; report.uncertain++; log_('notification_result_not_persisted', { reason: saved.reason }); return 'sending_uncertain'; }
      report.sent++; return 'sent';
    }
    if (result.kind === 'quota') {
      persist_(item, Object.assign(closePatch_('pending', 'PROVIDER_QUOTA'), { attempts: String(before), next_attempt_at: NotificationQueue.shift(now_(), 30) }), report);
      report.deferred_quota++; return 'deferred';
    }
    if (result.kind === 'permanent' || result.kind === 'invalid') { persist_(item, closePatch_('failed', result.code), report); report.failed++; return 'failed'; }
    persist_(item, closePatch_('uncertain', result.code), report); report.uncertain++; return 'sending_uncertain';
  }

  function persist_(item, patch, report) {
    const res = NotificationQueue.updateIfLeasedWithRetry(item, patch);
    if (!res.ok) { report.persist_failed++; log_('notification_persist_failed', { reason: res.reason }); }
    return res;
  }

  /** Falha transitória anterior ao envio (leitura, lock): backoff 5/15/60 min, no máximo MAX_ATTEMPTS, respeitando a expiração. */
  function transient_(item, report) {
    const attempts = (Number(item.attempts) || 0) + 1;
    if (attempts >= MAX_ATTEMPTS) { persist_(item, Object.assign(closePatch_('failed', 'MAX_ATTEMPTS'), { attempts: String(attempts) }), report); report.failed++; return 'failed'; }
    const next = NotificationQueue.shift(now_(), retryDelay_(attempts));
    if (item.expires_at && next >= item.expires_at) { persist_(item, Object.assign(closePatch_('suppressed', 'EXPIRED'), { attempts: String(attempts) }), report); report.suppressed++; return 'suppressed'; }
    persist_(item, Object.assign(closePatch_('retry_wait', 'TRANSIENT_BEFORE_SEND'), { attempts: String(attempts), next_attempt_at: next }), report);
    report.retried++; return 'retry';
  }

  /* ---------------------------------------------------------------- manutenção diária */

  function dailyMaintenance() {
    const out = { reconciled: 0, purged: 0 };
    try { out.reconciled = reconcile().created || 0; } catch (_) { /* melhor esforço */ }
    try { if (typeof Waitlist !== 'undefined') { Waitlist.drain(); out.waitlist_expired = Waitlist.expireDue(); } } catch (_) { /* melhor esforço */ }
    try { if (typeof Loyalty !== 'undefined') out.loyalty = Loyalty.dailyMaintenance(); } catch (_) { /* melhor esforço */ }
    try { const purge = NotificationQueue.purge(); out.purged = purge.locked ? purge.value.purged : 0; } catch (_) { /* melhor esforço */ }
    return out;
  }

  /* ---------------------------------------------------------------- administração */

  const TRIGGER_MINUTES_ALLOWED = [1, 5, 10, 15, 30];
  function triggerInspection_() {
    try {
      const count = ScriptApp.getProjectTriggers().filter(trigger => trigger.getHandlerFunction() === HANDLER).length;
      return { status: count === 0 ? 'none' : (count === 1 ? 'installed' : 'duplicated'), count, scope: 'identidade_atual' };
    } catch (_) {
      return { status: 'unverifiable', count: null, scope: 'identidade_atual' };
    }
  }
  function lastRun_() { try { return JSON.parse(props_().getProperty(LAST_RUN_KEY) || 'null'); } catch (_) { return null; } }

  /** Estado do processador a partir de evidências persistidas (última execução), não de promessa de funcionamento futuro. */
  function diagnostics() {
    const cfg = config(), run = lastRun_(), now = now_();
    const sinceRun = run && run.finished_at ? Math.max(0, Math.round(NotificationQueue.minutesBetween(run.finished_at, now))) : null;
    const paused = String(props_().getProperty(PAUSED_KEY) || '') === 'true';
    let stats = null;
    try { stats = NotificationQueue.stats(Utils.todayStr()); } catch (_) { stats = null; }
    const trigger = triggerInspection_();
    let state = 'never_ran';
    if (paused) state = 'paused';
    else if (run && run.state === 'blocked') state = 'blocked';
    else if (!cfg.enabled) state = run ? 'disabled' : 'never_ran';
    else if (!run) state = 'never_ran';
    else if (run.error && run.state === 'error') state = 'error';
    else if (sinceRun !== null && sinceRun > SILENT_AFTER_MINUTES) state = 'silent';
    else state = 'active';
    const oldestAge = stats && stats.oldest_open_at ? Math.max(0, Math.round(NotificationQueue.minutesBetween(stats.oldest_open_at, now))) : null;
    const env = EmailService.environment();
    const alerts = [];
    if (!cfg.enabled) alerts.push('MODULE_DISABLED');
    if (trigger.status === 'none') alerts.push('TRIGGER_MISSING');
    if (trigger.status === 'duplicated') alerts.push('TRIGGER_DUPLICATED');
    if ((cfg.enabled && state === 'silent') || (!cfg.enabled && !paused && trigger.status === 'installed' && sinceRun !== null && sinceRun > SILENT_AFTER_MINUTES)) alerts.push('WORKER_SILENT');
    if (state === 'error') alerts.push('WORKER_ERROR');
    if (state === 'blocked') alerts.push('ENVIRONMENT_BLOCKED');
    if (cfg.enabled && oldestAge !== null && oldestAge > 30) alerts.push('BACKLOG_DELAYED');
    if (cfg.enabled && !baseUrl()) alerts.push('LINK_BASE_MISSING');
    const source = baseUrlSource_(), live = liveBaseUrl_();
    if (live && (source === 'explicit' || source === 'learned') && live !== baseUrl()) alerts.push('LINK_BASE_MISMATCH');
    if (!env.production) alerts.push('DRY_RUN_ENVIRONMENT');
    if (stats && stats.uncertain > 0) alerts.push('UNCERTAIN_PRESENT');
    return { state, enabled: cfg.enabled, paused, last_run: run ? { state: run.state, started_at: run.started_at, finished_at: run.finished_at, duration_ms: run.duration_ms, sent: run.sent,
      suppressed: run.suppressed, failed: run.failed, uncertain: run.uncertain, retried: run.retried, reconciled: run.reconciled, recovered: run.recovered, error: run.error || '' } : null,
      minutes_since_last_run: sinceRun, last_ok_at: props_().getProperty(LAST_OK_KEY) || null, trigger, quota: run && run.quota ? run.quota : { known: false, remaining: null, at: null, reserve: EmailService.reserve() },
      backlog: stats ? { queued: stats.queued, pending: stats.pending, retry_wait: stats.retry_wait, processing: stats.processing, failed: stats.failed, uncertain: stats.uncertain, oldest_open_age_minutes: oldestAge } : null,
      link_base_configured: !!baseUrl(), link_base_source: source, link_base_matches_deployment: live ? live === baseUrl() : null, environment: { name: env.label, production: env.production }, alerts };
  }

  function adminActor_(token, adminToken, sensitive) { return AdminAuth.requireAdmin(token, adminToken, sensitive === true); }
  function operationId_(value) {
    if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{16,80}$/.test(value)) Utils.throwError('Operação inválida.', 'INVALID_INPUT');
    return value;
  }
  function overview(token, adminToken) {
    adminActor_(token, adminToken, false);
    learnBaseUrl_();
    const cfg = config(), diag = diagnostics(), blockers = [];
    if (!cfg.enabled) {
      if (!diag.last_run || diag.minutes_since_last_run === null || diag.minutes_since_last_run > SILENT_AFTER_MINUTES) blockers.push('WORKER_NOT_VERIFIED');
      if (!baseUrl()) blockers.push('LINK_BASE_MISSING');
      if (diag.state === 'blocked') blockers.push('ENVIRONMENT_BLOCKED');
    }
    let stats = null;
    try { stats = NotificationQueue.stats(Utils.todayStr()); } catch (_) { stats = null; }
    return { config: publicConfig_(cfg), can_enable: blockers.length === 0, enable_blockers: blockers, diagnostics: diag,
      metrics: stats ? { sent_today: stats.sent_today, queued: stats.queued, failed: stats.failed, uncertain: stats.uncertain, suppressed: stats.suppressed } : null,
      quota: diag.quota, events: ALL.map(key => ({ key, label: EVENTS[key].label })),
      preview_events: ALL.map(key => ({ key, label: EVENTS[key].label })).concat(EmailTemplates.ACCOUNT_TYPES.map(key => ({ key, label: ACCOUNT_LABELS[key] }))), generated_at: now_() };
  }

  /** Salva ativação e tipos. Exige reautenticação, auditoria, revisão otimista e idempotência por operationId. */
  function saveConfig(token, adminToken, opId, payload) {
    const actor = adminActor_(token, adminToken, true);
    Security.limit('admin_notifications', actor.user_id, 20, 300, 200);
    learnBaseUrl_();
    const operationId = operationId_(opId);
    const input = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : null;
    if (!input || typeof input.enabled !== 'boolean' || !input.types || typeof input.types !== 'object' || SHORT.some(key => typeof input.types[key] !== 'boolean') || OPT_IN.some(key => input.types[key] !== undefined && typeof input.types[key] !== 'boolean')) Utils.throwError('Configuração inválida.', 'INVALID_INPUT');
    const expected = Number(input.expected_revision);
    if (!Number.isInteger(expected) || expected < 0) Utils.throwError('Configuração inválida.', 'INVALID_INPUT');
    const out = NotificationQueue.locked(10000, () => {
      const current = config();
      if (current.last_operation === operationId) return { config: publicConfig_(current), replayed: true, suppressed: 0 };
      if (current.revision !== expected) Utils.throwError('As configurações foram alteradas por outra sessão. Recarregue antes de salvar.', 'STALE_CONFIG');
      const now = now_(), next = JSON.parse(JSON.stringify(current));
      if (input.enabled && !current.enabled) {
        const diag = diagnostics();
        if (!diag.last_run || diag.minutes_since_last_run === null || diag.minutes_since_last_run > SILENT_AFTER_MINUTES || diag.state === 'blocked')
          Utils.throwError('O processador automático ainda não foi verificado. Instale o gatilho e aguarde a primeira execução antes de ativar.', 'WORKER_NOT_VERIFIED');
        if (!baseUrl()) Utils.throwError('Configure a URL pública de implantação (NOTIFICATIONS_BASE_URL) antes de ativar.', 'LINK_BASE_MISSING');
        next.activated_at = now;
      }
      next.enabled = input.enabled;
      ALL.forEach(key => {
        const on = input.types[key] === undefined ? current.types[key].on : input.types[key] === true;   // tipo comercial omitido = mantém
        if (on && !current.types[key].on) next.types[key].since = now;
        next.types[key].on = on;
      });
      next.revision = current.revision + 1; next.updated_at = now; next.last_operation = operationId;
      props_().setProperty(CONFIG_KEY, JSON.stringify(next));
      // Pendências incompatíveis com a nova configuração são suprimidas (com motivo); nada é reenviado ao reativar.
      let suppressed = 0;
      for (const row of NotificationQueue.snapshot()) {
        if (row.status !== 'pending' && row.status !== 'retry_wait') continue;
        const key = SHORT_BY_TYPE[row.type];
        const reason = !next.enabled ? 'MODULE_DISABLED' : (key && !next.types[key].on ? 'TYPE_DISABLED' : '');
        if (!reason) continue;
        DB.updateRowAt(NotificationQueue.SHEET, row._row, 'notification_id', row.notification_id, { status: 'suppressed', phase: '', lease_id: '', processing_until: '', last_error: reason, updated_at: now });
        suppressed++;
      }
      AdminAudit.record('notifications_config', actor.user_id, '', { enabled: current.enabled, types: Object.fromEntries(ALL.map(key => [key, current.types[key].on])), revision: current.revision },
        { enabled: next.enabled, types: Object.fromEntries(ALL.map(key => [key, next.types[key].on])), revision: next.revision, suppressed_pending: suppressed }, '', 'success', operationId);
      return { config: publicConfig_(next), replayed: false, suppressed };
    });
    if (!out.locked) Utils.throwError('Sistema ocupado. Tente novamente.', 'BUSY');
    return out.value;
  }

  /**
   * Somente leitura e SEM dados pessoais: para cada confirmação/conclusão recente, o que existe hoje na fila (ou por que não existe).
   * Serve para entender e-mails ausentes. NÃO cria notificações, NÃO reenvia nada e não altera o diário nem a fila.
   */
  function gapReport(days) {
    const span = Math.max(1, Math.min(90, Math.floor(Number(days)) || 14));
    const cfg = config(), since = NotificationQueue.shift(now_(), -span * 1440);
    const appointments = DB.readColumns('APPOINTMENTS', ['appointment_id', 'status', 'status_changed_at', 'completed_at', 'client_user_id', 'notify_journal']);
    const queue = DB.readColumns(NotificationQueue.SHEET, ['appointment_id', 'type', 'status', 'last_error']);
    const byApt = new Map();
    queue.forEach(row => { const list = byApt.get(row.appointment_id) || []; list.push(row); byApt.set(row.appointment_id, list); });
    const users = new Map(DB.readColumns('USERS', ['user_id', 'email_verified', 'status']).map(user => [user.user_id, user]));
    const scopes = [{ key: 'confirmed', status: 'confirmed', at: 'status_changed_at' }, { key: 'review', status: 'completed', at: 'completed_at' }];
    const out = { days: span, module_enabled: cfg.enabled, activated_at: cfg.activated_at || '', scopes: {} };
    for (const scope of scopes) {
      const event = EVENTS[scope.key], tally = { total: 0, sent: 0, queued_waiting: 0, suppressed: {}, failed: 0, uncertain: 0, in_journal: 0, no_trace: {} };
      for (const apt of appointments) {
        if (apt.status !== scope.status || String(apt[scope.at] || '') < since) continue;
        tally.total++;
        const items = (byApt.get(apt.appointment_id) || []).filter(row => row.type === event.type);
        if (items.length) {
          const row = items[items.length - 1];
          if (row.status === 'sent') tally.sent++;
          else if (['pending', 'retry_wait', 'processing'].indexOf(row.status) !== -1) tally.queued_waiting++;
          else if (row.status === 'failed') tally.failed++;
          else if (row.status === 'uncertain') tally.uncertain++;
          else tally.suppressed[row.last_error || 'UNKNOWN'] = (tally.suppressed[row.last_error || 'UNKNOWN'] || 0) + 1;
          continue;
        }
        if (parseJournal_(apt.notify_journal).entries.some(entry => entry.t === scope.key)) { tally.in_journal++; continue; }
        const client = users.get(apt.client_user_id);
        let reason = 'NO_INTENT_RECORDED';
        if (!cfg.enabled || String(apt[scope.at] || '') < floorFor_(cfg, scope.key)) reason = 'MODULE_OFF_AT_EVENT';
        else if (!apt.client_user_id) reason = 'NO_CLIENT_ACCOUNT';
        else if (!client) reason = 'RECIPIENT_MISSING';
        tally.no_trace[reason] = (tally.no_trace[reason] || 0) + 1;
      }
      out.scopes[scope.key] = tally;
    }
    const clients = Array.from(users.values());
    out.accounts_email_not_verified = clients.filter(user => user.status === 'active' && user.email_verified !== 'verified').length;
    return out;
  }

  function maskEmail_(email) {
    const m = /^([^@]+)@([^@]+)\.([^.@]+)$/.exec(String(email || ''));
    return m ? m[1].slice(0, 2) + '•••@' + m[2].slice(0, 1) + '•••.' + m[3] : '—';
  }
  function filters_(raw) {
    const f = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const types = Object.values(EVENTS).map(event => event.type);
    const statuses = ['pending', 'processing', 'retry_wait', 'sent', 'failed', 'uncertain', 'suppressed'];
    const out = { page: Math.max(1, Math.min(100000, Math.floor(Number(f.page) || 1))), type: '', status: '', start: '', end: '' };
    if (f.type) { if (types.indexOf(String(f.type)) === -1) Utils.throwError('Tipo inválido.', 'INVALID_INPUT'); out.type = String(f.type); }
    if (f.status) { if (statuses.indexOf(String(f.status)) === -1) Utils.throwError('Situação inválida.', 'INVALID_INPUT'); out.status = String(f.status); }
    if (f.start) out.start = Validation.validateDateStr(f.start, 'Início');
    if (f.end) out.end = Validation.validateDateStr(f.end, 'Fim');
    if (out.start && out.end && out.end < out.start) Utils.throwError('Período inválido.', 'INVALID_DATE');
    return out;
  }
  function listQueue_(token, adminToken, rawFilters, forced) {
    adminActor_(token, adminToken, false);
    const f = filters_(rawFilters), size = 20;
    const rows = DB.readColumns(NotificationQueue.SHEET, ['notification_id', 'appointment_id', 'recipient_user_id', 'type', 'event_at', 'status', 'phase', 'attempts', 'expires_at', 'created_at', 'updated_at', 'sent_at', 'last_error'])
      .filter(row => (!forced || forced.indexOf(row.status) !== -1) && (!f.type || row.type === f.type) && (!f.status || row.status === f.status) &&
        (!f.start || row.created_at.slice(0, 10) >= f.start) && (!f.end || row.created_at.slice(0, 10) <= f.end));
    rows.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)) || String(b.notification_id).localeCompare(String(a.notification_id)));
    const pageRows = rows.slice((f.page - 1) * size, f.page * size);
    const users = pageRows.length ? new Map(DB.readColumns('USERS', ['user_id', 'name', 'email']).map(user => [user.user_id, user])) : new Map();
    const items = pageRows.map(row => {
      const user = users.get(row.recipient_user_id);
      return { id: row.notification_id, type: row.type, type_label: (EVENTS[SHORT_BY_TYPE[row.type]] || {}).label || row.type, status: row.status, attempts: Number(row.attempts) || 0,
        created_at: row.created_at, event_at: row.event_at, sent_at: row.sent_at || '', expires_at: row.expires_at || '', code: row.last_error || '', reason: reasonLabel_(row.last_error),
        recipient: user ? { name: String(user.name || '').split(/\s+/)[0], email_masked: maskEmail_(user.email) } : null,
        can_reprocess: row.status === 'failed' || row.status === 'uncertain', needs_decision: row.status === 'uncertain' };
    });
    return { items, page: f.page, total: rows.length, pages: Math.max(1, Math.ceil(rows.length / size)), filters: f };
  }
  const history = (token, adminToken, filters) => listQueue_(token, adminToken, filters, null);
  const issues = (token, adminToken, filters) => listQueue_(token, adminToken, filters, ['failed', 'uncertain']);

  /**
   * Reprocessamento controlado, item a item. Falha definitiva: nada foi enviado, elegível enquanto não expirar. Incerto: o envio
   * pode ter ocorrido; exige decisão explícita com motivo e ciência do risco de duplicidade. Nunca em lote; nunca para `sent`.
   */
  function reprocess(token, adminToken, opId, notificationId, payload) {
    const actor = adminActor_(token, adminToken, true);
    Security.limit('admin_notifications', actor.user_id, 20, 300, 200);
    const operationId = operationId_(opId);
    if (typeof notificationId !== 'string' || !/^ntf_[a-f0-9]{24}$/.test(notificationId)) Utils.throwError('Notificação inválida.', 'INVALID_INPUT');
    const input = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
    const reason = Validation.sanitizeText(input.reason || '', 300);
    const out = NotificationQueue.locked(10000, () => {
      if (DB.readColumns('ADMIN_AUDIT', ['operation_id', 'action']).some(row => row.operation_id === operationId && row.action === 'notifications_reprocess')) return { id: notificationId, replayed: true };
      const row = DB.readByKey(NotificationQueue.SHEET, 'notification_id', notificationId);
      if (!row) Utils.throwError('Notificação não encontrada.', 'NOT_FOUND');
      if (row.status !== 'failed' && row.status !== 'uncertain') Utils.throwError('Somente falhas e envios incertos podem ser reprocessados.', 'INVALID_STATE');
      if (row.expires_at && row.expires_at <= now_()) Utils.throwError('Este item expirou e não será reenviado.', 'EXPIRED');
      if (row.status === 'uncertain') {
        if (input.confirm_duplicate_risk !== true) Utils.throwError('Confirme que entende o risco de e-mail duplicado.', 'INVALID_INPUT');
        if (reason.length < 10) Utils.throwError('Informe o motivo da decisão (mínimo de 10 caracteres).', 'INVALID_INPUT');
      }
      const now = now_();
      DB.updateRowByKey(NotificationQueue.SHEET, 'notification_id', notificationId, { status: 'pending', phase: '', attempts: '0', next_attempt_at: '', scheduled_at: now, lease_id: '', processing_until: '', last_error: '', updated_at: now });
      SpreadsheetApp.flush();
      const position = DB.readColumns(NotificationQueue.SHEET, ['notification_id']).findIndex(item => item.notification_id === notificationId);
      NotificationQueue.lowerCursor(position >= 0 ? position + 2 : 2);
      AdminAudit.record('notifications_reprocess', actor.user_id, notificationId, { status: row.status, code: row.last_error }, { status: 'pending' }, reason, 'success', operationId);
      return { id: notificationId, replayed: false, previous_status: row.status };
    });
    if (!out.locked) Utils.throwError('Sistema ocupado. Tente novamente.', 'BUSY');
    return out.value;
  }

  function preview(token, adminToken, type) {
    adminActor_(token, adminToken, false);
    const queued = ALL.indexOf(type) !== -1;
    if (!queued && EmailTemplates.ACCOUNT_TYPES.indexOf(type) === -1) Utils.throwError('Tipo inválido.', 'INVALID_INPUT');
    // Dados fictícios (inclusive o código): nenhum código real é gerado, nada é enviado, nada é gravado.
    const rendered = EmailTemplates.render(type, EmailTemplates.sampleModel(type));
    return { type, label: queued ? EVENTS[type].label : ACCOUNT_LABELS[type], example: true, subject: rendered.subject, html: rendered.html, text: rendered.text };
  }

  /**
   * E-mail de teste: SOMENTE para a caixa verificada da própria conta administrativa autenticada (nunca um destinatário informado
   * pelo cliente — não é um relay). Respeita a política de ambiente (dry-run fora de produção) e não consome a reserva de autenticação.
   */
  function sendTest(token, adminToken, opId, type) {
    const actor = adminActor_(token, adminToken, true);
    Security.limit('admin_notifications_test', actor.user_id, 5, 600, 100);
    const operationId = operationId_(opId);
    if (ALL.indexOf(type) === -1) Utils.throwError('Tipo inválido.', 'INVALID_INPUT');
    const user = Users.findById(actor.user_id, true);
    if (!user || user.email_verified !== 'verified' || !EmailService.isValidAddress(user.email)) Utils.throwError('A conta administrativa precisa ter e-mail verificado para receber o teste.', 'INVALID_STATE');
    if (EmailService.budget(EmailService.quota()) < 1) Utils.throwError('Cota de e-mail insuficiente: a reserva de autenticação foi preservada.', 'QUOTA_RESERVE');
    const model = Object.assign(EmailTemplates.sampleModel(type), { first_name: user.name });
    const base = baseUrl();
    if (base) model.cta_url = base;
    const rendered = EmailTemplates.render(type, model);
    const result = EmailService.send({ to: String(user.email).toLowerCase(), subject: '[EXEMPLO] ' + rendered.subject, body: rendered.text, htmlBody: rendered.html });
    AdminAudit.record('notifications_test', actor.user_id, '', {}, { type, mode: result.mode || '', ok: result.ok }, '', result.ok ? 'success' : 'error', operationId);
    if (!result.ok) Utils.throwError('O provedor recusou o e-mail de teste.', 'PROVIDER_ERROR');
    return { mode: result.mode === 'dry_run' ? 'dry_run' : 'real', delivered_to_provider: result.mode !== 'dry_run', note: result.mode === 'dry_run'
      ? 'Ambiente sem envio real autorizado: nada foi enviado (simulação).' : 'Aceito pelo provedor. Isso não garante a chegada à caixa de entrada.' };
  }

  return { config, recordIntent, enqueueCommercial, engagementRow, enqueueEngagement, reconcile, runWorker, dailyMaintenance, diagnostics, gapReport, baseUrlSource: baseUrlSource_, overview, saveConfig, history, issues, reprocess, preview, sendTest, baseUrl, eventKey_,
    EVENTS, SHORT, COMMERCIAL, ENGAGE, HANDLER, TRIGGER_MINUTES_ALLOWED, BATCH_LIMIT, MAX_ATTEMPTS, RETRY_MINUTES, WORKER_LEASE_KEY, PAUSED_KEY, triggerInspection_, reasonLabel_ };
})();

/* ===================================================================== pontos de entrada (editor / gatilho) */
/* Funções terminadas em "_" são privadas no Apps Script: não podem ser chamadas por google.script.run (cliente). */

/** Gatilho temporal único e dedicado. Não cria gatilhos por cliente, profissional, agendamento ou e-mail. */
function processarNotificacoesEmail_() {
  DB.ensureInitialized();
  return Notifications.runWorker();
}

/** Executar uma vez no editor pela conta responsável (a mesma que envia e-mails). Idempotente: nunca duplica o gatilho. */
function instalarGatilhoNotificacoesEmail_() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) throw new Error('BUSY');
  try {
    const minutes = Number(PropertiesService.getScriptProperties().getProperty('NOTIFICATIONS_TRIGGER_MINUTES'));
    const every = Notifications.TRIGGER_MINUTES_ALLOWED.indexOf(minutes) !== -1 ? minutes : 1;
    const existing = ScriptApp.getProjectTriggers().filter(trigger => trigger.getHandlerFunction() === Notifications.HANDLER);
    let removed = 0;
    existing.slice(1).forEach(trigger => { ScriptApp.deleteTrigger(trigger); removed++; });
    if (!existing.length) ScriptApp.newTrigger(Notifications.HANDLER).timeBased().everyMinutes(every).create();
    PropertiesService.getScriptProperties().setProperty('NOTIF_TRIGGER_INSTALLED_AT', Utils.nowIso());
    return { installed: existing.length === 0, existing: existing.length, removed_duplicates: removed, every_minutes: every };
  } finally { lock.releaseLock(); }
}
function desinstalarGatilhoNotificacoesEmail_() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) throw new Error('BUSY');
  try {
    let removed = 0;
    ScriptApp.getProjectTriggers().filter(trigger => trigger.getHandlerFunction() === Notifications.HANDLER).forEach(trigger => { ScriptApp.deleteTrigger(trigger); removed++; });
    return { removed };
  } finally { lock.releaseLock(); }
}
/** Pausa o processamento sem apagar fila, marcadores ou configuração. Nada é descartado; itens vencem por expiração. */
function pausarNotificacoesEmail_() { PropertiesService.getScriptProperties().setProperty(Notifications.PAUSED_KEY, 'true'); return { paused: true }; }
function retomarNotificacoesEmail_() { PropertiesService.getScriptProperties().deleteProperty(Notifications.PAUSED_KEY); return { paused: false }; }
