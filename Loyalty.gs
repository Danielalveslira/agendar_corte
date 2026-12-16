/**
 * Loyalty.gs — programa de fidelidade (cartão por profissional).
 *
 * Princípios:
 *  - Um crédito por ATENDIMENTO CONCLUÍDO elegível. O identificador do evento é determinístico (escopo + atendimento), então retry, repetição
 *    de transição, manutenção ou reprocessamento nunca duplicam crédito. A fonte de verdade é o livro-razão LOYALTY_EVENTS + LOYALTY_REWARDS;
 *    o progresso é sempre DERIVADO deles (nunca de contador do navegador ou de cache).
 *  - Uma recompensa por ciclo (id determinístico: escopo + cliente + ciclo). A meta, o desconto, a validade e os serviços do ciclo ficam
 *    congelados (snapshot) na revisão em que o ciclo começou: alterar o programa só vale para o PRÓXIMO ciclo.
 *  - Sem crédito retroativo: só conta atendimento concluído enquanto o programa esteve ATIVO (intervalos derivados das revisões).
 *  - O desconto NÃO altera preço contratado nem pagamento da plataforma: o resgate é um registro auditável separado (valor original,
 *    desconto e valor final em centavos inteiros) e o profissional cobra o valor final ao registrar o recebimento (Payments.record confere).
 *  - Falha parcial é recuperável: cada passo é idempotente e `reconcile` refaz créditos/recompensas/eventos que faltem.
 * Funções terminadas em "Locked_" exigem o ScriptLock já retido pelo chamador (nunca adquirem um segundo lock).
 */
