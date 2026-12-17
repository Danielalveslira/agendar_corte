/**
 * Engagement.gs — configuração global e utilidades compartilhadas da lista de espera e da fidelidade.
 *
 * Os dois módulos nascem DESLIGADOS (modo seguro): nada muda para clientes e profissionais até o superadmin ativá-los. A configuração
 * mora em uma propriedade do script (mesmo padrão das notificações), com revisão otimista, idempotência por operação e auditoria.
 * Nenhuma regra daqui usa IA: períodos, janelas e limites são determinísticos.
 */
const Engagement = (() => {
  const KEY = 'ENGAGEMENT_CONFIG_V1';
  const FEATURES_CACHE = 'engagement_features_v1';
  /** Limites operacionais (intervalo aceito pelo servidor e padrão). O superadmin só pode escolher dentro destes intervalos. */
  const LIMITS = {
    max_active_per_client: { min: 1, max: 10, def: 5 },
    horizon_days: { min: 1, max: 14, def: 7 },
    batch_per_release: { min: 1, max: 10, def: 3 },
    cooldown_minutes: { min: 15, max: 1440, def: 60 },
    max_notices_per_request: { min: 1, max: 10, def: 3 }
  };
  const PERIODS = ['morning', 'afternoon', 'evening', 'any'];
  const PERIOD_LABELS = { morning: 'Manhã', afternoon: 'Tarde', evening: 'Noite', any: 'Qualquer horário' };

  const props_ = () => PropertiesService.getScriptProperties();
  const intIn_ = (value, spec) => { const n = Number(value); return Number.isInteger(n) && n >= spec.min && n <= spec.max ? n : spec.def; };

  function defaults_() {
    const waitlist = { enabled: false };
    Object.keys(LIMITS).forEach(key => { waitlist[key] = LIMITS[key].def; });
    return { revision: 0, updated_at: '', last_operation: '', waitlist, loyalty: { enabled: false, enabled_since: '' } };
  }
  /** Dados corrompidos ou ausentes caem no padrão seguro (desligado), nunca em "ligado". */
  function config() {
    const base = defaults_();
    let saved = null;
    try { saved = JSON.parse(props_().getProperty(KEY) || 'null'); } catch (_) { saved = null; }
    if (!saved || typeof saved !== 'object') return base;
    base.revision = Math.max(0, Math.floor(Number(saved.revision) || 0));
    base.updated_at = typeof saved.updated_at === 'string' ? saved.updated_at : '';
    base.last_operation = typeof saved.last_operation === 'string' ? saved.last_operation : '';
    const wl = saved.waitlist && typeof saved.waitlist === 'object' ? saved.waitlist : {};
    base.waitlist.enabled = wl.enabled === true;
    Object.keys(LIMITS).forEach(key => { base.waitlist[key] = intIn_(wl[key], LIMITS[key]); });
    base.loyalty.enabled = !!(saved.loyalty && saved.loyalty.enabled === true);
    base.loyalty.enabled_since = base.loyalty.enabled && saved.loyalty && typeof saved.loyalty.enabled_since === 'string' ? saved.loyalty.enabled_since : '';
    return base;
  }
  const waitlistOn = () => config().waitlist.enabled === true;
  const loyaltyOn = () => config().loyalty.enabled === true;

  /** Visão mínima e pública dos módulos (só dois booleanos). Cache curto; a verdade continua no servidor em cada operação. */
  function features() {
    const cached = AppCache.get(FEATURES_CACHE);
    if (cached && typeof cached === 'object') return cached;
    const cfg = config();
    const out = { waitlist: cfg.waitlist.enabled, loyalty: cfg.loyalty.enabled };
    AppCache.put(FEATURES_CACHE, out, 60);
    return out;
  }

  /** Mesma regra de agrupamento da agenda e da home (Availability.buildSlotsForDate_): < 12:00 manhã, < 18:00 tarde, demais noite. */
  function periodOf(time) {
    const minutes = Utils.timeToMinutes(time);
    return minutes < 720 ? 'morning' : minutes < 1080 ? 'afternoon' : 'evening';
  }
  const matchesPeriod = (period, time) => period === 'any' || periodOf(time) === period;
  const validPeriod = value => (PERIODS.indexOf(value) !== -1 ? value : '');

  function requestId_(value) {
    if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]{16,80}$/.test(value)) Utils.throwError('Identificador de operação inválido.', 'INVALID_INPUT');
    return value;
  }
  function withLock_(handler) {
    const lock = LockService.getScriptLock();
    if (!lock.tryLock(10000)) Utils.throwError('Sistema ocupado. Tente novamente.', 'BUSY');
    try { return DB.withReadMemo(handler); } finally { lock.releaseLock(); }
  }
  /** Mesma exigência do restante do produto: operações de escrita do cliente dependem de conexão e de resposta do servidor. */
  function requireFeature_(name) {
    if (!(name === 'waitlist' ? waitlistOn() : loyaltyOn())) Utils.throwError(name === 'waitlist' ? 'A lista de espera não está disponível no momento.' : 'O programa de fidelidade não está disponível no momento.', 'FEATURE_DISABLED');
  }

  /* ------------------------------------------------------------------ administração */

  function publicConfig_(cfg) {
    return { revision: cfg.revision, updated_at: cfg.updated_at, waitlist: cfg.waitlist, loyalty: cfg.loyalty, limits: LIMITS };
  }
  /** Configuração + indicadores agregados (sem dados pessoais). Período: 7/30/90 dias; definições na documentação. */
  function overview(token, adminToken, filters) {
    AdminAuth.requireAdmin(token, adminToken, false);
    const days = [7, 30, 90].indexOf(Number(filters && filters.days)) !== -1 ? Number(filters.days) : 30;
    const since = Utils.addDays(Utils.todayStr(), -days);
    return { config: publicConfig_(config()), period_days: days, metrics: { waitlist: Waitlist.adminSummary(since), loyalty: Loyalty.adminSummary(since) }, generated_at: Utils.nowIso() };
  }
  /** Diagnóstico somente leitura (filas, diários pendentes e consistência do livro-razão). Não corrige nada. */
  function diagnostics(token, adminToken) {
    AdminAuth.requireAdmin(token, adminToken, false);
    const waitlist = Waitlist.adminSummary(Utils.addDays(Utils.todayStr(), -7));
    const failing = { waitlist_slot: 0, loyalty_reward: 0 };
    DB.readColumns('NOTIFICATION_QUEUE', ['type', 'status']).forEach(row => {
      if (['failed', 'uncertain'].indexOf(row.status) === -1) return;
      if (row.type === 'waitlist_slot_available') failing.waitlist_slot++;
      if (row.type === 'loyalty_reward_earned') failing.loyalty_reward++;
    });
    return { config: publicConfig_(config()), waitlist: { pending_releases: waitlist.pending_releases, active: waitlist.active }, loyalty: Loyalty.diagnostics(), notification_failures: failing, generated_at: Utils.nowIso() };
  }
  /** Ativa/desativa os módulos e ajusta limites. Reautenticação, revisão otimista, idempotência por operação e auditoria. */
  function saveConfig(token, adminToken, opId, payload) {
    const actor = AdminAuth.requireAdmin(token, adminToken, true);
    Security.limit('admin_engagement', actor.user_id, 20, 300, 200);
    const operationId = requestId_(opId);
    const input = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : null;
    if (!input || typeof input.waitlist_enabled !== 'boolean' || typeof input.loyalty_enabled !== 'boolean') Utils.throwError('Configuração inválida.', 'INVALID_INPUT');
    const expected = Number(input.expected_revision);
    if (!Number.isInteger(expected) || expected < 0) Utils.throwError('Configuração inválida.', 'INVALID_INPUT');
    const limits = input.limits && typeof input.limits === 'object' ? input.limits : {};
    for (const key of Object.keys(limits)) {
      if (!LIMITS[key] || !Number.isInteger(limits[key]) || limits[key] < LIMITS[key].min || limits[key] > LIMITS[key].max) Utils.throwError('Limite inválido: ' + key + '.', 'INVALID_INPUT');
    }
    return withLock_(() => {
      const current = config();
      if (current.last_operation === operationId) return { config: publicConfig_(current), replayed: true };
      if (current.revision !== expected) Utils.throwError('As configurações foram alteradas por outra sessão. Recarregue antes de salvar.', 'STALE_ACTION');
      const next = defaults_();
      next.waitlist.enabled = input.waitlist_enabled;
      Object.keys(LIMITS).forEach(key => { next.waitlist[key] = limits[key] !== undefined ? limits[key] : current.waitlist[key]; });
      next.loyalty.enabled = input.loyalty_enabled;
      // Instante em que o módulo foi (re)ligado: atendimentos concluídos com o módulo desligado nunca viram crédito retroativo na reconciliação.
      next.loyalty.enabled_since = !input.loyalty_enabled ? '' : current.loyalty.enabled && current.loyalty.enabled_since ? current.loyalty.enabled_since : current.loyalty.enabled ? '' : Utils.nowIso();
      next.revision = current.revision + 1;
      next.updated_at = Utils.nowIso();
      next.last_operation = operationId;
      props_().setProperty(KEY, JSON.stringify(next));
      AppCache.remove(FEATURES_CACHE);
      AdminAudit.record('engagement_config', actor.user_id, '', { waitlist: current.waitlist.enabled, loyalty: current.loyalty.enabled },
        { waitlist: next.waitlist.enabled, loyalty: next.loyalty.enabled, limits: next.waitlist }, '', 'success', operationId);
      return { config: publicConfig_(next), replayed: false };
    });
  }

  return { config, waitlistOn, loyaltyOn, features, periodOf, matchesPeriod, validPeriod, requestId_, withLock_, requireFeature_, overview, diagnostics, saveConfig, LIMITS, PERIODS, PERIOD_LABELS };
})();