const Loyalty = (() => {
  const TARGET = { min: 2, max: 30 }, DISCOUNT = { min: 1, max: 100 }, VALIDITY = { min: 1, max: 365 }, MAX_SERVICES = 50;
  const PAGE_SIZES = [20, 50];
  const SWEEP_DAYS = 14;
  const NOTICE_WINDOW_DAYS = 3;
  const EVENT_COLUMNS = ['id', 'user_id', 'client_user_id', 'type', 'cycle', 'program_revision', 'appointment_id', 'reward_id', 'delta', 'created_at'];

  const digest_ = text => Security.digest(text).slice(0, 24);
  const eventId_ = (...parts) => 'lye_' + digest_(parts.join('|'));
  const rewardId_ = (userId, clientId, cycle) => 'lyr_' + digest_('reward|' + userId + '|' + clientId + '|' + cycle);
  const now_ = () => Utils.nowIso();
  const cents_ = value => (/^\d+(\.\d{1,2})?$/.test(String(value)) ? Math.round(Number(value) * 100) : null);
  const byCreated_ = (a, b) => String(a.created_at).localeCompare(String(b.created_at)) || String(a.id).localeCompare(String(b.id));

  /* ---------------------------------------------------------------- programa (revisões) */

  function normalize_(row) {
    let services = null;
    if (row.services_json) { try { const list = JSON.parse(row.services_json); services = Array.isArray(list) ? list.map(String) : null; } catch (_) { services = null; } }
    return { id: row.id, user_id: row.user_id, revision: Number(row.revision) || 0, status: row.status, target: Number(row.target) || 0, discount_percent: Number(row.discount_percent) || 0,
      validity_days: Number(row.validity_days) || 0, services, active_since: row.active_since || '', created_at: row.created_at || '' };
  }
  const programsOf_ = userId => DB.readAll('LOYALTY_PROGRAMS').filter(row => row.user_id === userId).map(normalize_).sort((a, b) => a.revision - b.revision);
  const currentOf_ = list => (list.length ? list[list.length - 1] : null);
  const participates_ = (program, serviceId) => !program.services || program.services.indexOf(String(serviceId || '')) !== -1;
  /** Intervalos em que o programa esteve ativo, derivados das revisões. Crédito só existe dentro deles (nunca retroativo). */
  function intervals_(list) {
    const out = [];
    let from = null;
    for (const program of list) {
      if (program.status === 'active') { if (from === null) from = program.active_since || program.created_at; } else if (from !== null) { out.push([from, program.created_at]); from = null; }
    }
    if (from !== null) out.push([from, '9999-12-31T00:00:00']);
    return out;
  }
  const inIntervals_ = (list, iso) => !!iso && intervals_(list).some(range => String(iso) >= range[0] && String(iso) < range[1]);
  const revisionOf_ = (list, revision) => list.find(program => program.revision === revision) || null;

  /* ---------------------------------------------------------------- livro-razão e estado do ciclo */

  const ledger_ = (userId, clientId) => DB.readColumns('LOYALTY_EVENTS', EVENT_COLUMNS).filter(event => event.user_id === userId && (!clientId || event.client_user_id === clientId));
  /** Estado derivado: ciclo atual, créditos válidos nele (créditos − estornos), revisão que o congelou e se a recompensa do ciclo já foi emitida. */
  function stateOf_(events) {
    const credits = events.filter(event => event.type === 'credit');
    if (!credits.length) return { cycle: 0, count: 0, revision: 0, issued: false, last: null };
    const cycle = Math.max(...credits.map(event => Number(event.cycle) || 0));
    const inCycle = credits.filter(event => Number(event.cycle) === cycle).sort(byCreated_);
    const reversed = events.filter(event => event.type === 'reversal' && Number(event.cycle) === cycle).length;
    return { cycle, count: Math.max(0, inCycle.length - reversed), revision: Number(inCycle[0].program_revision) || 0,
      issued: events.some(event => event.type === 'reward_issued' && Number(event.cycle) === cycle), last: inCycle[inCycle.length - 1] };
  }

  /** Emite (idempotente) a recompensa do ciclo quando a meta foi atingida. Ordem: recompensa e depois evento; refazer completa o que faltar. */
  function settleLocked_(userId, clientId) {
    const events = ledger_(userId, clientId), state = stateOf_(events);
    if (!state.cycle || state.issued) return null;
    const program = revisionOf_(programsOf_(userId), state.revision);
    if (!program || state.count < program.target) return null;
    const id = rewardId_(userId, clientId, state.cycle), now = now_();
    if (!DB.readByKey('LOYALTY_REWARDS', 'id', id)) {
      DB.appendRows('LOYALTY_REWARDS', [{ id, user_id: userId, client_user_id: clientId, cycle: String(state.cycle), program_revision: String(program.revision), discount_percent: String(program.discount_percent),
        services_json: program.services ? JSON.stringify(program.services) : '', origin_appointment_id: state.last ? state.last.appointment_id : '', issued_at: now,
        expires_at: NotificationQueue.shift(now, program.validity_days * 1440), status: 'available', redeemed_at: '', redeemed_appointment_id: '', original_cents: '', discount_cents: '', final_cents: '',
        redeemed_by: '', operation_id: '', note: '', notified_at: '' }]);
    }
    const eventId = eventId_('reward_issued', userId, clientId, state.cycle);
    if (!DB.readByKey('LOYALTY_EVENTS', 'id', eventId)) {
      DB.appendRows('LOYALTY_EVENTS', [{ id: eventId, user_id: userId, client_user_id: clientId, type: 'reward_issued', cycle: String(state.cycle), program_revision: String(program.revision),
        appointment_id: state.last ? state.last.appointment_id : '', reward_id: id, delta: '0', reason: '', operation_id: '', created_at: now }]);
    }
    SpreadsheetApp.flush();
    return { id, cycle: state.cycle };
  }

  /**
   * Registra o crédito de UM atendimento concluído (chamar com o lock do atendimento retido; nunca lança para o fluxo do atendimento).
   * Devolve {credited, reason?, reward?}. Idempotente por (escopo, atendimento).
   */
  function creditLocked_(apt) {
    if (!Engagement.loyaltyOn()) return { credited: false, reason: 'MODULE_DISABLED' };
    if (!apt || apt.status !== 'completed' || !apt.client_user_id || !apt.user_id) return { credited: false, reason: 'NOT_ELIGIBLE' };
    const list = programsOf_(apt.user_id), program = currentOf_(list);
    if (!program || program.status !== 'active') return { credited: false, reason: 'PROGRAM_INACTIVE' };
    if (!inIntervals_(list, apt.completed_at || apt.status_changed_at || '')) return { credited: false, reason: 'BEFORE_ACTIVATION' };
    if (!participates_(program, apt.service_id)) return { credited: false, reason: 'SERVICE_NOT_PARTICIPATING' };
    const id = eventId_('credit', apt.user_id, apt.appointment_id);
    if (DB.readByKey('LOYALTY_EVENTS', 'id', id)) { settleLocked_(apt.user_id, apt.client_user_id); return { credited: false, reason: 'ALREADY_CREDITED' }; }
    settleLocked_(apt.user_id, apt.client_user_id);          // recompensa pendente de uma falha anterior é emitida ANTES de abrir o próximo ciclo
    const state = stateOf_(ledger_(apt.user_id, apt.client_user_id));
    const open = state.cycle && !state.issued;
    DB.appendRows('LOYALTY_EVENTS', [{ id, user_id: apt.user_id, client_user_id: apt.client_user_id, type: 'credit', cycle: String(open ? state.cycle : state.cycle + 1),
      program_revision: String(open ? state.revision : program.revision), appointment_id: apt.appointment_id, reward_id: '', delta: '1', reason: '', operation_id: '', created_at: now_() }]);
    SpreadsheetApp.flush();
    const reward = settleLocked_(apt.user_id, apt.client_user_id);
    return { credited: true, reward: reward ? reward.id : '' };
  }
  /** Gancho do ciclo de vida: nunca lança. Falha aqui é curada pela reconciliação (o crédito é idempotente). */
  function onCompleted(apt) {
    try { return creditLocked_(apt); } catch (error) {
      console.warn(JSON.stringify({ event: 'loyalty_credit_failed', error_type: error && error.name || 'Error' }));
      return { credited: false, reason: 'ERROR' };
    }
  }

  /* ---------------------------------------------------------------- reconciliação (créditos/recompensas/eventos que faltem) */

  /**
   * Refaz o que uma falha parcial deixou para trás. dryRun=true só conta. Escopo temporal: atendimentos concluídos nos últimos `sinceDays`
   * (padrão 14; 0 = sem limite, uso administrativo). Nunca cria crédito fora dos intervalos de programa ativo nem para serviço não participante.
   */
  function reconcileLocked_(dryRun, sinceDays) {
    const report = { dry_run: dryRun !== false, scanned: 0, missing_credits: 0, credited: 0, missing_rewards: 0, rewards_issued: 0, missing_redeem_events: 0, redeem_events_added: 0 };
    if (!Engagement.loyaltyOn()) { report.skipped = 'MODULE_DISABLED'; return report; }
    const programs = new Map();
    DB.readAll('LOYALTY_PROGRAMS').map(normalize_).forEach(program => { const list = programs.get(program.user_id) || []; list.push(program); programs.set(program.user_id, list); });
    programs.forEach(list => list.sort((a, b) => a.revision - b.revision));
    const since = sinceDays > 0 ? Utils.addDays(Utils.todayStr(), -sinceDays) + 'T00:00:00' : '';
    const credited = new Set(DB.readColumns('LOYALTY_EVENTS', ['type', 'user_id', 'appointment_id']).filter(event => event.type === 'credit').map(event => event.user_id + '|' + event.appointment_id));
    const missing = DB.readColumns('APPOINTMENTS', ['appointment_id', 'user_id', 'client_user_id', 'status', 'service_id', 'completed_at', 'status_changed_at'])
      .filter(apt => {
        if (apt.status !== 'completed' || !apt.client_user_id || !programs.has(apt.user_id)) return false;
        report.scanned++;
        const at = apt.completed_at || apt.status_changed_at || '';
        if (since && at < since) return false;
        const list = programs.get(apt.user_id), program = currentOf_(list);
        return !!program && program.status === 'active' && inIntervals_(list, at) && participates_(program, apt.service_id) && !credited.has(apt.user_id + '|' + apt.appointment_id);
      })
      .sort((a, b) => String(a.completed_at || a.status_changed_at).localeCompare(String(b.completed_at || b.status_changed_at)) || String(a.appointment_id).localeCompare(String(b.appointment_id)));
    report.missing_credits = missing.length;
    // Ciclos que já atingiram a meta sem recompensa emitida.
    const byClient = new Map();
    DB.readColumns('LOYALTY_EVENTS', EVENT_COLUMNS).forEach(event => { const key = event.user_id + '|' + event.client_user_id; const list = byClient.get(key) || []; list.push(event); byClient.set(key, list); });
    const pendingRewards = [];
    byClient.forEach((events, key) => {
      const state = stateOf_(events);
      if (!state.cycle || state.issued) return;
      const [userId] = key.split('|'), program = revisionOf_(programs.get(userId) || [], state.revision);
      if (program && state.count >= program.target) pendingRewards.push(key);
    });
    report.missing_rewards = pendingRewards.length;
    // Resgates gravados na recompensa cujo evento não foi escrito.
    const redeemEvents = new Set(DB.readColumns('LOYALTY_EVENTS', ['type', 'reward_id']).filter(event => event.type === 'redeem').map(event => event.reward_id));
    const rewards = DB.readAll('LOYALTY_REWARDS');
    const orphanRedeems = rewards.filter(reward => reward.status === 'redeemed' && !redeemEvents.has(reward.id));
    report.missing_redeem_events = orphanRedeems.length;
    if (report.dry_run) return report;
    for (const apt of missing) { const out = creditLocked_(Object.assign({}, apt, { status: 'completed' })); if (out.credited) report.credited++; }
    for (const key of pendingRewards) { const [userId, clientId] = key.split('|'); if (settleLocked_(userId, clientId)) report.rewards_issued++; }
    for (const reward of orphanRedeems) {
      DB.appendRows('LOYALTY_EVENTS', [{ id: eventId_('redeem', reward.id), user_id: reward.user_id, client_user_id: reward.client_user_id, type: 'redeem', cycle: reward.cycle, program_revision: reward.program_revision,
        appointment_id: reward.redeemed_appointment_id, reward_id: reward.id, delta: '0', reason: 'reconciled', operation_id: reward.operation_id, created_at: reward.redeemed_at || now_() }]);
      report.redeem_events_added++;
    }
    if (report.redeem_events_added) SpreadsheetApp.flush();
    return report;
  }
  /** Simulação ou aplicação sob lock próprio (uso administrativo/editor). */
  function reconcile(dryRun, sinceDays) {
    const out = NotificationQueue.locked(10000, () => reconcileLocked_(dryRun, sinceDays));
    return out.locked ? out.value : { skipped: 'LOCK_BUSY' };
  }
  /** Persiste a expiração de recompensas vencidas (a leitura já as trata como expiradas). */
  function expireDue() {
    const now = now_();
    const changed = DB.updateRowsWhere('LOYALTY_REWARDS', reward => reward.status === 'available' && reward.expires_at && String(reward.expires_at) <= now, () => ({ status: 'expired' }));
    if (changed.length) {
      DB.appendRows('LOYALTY_EVENTS', changed.map(reward => ({ id: eventId_('expire', reward.id), user_id: reward.user_id, client_user_id: reward.client_user_id, type: 'expire', cycle: reward.cycle,
        program_revision: reward.program_revision, appointment_id: '', reward_id: reward.id, delta: '0', reason: 'validity_ended', operation_id: '', created_at: now })));
    }
    return changed.length;
  }
  /** Enfileira (fora do lock de atendimento) o aviso das recompensas recém-emitidas. Idempotente por recompensa. */
  function drain() {
    if (!Engagement.loyaltyOn()) return { queued: 0 };
    const out = NotificationQueue.locked(10000, () => {
      const since = Utils.addDays(Utils.todayStr(), -NOTICE_WINDOW_DAYS), now = now_();
      const fresh = DB.readAll('LOYALTY_REWARDS').filter(reward => reward.status === 'available' && !reward.notified_at && String(reward.issued_at).slice(0, 10) >= since);
      const built = fresh.map(reward => ({ reward, row: Notifications.engagementRow('loyalty_reward', reward.client_user_id, 'loyalty:reward:' + reward.id, { r: reward.id, u: reward.user_id }, reward.expires_at) })).filter(item => item.row);
      const stored = NotificationQueue.materialize(built.map(item => item.row));
      built.forEach(item => DB.updateRowByKey('LOYALTY_REWARDS', 'id', item.reward.id, { notified_at: now }));
      return { queued: stored.created, deduped: stored.deduped };
    });
    return out.locked ? out.value : { queued: 0, skipped: 'LOCK_BUSY' };
  }
  function dailyMaintenance() {
    const out = { expired: 0, credited: 0, queued: 0 };
    if (!Engagement.loyaltyOn()) return out;
    try { out.expired = expireDue(); } catch (_) { /* melhor esforço */ }
    try { const done = reconcile(false, SWEEP_DAYS); out.credited = done.credited || 0; } catch (_) { /* melhor esforço */ }
    try { out.queued = drain().queued || 0; } catch (_) { /* melhor esforço */ }
    return out;
  }
  /** Revalidação imediatamente antes do envio do aviso de recompensa. */
  function checkRewardNotice(payload, recipient) {
    if (!Engagement.loyaltyOn()) return { reason: 'MODULE_DISABLED' };
    const reward = DB.readByKey('LOYALTY_REWARDS', 'id', payload.r);
    if (!reward || reward.client_user_id !== recipient.user_id) return { reason: 'REWARD_UNAVAILABLE' };
    if (reward.status !== 'available' || (reward.expires_at && String(reward.expires_at) <= now_())) return { reason: 'REWARD_UNAVAILABLE' };
    const pro = Users.findById(reward.user_id, true);
    if (!pro) return { reason: 'PROFESSIONAL_UNAVAILABLE' };
    return { model: { professional_name: pro.name, discount_percent: Number(reward.discount_percent), valid_until: String(reward.expires_at).slice(0, 10) } };
  }

  /* ---------------------------------------------------------------- visões */

  const effectiveStatus_ = (reward, now) => (reward.status === 'available' && reward.expires_at && String(reward.expires_at) <= now ? 'expired' : reward.status);
  function serviceNames_(userId) {
    try { return new Map(Rules.adminServices(userId).map(item => [item.id, item.name])); } catch (_) { return new Map(); }
  }
  function servicesLabel_(services, names) { return services ? services.map(id => names.get(id) || 'Serviço removido') : null; }
  function programView_(program, names) {
    return program ? { revision: program.revision, status: program.status, target: program.target, discount_percent: program.discount_percent, validity_days: program.validity_days,
      services: program.services ? program.services.map(id => ({ id, name: names.get(id) || 'Serviço removido' })) : 'all', active_since: program.active_since } : null;
  }
  function rewardView_(reward, now, names) {
    let services = null;
    try { services = reward.services_json ? JSON.parse(reward.services_json) : null; } catch (_) { services = null; }
    return { id: reward.id, discount_percent: Number(reward.discount_percent), issued_at: reward.issued_at, expires_at: reward.expires_at, status: effectiveStatus_(reward, now),
      services: servicesLabel_(services, names), redeemed_at: reward.redeemed_at || '', original_cents: reward.original_cents === '' ? null : Number(reward.original_cents),
      discount_cents: reward.discount_cents === '' ? null : Number(reward.discount_cents), final_cents: reward.final_cents === '' ? null : Number(reward.final_cents) };
  }

  /** Cartões do próprio cliente, agrupados por profissional. Nada de outro usuário; nada de dados de pagamento. */
  function myCards(token) {
    const user = Auth.requireAuth(token);
    const now = now_();
    const events = DB.readColumns('LOYALTY_EVENTS', EVENT_COLUMNS).filter(event => event.client_user_id === user.user_id);
    const rewards = DB.readAll('LOYALTY_REWARDS').filter(reward => reward.client_user_id === user.user_id);
    const proIds = new Set(events.map(event => event.user_id).concat(rewards.map(reward => reward.user_id)));
    DB.readColumns('APPOINTMENTS', ['client_user_id', 'user_id', 'status']).forEach(apt => { if (apt.client_user_id === user.user_id && ['completed', 'scheduled', 'confirmed'].indexOf(apt.status) !== -1) proIds.add(apt.user_id); });
    const programs = new Map();
    DB.readAll('LOYALTY_PROGRAMS').map(normalize_).forEach(program => { const list = programs.get(program.user_id) || []; list.push(program); programs.set(program.user_id, list); });
    const cards = [];
    for (const proId of proIds) {
      const list = (programs.get(proId) || []).sort((a, b) => a.revision - b.revision), current = currentOf_(list);
      const mineEvents = events.filter(event => event.user_id === proId), mineRewards = rewards.filter(reward => reward.user_id === proId);
      if (!current && !mineEvents.length && !mineRewards.length) continue;
      if (current && current.status !== 'active' && !mineEvents.length && !mineRewards.length) continue;
      const pro = Users.findById(proId);
      if (!pro) continue;
      const names = serviceNames_(proId), state = stateOf_(mineEvents), snapshot = state.cycle && !state.issued ? revisionOf_(list, state.revision) : null;
      const shown = snapshot || current;
      cards.push({ professional: { name: pro.name, slug: pro.slug }, program: programView_(current, names), active: !!current && current.status === 'active',
        progress: { count: state.cycle && !state.issued ? state.count : 0, target: shown ? shown.target : 0, cycle: state.cycle && !state.issued ? state.cycle : state.cycle + 1 },
        rewards: mineRewards.sort((a, b) => String(b.issued_at).localeCompare(String(a.issued_at))).slice(0, 10).map(reward => rewardView_(reward, now, names)),
        history: mineEvents.filter(event => ['credit', 'reward_issued', 'redeem', 'expire'].indexOf(event.type) !== -1).sort((a, b) => byCreated_(b, a)).slice(0, 10)
          .map(event => ({ type: event.type, at: event.created_at })) });
    }
    return { features: Engagement.features(), cards };
  }

  /* ---------------------------------------------------------------- profissional */

  function stats_(userId, now) {
    const events = ledger_(userId), byClient = new Map();
    events.forEach(event => { const list = byClient.get(event.client_user_id) || []; list.push(event); byClient.set(event.client_user_id, list); });
    let inProgress = 0;
    byClient.forEach(list => { const state = stateOf_(list); if (state.cycle && !state.issued && state.count > 0) inProgress++; });
    const rewards = DB.readAll('LOYALTY_REWARDS').filter(reward => reward.user_id === userId);
    const counts = { available: 0, redeemed: 0, expired: 0, revoked: 0 };
    let expiring = 0;
    const soon = NotificationQueue.shift(now, 7 * 1440);
    rewards.forEach(reward => { const status = effectiveStatus_(reward, now); counts[status] = (counts[status] || 0) + 1; if (status === 'available' && String(reward.expires_at) <= soon) expiring++; });
    return { participants: byClient.size, in_progress: inProgress, rewards: counts, expiring_soon: expiring };
  }
  function program(token) {
    const user = Auth.requireProfessional(token);
    const list = programsOf_(user.user_id), current = currentOf_(list), names = serviceNames_(user.user_id);
    return { enabled_module: Engagement.loyaltyOn(), program: programView_(current, names), revision: current ? current.revision : 0,
      services: Array.from(names.entries()).map(([id, name]) => ({ id, name })), bounds: { target: TARGET, discount_percent: DISCOUNT, validity_days: VALIDITY }, stats: stats_(user.user_id, now_()) };
  }
  function saveProgram(token, payload) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) Utils.throwError('Dados inválidos.', 'INVALID_INPUT');
    const requestId = Engagement.requestId_(payload.request_id);
    if (typeof payload.enabled !== 'boolean') Utils.throwError('Dados inválidos.', 'INVALID_INPUT');
    const expected = Number(payload.expected_revision);
    if (!Number.isInteger(expected) || expected < 0) Utils.throwError('Dados inválidos.', 'INVALID_INPUT');
    return Engagement.withLock_(() => {
      const user = Auth.requireProfessional(token);
      Engagement.requireFeature_('loyalty');
      Security.limit('loyalty_program', user.user_id, 20, 600, 100);
      const list = programsOf_(user.user_id), current = currentOf_(list), names = serviceNames_(user.user_id);
      const replay = DB.readAll('LOYALTY_PROGRAMS').find(row => row.user_id === user.user_id && row.operation_id === requestId);
      if (replay) return { program: programView_(normalize_(replay), names), replayed: true };
      if ((current ? current.revision : 0) !== expected) Utils.throwError('O programa foi alterado em outra sessão. Recarregue antes de salvar.', 'STALE_ACTION');
      const int = (value, bounds, label) => { const n = Number(value); if (!Number.isInteger(n) || n < bounds.min || n > bounds.max) Utils.throwError(label + ' deve ser um número inteiro entre ' + bounds.min + ' e ' + bounds.max + '.', 'INVALID_INPUT'); return n; };
      let next;
      if (!payload.enabled) {
        if (!current) Utils.throwError('Configure o programa antes de desativá-lo.', 'INVALID_INPUT');
        next = Object.assign({}, current, { status: 'inactive' });
      } else {
        const target = int(payload.target, TARGET, 'Atendimentos necessários'), discount = int(payload.discount_percent, DISCOUNT, 'Desconto'), validity = int(payload.validity_days, VALIDITY, 'Validade');
        let services = null;
        if (payload.services !== 'all') {
          if (!Array.isArray(payload.services) || !payload.services.length || payload.services.length > MAX_SERVICES) Utils.throwError('Selecione ao menos um serviço participante.', 'INVALID_INPUT');
          services = Array.from(new Set(payload.services.map(String)));
          if (services.some(id => !names.has(id))) Utils.throwError('Serviço participante inválido.', 'INVALID_INPUT');
        }
        next = { status: 'active', target, discount_percent: discount, validity_days: validity, services };
      }
      const changedRules = !!current && payload.enabled && (current.target !== next.target || current.discount_percent !== next.discount_percent || current.validity_days !== next.validity_days
        || JSON.stringify(current.services || null) !== JSON.stringify(next.services || null));
      if (changedRules) {
        const inProgress = stats_(user.user_id, now_()).in_progress;
        if (inProgress > 0 && payload.confirm_in_progress !== true) Utils.throwError(inProgress + ' cliente(s) têm cartão em andamento. As novas regras valerão só a partir do próximo ciclo de cada um; confirme para salvar.', 'CONFIRMATION_REQUIRED');
      }
      const now = now_(), revision = (current ? current.revision : 0) + 1;
      const wasActive = !!current && current.status === 'active';
      const row = { id: Utils.generateId('lyp'), user_id: user.user_id, revision: String(revision), status: next.status, target: String(next.target), discount_percent: String(next.discount_percent),
        validity_days: String(next.validity_days), services_json: next.services ? JSON.stringify(next.services) : '', active_since: next.status === 'active' ? (wasActive ? current.active_since || current.created_at : now) : (current ? current.active_since : ''),
        created_at: now, created_by: user.user_id, operation_id: requestId };
      DB.appendRows('LOYALTY_PROGRAMS', [row]);
      SpreadsheetApp.flush();
      AdminAudit.record('loyalty_program_saved', user.user_id, user.user_id, current ? { revision: current.revision, status: current.status, target: current.target, discount_percent: current.discount_percent, validity_days: current.validity_days } : {},
        { revision, status: next.status, target: next.target, discount_percent: next.discount_percent, validity_days: next.validity_days, services: next.services ? next.services.length : 'all' }, '', 'success', requestId);
      return { program: programView_(normalize_(row), names), replayed: false };
    });
  }

  /** Clientes participantes do próprio escopo: progresso do ciclo, recompensas e último crédito. Paginado no servidor. */
  function clients(token, filters) {
    const user = Auth.requireProfessional(token);
    const f = filters && typeof filters === 'object' && !Array.isArray(filters) ? filters : {};
    const now = now_(), list = programsOf_(user.user_id);
    const byClient = new Map();
    ledger_(user.user_id).forEach(event => { const items = byClient.get(event.client_user_id) || []; items.push(event); byClient.set(event.client_user_id, items); });
    const rewards = new Map();
    DB.readAll('LOYALTY_REWARDS').filter(reward => reward.user_id === user.user_id).forEach(reward => { const items = rewards.get(reward.client_user_id) || []; items.push(reward); rewards.set(reward.client_user_id, items); });
    const names = new Map(DB.readColumns('USERS', ['user_id', 'name']).map(row => [row.user_id, row.name]));
    const query = String(f.query || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim().slice(0, 100);
    let rows = Array.from(byClient.entries()).map(([clientId, events]) => {
      const state = stateOf_(events), snapshot = state.cycle && !state.issued ? revisionOf_(list, state.revision) : null, mine = rewards.get(clientId) || [];
      const available = mine.filter(reward => effectiveStatus_(reward, now) === 'available').length;
      const lastCredit = events.filter(event => event.type === 'credit').sort(byCreated_).pop();
      return { client_id: clientId, name: names.get(clientId) || 'Cliente', progress: state.cycle && !state.issued ? state.count : 0, target: snapshot ? snapshot.target : (currentOf_(list) ? currentOf_(list).target : 0),
        cycle: state.cycle && !state.issued ? state.cycle : state.cycle + 1, rewards_available: available, rewards_redeemed: mine.filter(reward => reward.status === 'redeemed').length,
        last_credit_at: lastCredit ? lastCredit.created_at : '' };
    });
    if (query) rows = rows.filter(row => row.name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().indexOf(query) !== -1);
    const filter = ['available', 'in_progress'].indexOf(f.filter) !== -1 ? f.filter : '';
    if (filter === 'available') rows = rows.filter(row => row.rewards_available > 0);
    if (filter === 'in_progress') rows = rows.filter(row => row.progress > 0);
    rows.sort((a, b) => b.rewards_available - a.rewards_available || b.progress - a.progress || a.name.localeCompare(b.name, 'pt-BR') || a.client_id.localeCompare(b.client_id));
    const size = PAGE_SIZES.indexOf(Number(f.limit)) !== -1 ? Number(f.limit) : 20;
    const pages = Math.max(1, Math.ceil(rows.length / size)), page = Math.min(pages, Math.max(1, Math.floor(Number(f.page)) || 1));
    return { items: rows.slice((page - 1) * size, page * size), page, pages, total: rows.length };
  }

  /** Cartão de UM cliente do escopo do profissional (para o detalhe em Clientes). */
  function cardForClient(proId, clientId) {
    const now = now_(), list = programsOf_(proId), current = currentOf_(list), names = serviceNames_(proId);
    const events = ledger_(proId, clientId), state = stateOf_(events);
    const snapshot = state.cycle && !state.issued ? revisionOf_(list, state.revision) : null, shown = snapshot || current;
    const rewards = DB.readAll('LOYALTY_REWARDS').filter(reward => reward.user_id === proId && reward.client_user_id === clientId).sort((a, b) => String(b.issued_at).localeCompare(String(a.issued_at))).slice(0, 10);
    return { enabled: !!current && current.status === 'active', program: programView_(current, names), progress: { count: state.cycle && !state.issued ? state.count : 0, target: shown ? shown.target : 0 },
      rewards: rewards.map(reward => rewardView_(reward, now, names)), history: events.filter(event => ['credit', 'reward_issued', 'redeem', 'expire', 'reversal'].indexOf(event.type) !== -1).sort((a, b) => byCreated_(b, a)).slice(0, 10).map(event => ({ type: event.type, at: event.created_at })) };
  }

  /* ---------------------------------------------------------------- resgate (ajuste separado do pagamento) */

  const startOf_ = apt => String(apt.appointment_date || '') + 'T' + String(apt.start_time || '00:00');
  /** Por que esta recompensa NÃO pode ser usada neste atendimento ('' = pode). Regra única usada na listagem e no resgate. */
  function ineligibleReason_(reward, apt, now) {
    if (reward.client_user_id !== apt.client_user_id) return 'CLIENT_MISMATCH';
    if (reward.user_id !== apt.user_id) return 'SCOPE_MISMATCH';
    if (effectiveStatus_(reward, now) !== 'available') return 'NOT_AVAILABLE';
    let services = null;
    try { services = reward.services_json ? JSON.parse(reward.services_json) : null; } catch (_) { services = null; }
    if (services && services.indexOf(String(apt.service_id || '')) === -1) return 'SERVICE_NOT_PARTICIPATING';
    if (reward.origin_appointment_id === apt.appointment_id) return 'SAME_APPOINTMENT';
    const origin = reward.origin_appointment_id ? DB.readByKey('APPOINTMENTS', 'appointment_id', reward.origin_appointment_id) : null;
    if (origin && startOf_(apt) <= startOf_(origin)) return 'NOT_LATER_APPOINTMENT';
    return '';
  }
  const REASON_TEXT = { CLIENT_MISMATCH: 'A recompensa pertence a outro cliente.', SCOPE_MISMATCH: 'A recompensa pertence a outro profissional.', NOT_AVAILABLE: 'A recompensa não está disponível (já usada, vencida ou revogada).',
    SERVICE_NOT_PARTICIPATING: 'Este serviço não participa da recompensa.', SAME_APPOINTMENT: 'A recompensa gerada por um atendimento só vale para um atendimento posterior.',
    NOT_LATER_APPOINTMENT: 'A recompensa só vale para um atendimento posterior ao que a gerou.' };

  function ownAppointment_(user, appointmentId) {
    const id = Validation.requireString(appointmentId, 'agendamento', 3, 80);
    const apt = DB.readByKey('APPOINTMENTS', 'appointment_id', id);
    if (!apt || apt.user_id !== user.user_id) Utils.throwError('Agendamento não encontrado.', 'NOT_FOUND');
    return apt;
  }
  /** Para o profissional, no atendimento: recompensas aplicáveis do cliente e benefício já aplicado (se houver). Somente leitura. */
  function rewardsForAppointment(token, appointmentId) {
    const user = Auth.requireProfessional(token);
    const apt = ownAppointment_(user, appointmentId), now = now_(), names = serviceNames_(user.user_id);
    const applied = DB.readByKey('LOYALTY_REWARDS', 'redeemed_appointment_id', apt.appointment_id);
    const benefit = applied && applied.status === 'redeemed' ? rewardView_(applied, now, names) : null;
    const price = cents_(apt.service_price);
    const eligible = !apt.client_user_id || !Engagement.loyaltyOn() ? [] : DB.readAll('LOYALTY_REWARDS').filter(reward => reward.user_id === user.user_id && reward.client_user_id === apt.client_user_id && !ineligibleReason_(reward, apt, now))
      .sort((a, b) => String(a.expires_at).localeCompare(String(b.expires_at)))
      .map(reward => Object.assign(rewardView_(reward, now, names), price === null ? {} : { preview: previewOf_(price, Number(reward.discount_percent)) }));
    const paid = !!DB.readByKey('PAYMENTS', 'appointment_id', apt.appointment_id);
    return { enabled: Engagement.loyaltyOn(), appointment_id: apt.appointment_id, completed: apt.status === 'completed', payment_recorded: paid, price_cents: price, rewards: eligible, benefit };
  }
  function previewOf_(originalCents, percent) {
    const discount = Math.round(originalCents * percent / 100);
    return { original_cents: originalCents, discount_cents: discount, final_cents: Math.max(0, originalCents - discount) };
  }
  /**
   * Resgate: confirmado só aqui, no servidor, com a recompensa e o atendimento revalidados. Um benefício por atendimento, uma vez por
   * recompensa (guarda atômica sob o ScriptLock + escrita condicional), idempotente por request_id. Não altera preço nem pagamento.
   */
  function redeem(token, payload) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) Utils.throwError('Dados inválidos.', 'INVALID_INPUT');
    const requestId = Engagement.requestId_(payload.request_id);
    const rewardIdInput = Validation.requireString(payload.reward_id, 'recompensa', 3, 80);
    return Engagement.withLock_(() => {
      const user = Auth.requireProfessional(token);
      Engagement.requireFeature_('loyalty');
      Security.limit('loyalty_redeem', user.user_id, 30, 600, 300);
      const apt = ownAppointment_(user, payload.appointment_id), now = now_(), names = serviceNames_(user.user_id);
      const replay = DB.readByKey('LOYALTY_REWARDS', 'operation_id', requestId);
      if (replay && replay.user_id === user.user_id) {
        if (replay.id !== rewardIdInput || replay.redeemed_appointment_id !== apt.appointment_id) Utils.throwError('Solicitação já utilizada.', 'REQUEST_USED');
        return { reward: rewardView_(replay, now, names), replayed: true };
      }
      if (apt.status !== 'completed') Utils.throwError('Conclua o atendimento antes de aplicar o benefício.', 'INVALID_STATUS');
      if (!apt.client_user_id) Utils.throwError('Atendimento sem cliente vinculado.', 'INVALID_STATUS');
      const reward = DB.readByKey('LOYALTY_REWARDS', 'id', rewardIdInput);
      if (!reward || reward.user_id !== user.user_id) Utils.throwError('Recompensa não encontrada.', 'NOT_FOUND');
      const why = ineligibleReason_(reward, apt, now);
      if (why) Utils.throwError(REASON_TEXT[why] || 'Recompensa indisponível.', why === 'NOT_AVAILABLE' ? 'REWARD_UNAVAILABLE' : 'INVALID_STATUS');
      const existing = DB.readByKey('LOYALTY_REWARDS', 'redeemed_appointment_id', apt.appointment_id);
      if (existing && existing.status === 'redeemed') Utils.throwError('Este atendimento já recebeu um benefício de fidelidade.', 'BENEFIT_ALREADY_APPLIED');
      if (DB.readByKey('PAYMENTS', 'appointment_id', apt.appointment_id)) Utils.throwError('O recebimento deste atendimento já foi registrado. O benefício precisa ser informado antes da cobrança.', 'PAYMENT_EXISTS');
      const price = cents_(apt.service_price);
      if (price === null || price <= 0) Utils.throwError('O atendimento não tem valor registrado para calcular o desconto.', 'PRICE_UNAVAILABLE');
      const values = previewOf_(price, Number(reward.discount_percent));
      const outcome = DB.updateRowByKeyIf('LOYALTY_REWARDS', 'id', reward.id, { status: 'redeemed', redeemed_at: now, redeemed_appointment_id: apt.appointment_id, original_cents: String(values.original_cents),
        discount_cents: String(values.discount_cents), final_cents: String(values.final_cents), redeemed_by: user.user_id, operation_id: requestId }, fresh => fresh.status === 'available');
      if (outcome.status !== 'updated') Utils.throwError('A recompensa acabou de ser usada.', 'REWARD_UNAVAILABLE');
      DB.appendRows('LOYALTY_EVENTS', [{ id: eventId_('redeem', reward.id), user_id: user.user_id, client_user_id: apt.client_user_id, type: 'redeem', cycle: reward.cycle, program_revision: reward.program_revision,
        appointment_id: apt.appointment_id, reward_id: reward.id, delta: '0', reason: '', operation_id: requestId, created_at: now }]);
      SpreadsheetApp.flush();
      Security.audit('loyalty_redeemed', reward.id);
      return { reward: rewardView_(outcome.row, now, names), replayed: false };
    });
  }
  /** Consulta (para Payments.record): benefício aplicado a um atendimento. */
  function benefitFor(appointmentId) {
    const reward = DB.readByKey('LOYALTY_REWARDS', 'redeemed_appointment_id', appointmentId);
    if (!reward || reward.status !== 'redeemed') return null;
    return { reward_id: reward.id, discount_percent: Number(reward.discount_percent), original_cents: Number(reward.original_cents), discount_cents: Number(reward.discount_cents), final_cents: Number(reward.final_cents) };
  }

  /* ---------------------------------------------------------------- superadmin */

  function adminSummary(startDate) {
    const now = now_(), since = (startDate || Utils.addDays(Utils.todayStr(), -30)) + 'T00:00:00';
    const programs = new Map();
    DB.readAll('LOYALTY_PROGRAMS').map(normalize_).forEach(program => { const list = programs.get(program.user_id) || []; list.push(program); programs.set(program.user_id, list); });
    let active = 0;
    programs.forEach(list => { const current = currentOf_(list.sort((a, b) => a.revision - b.revision)); if (current && current.status === 'active') active++; });
    const events = DB.readColumns('LOYALTY_EVENTS', EVENT_COLUMNS).filter(event => String(event.created_at) >= since);
    const rewards = DB.readAll('LOYALTY_REWARDS');
    const inWindow = rewards.filter(reward => String(reward.issued_at) >= since);
    const redeemed = rewards.filter(reward => reward.status === 'redeemed' && String(reward.redeemed_at) >= since);
    return { period_start: since.slice(0, 10), programs_total: programs.size, programs_active: active, credits: events.filter(event => event.type === 'credit').length,
      rewards_issued: inWindow.length, rewards_redeemed: redeemed.length, rewards_available: rewards.filter(reward => effectiveStatus_(reward, now) === 'available').length,
      rewards_expired: rewards.filter(reward => effectiveStatus_(reward, now) === 'expired').length,
      discount_cents_registered: redeemed.reduce((sum, reward) => sum + (Number(reward.discount_cents) || 0), 0) };
  }
  /** Central Individual: cliente => cartões (contagens); profissional => programa e estatística do escopo. Sem pagamentos de terceiros. */
  function forUser(userId) {
    const now = now_();
    const asClient = DB.readAll('LOYALTY_REWARDS').filter(reward => reward.client_user_id === userId);
    const events = DB.readColumns('LOYALTY_EVENTS', EVENT_COLUMNS).filter(event => event.client_user_id === userId);
    const list = programsOf_(userId), current = currentOf_(list);
    return { as_client: { credits: events.filter(event => event.type === 'credit').length, rewards: asClient.slice(0, 20).map(reward => ({ id: reward.id, status: effectiveStatus_(reward, now), discount_percent: Number(reward.discount_percent), issued_at: reward.issued_at, expires_at: reward.expires_at })) },
      as_professional: current ? { program: programView_(current, serviceNames_(userId)), stats: stats_(userId, now) } : null };
  }
  /**
   * Correção administrativa: estorna (por evento compensatório) o crédito de um atendimento. Nunca edita saldo, nunca cobra. Recompensa
   * emitida e ainda disponível é revogada quando a meta deixa de ser atingida; já resgatada é só SINALIZADA para revisão (sem dívida automática).
   */
  function adminCorrect(token, adminToken, opId, appointmentId, reason) {
    const actor = AdminAuth.requireAdmin(token, adminToken, true);
    Security.limit('admin_loyalty', actor.user_id, 20, 300, 200);
    const operationId = Engagement.requestId_(opId);
    const id = Validation.requireString(appointmentId, 'atendimento', 3, 80), why = Validation.requireString(reason, 'motivo', 5, 300);
    return Engagement.withLock_(() => {
      if (DB.readByKey('LOYALTY_EVENTS', 'operation_id', operationId)) return { replayed: true };
      const credits = DB.readColumns('LOYALTY_EVENTS', EVENT_COLUMNS).filter(event => event.type === 'credit' && event.appointment_id === id);
      if (!credits.length) Utils.throwError('Este atendimento não gerou crédito.', 'NOT_FOUND');
      const credit = credits[0], now = now_();
      const reversalId = eventId_('reversal', credit.user_id, id);
      if (DB.readByKey('LOYALTY_EVENTS', 'id', reversalId)) Utils.throwError('O crédito deste atendimento já foi estornado.', 'INVALID_STATUS');
      DB.appendRows('LOYALTY_EVENTS', [{ id: reversalId, user_id: credit.user_id, client_user_id: credit.client_user_id, type: 'reversal', cycle: credit.cycle, program_revision: credit.program_revision,
        appointment_id: id, reward_id: '', delta: '-1', reason: why.slice(0, 300), operation_id: operationId, created_at: now }]);
      const events = ledger_(credit.user_id, credit.client_user_id);
      const inCycle = events.filter(event => event.type === 'credit' && Number(event.cycle) === Number(credit.cycle)).length - events.filter(event => event.type === 'reversal' && Number(event.cycle) === Number(credit.cycle)).length;
      const program = revisionOf_(programsOf_(credit.user_id), Number(credit.program_revision));
      const reward = DB.readByKey('LOYALTY_REWARDS', 'id', rewardId_(credit.user_id, credit.client_user_id, credit.cycle));
      let rewardOutcome = 'none';
      if (reward && program && inCycle < program.target) {
        if (reward.status === 'available') {
          DB.updateRowByKey('LOYALTY_REWARDS', 'id', reward.id, { status: 'revoked', note: 'revoked_by_correction' });
          DB.appendRows('LOYALTY_EVENTS', [{ id: eventId_('reward_revoked', reward.id), user_id: credit.user_id, client_user_id: credit.client_user_id, type: 'reward_revoked', cycle: credit.cycle, program_revision: credit.program_revision,
            appointment_id: id, reward_id: reward.id, delta: '0', reason: 'correction', operation_id: operationId, created_at: now }]);
          rewardOutcome = 'revoked';
        } else if (reward.status === 'redeemed') {
          DB.updateRowByKey('LOYALTY_REWARDS', 'id', reward.id, { note: 'needs_review' });
          rewardOutcome = 'needs_review';
        }
      }
      SpreadsheetApp.flush();
      AdminAudit.record('loyalty_correction', actor.user_id, credit.user_id, { appointment_id: id, credits_in_cycle: inCycle + 1 }, { credits_in_cycle: inCycle, reward: rewardOutcome }, why, 'success', operationId);
      return { replayed: false, reward: rewardOutcome, credits_in_cycle: inCycle };
    });
  }
  /** Diagnóstico somente leitura: simulação da reconciliação e contagens de consistência. */
  function diagnostics() {
    return reconcileLocked_(true, 0);
  }

  return { creditLocked_, onCompleted, reconcile, reconcileLocked_, expireDue, drain, dailyMaintenance, checkRewardNotice, myCards, program, saveProgram, clients, cardForClient, rewardsForAppointment, redeem,
    benefitFor, adminSummary, forUser, adminCorrect, diagnostics, TARGET, DISCOUNT, VALIDITY };
})();
