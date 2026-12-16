'use strict';
/** Configuração global (Superadmin), e-mails dos módulos novos, Central Individual e auditoria. Nenhum e-mail real. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { createEngagementWorld } = require('./helpers/engagement-world');

const code = fn => { try { fn(); } catch (error) { return error.code || error.message; } return null; };
const E = w => w.api.Engagement;
const save = (w, extra, opId) => E(w).saveConfig('adm', 'reauth', opId || w.req(), Object.assign({ waitlist_enabled: true, loyalty_enabled: false, expected_revision: E(w).config().revision }, extra || {}));

test('G01 padrões seguros: tudo desligado, limites padrão e dado corrompido nunca liga', () => {
  const w = createEngagementWorld();
  const cfg = w.actual(E(w).config());
  assert.equal(cfg.waitlist.enabled, false); assert.equal(cfg.loyalty.enabled, false); assert.equal(cfg.revision, 0);
  assert.deepEqual({ a: cfg.waitlist.max_active_per_client, h: cfg.waitlist.horizon_days, b: cfg.waitlist.batch_per_release, c: cfg.waitlist.cooldown_minutes, n: cfg.waitlist.max_notices_per_request }, { a: 5, h: 7, b: 3, c: 60, n: 3 });
  for (const junk of ['{', 'null', '[]', '"x"', JSON.stringify({ waitlist: { enabled: 'true' }, loyalty: { enabled: 1 } })]) {
    w.props.set('ENGAGEMENT_CONFIG_V1', junk); w.api.AppCache.remove('engagement_features_v1');
    assert.deepEqual(w.actual(E(w).features()), { waitlist: false, loyalty: false }, 'dado inválido: ' + junk);
  }
  w.props.set('ENGAGEMENT_CONFIG_V1', JSON.stringify({ waitlist: { enabled: true, horizon_days: 99, cooldown_minutes: -1 } }));
  assert.equal(E(w).config().waitlist.horizon_days, 7); assert.equal(E(w).config().waitlist.cooldown_minutes, 60);
});

test('G02 salvar: só superadmin com reautenticação; valida tipos e limites; nada muda se falhar', () => {
  const w = createEngagementWorld();
  assert.equal(code(() => E(w).saveConfig('cli_1', 'reauth', w.req(), { waitlist_enabled: true, loyalty_enabled: true, expected_revision: 0 })), 'FORBIDDEN');
  assert.equal(code(() => E(w).saveConfig('adm', 'sem', w.req(), { waitlist_enabled: true, loyalty_enabled: true, expected_revision: 0 })), 'REAUTH_REQUIRED');
  assert.ok(w.AdminAuth.calls.some(call => call.sensitive === true), 'a operação é marcada como sensível');
  for (const bad of [{ waitlist_enabled: 'sim' }, { loyalty_enabled: null }, { expected_revision: -1 }, { expected_revision: 'x' }, { limits: { horizon_days: 15 } }, { limits: { horizon_days: 0 } }, { limits: { cooldown_minutes: 5 } }, { limits: { max_active_per_client: 2.5 } }, { limits: { inventado: 3 } }]) {
    assert.ok(code(() => save(w, bad)), JSON.stringify(bad));
  }
  assert.ok(code(() => E(w).saveConfig('adm', 'reauth', 'curto', { waitlist_enabled: true, loyalty_enabled: true, expected_revision: 0 })));
  assert.ok(code(() => E(w).saveConfig('adm', 'reauth', w.req(), null)));
  assert.equal(E(w).config().revision, 0); assert.equal(w.props.get('ENGAGEMENT_CONFIG_V1') === undefined || w.props.get('ENGAGEMENT_CONFIG_V1') === null, true);
});

test('G03 salvar ativa os módulos, ajusta limites, limpa o cache e audita sem expor dados', () => {
  const w = createEngagementWorld();
  assert.deepEqual(w.actual(E(w).features()), { waitlist: false, loyalty: false });
  const out = save(w, { waitlist_enabled: true, loyalty_enabled: true, limits: { horizon_days: 10, cooldown_minutes: 30 } });
  assert.equal(out.replayed, false); assert.equal(out.config.revision, 1);
  assert.deepEqual(w.actual(E(w).features()), { waitlist: true, loyalty: true }, 'o cache de 60 s é invalidado ao salvar');
  assert.equal(E(w).config().waitlist.horizon_days, 10); assert.equal(E(w).config().waitlist.max_active_per_client, 5, 'limite omitido é mantido');
  const audit = w.DB.readAll('ADMIN_AUDIT').filter(row => row.action === 'engagement_config');
  assert.equal(audit.length, 1); assert.equal(audit[0].actor_id, 'adm'); assert.equal(audit[0].result, 'success');
  assert.ok(!/secret|token|password|senha/i.test(JSON.stringify(audit)));
});

test('G04 idempotência e concorrência: mesma operação não duplica; revisão desatualizada é recusada', () => {
  const w = createEngagementWorld(); const op = w.req();
  const first = save(w, {}, op), again = E(w).saveConfig('adm', 'reauth', op, { waitlist_enabled: true, loyalty_enabled: false, expected_revision: 0 });
  assert.equal(first.replayed, false); assert.equal(again.replayed, true); assert.equal(E(w).config().revision, 1);
  assert.equal(w.DB.readAll('ADMIN_AUDIT').filter(row => row.action === 'engagement_config').length, 1);
  assert.equal(code(() => E(w).saveConfig('adm', 'reauth', w.req(), { waitlist_enabled: false, loyalty_enabled: false, expected_revision: 0 })), 'STALE_ACTION');
  assert.equal(E(w).config().waitlist.enabled, true, 'a segunda sessão não sobrescreve');
});

test('G05 desligar preserva os dados e esconde os módulos; cancelar a própria espera segue permitido', () => {
  const w = createEngagementWorld(); w.notifyAll(); save(w, { waitlist_enabled: true, loyalty_enabled: true });
  w.fillDay(w.day(2)); const created = w.createWait('cli_1', { date_start: w.day(2) });
  assert.equal(created.created, true);
  save(w, { waitlist_enabled: false, loyalty_enabled: false });
  assert.equal(w.waits().length, 1, 'dados preservados');
  assert.equal(code(() => w.createWait('cli_2', { date_start: w.day(2) })), 'FEATURE_DISABLED');
  assert.ok(w.api.Waitlist.cancel('cli_1', created.request.id), 'sair da lista continua possível');
});

test('G06 visão geral e diagnóstico: só superadmin, sem reautenticação, somente leitura e sem dados pessoais', () => {
  const w = createEngagementWorld();
  assert.equal(code(() => E(w).overview('cli_1', '', {})), 'FORBIDDEN'); assert.equal(code(() => E(w).diagnostics('pro_1', '')), 'FORBIDDEN');
  const before = JSON.stringify([w.waits(), w.events(), w.rewards(), w.props.get('ENGAGEMENT_CONFIG_V1')]);
  const view = E(w).overview('adm', '', { days: 7 }), other = E(w).overview('adm', '', { days: 12345 });
  assert.equal(view.period_days, 7); assert.equal(other.period_days, 30, 'período fora da lista cai no padrão');
  assert.ok(view.metrics.waitlist && view.metrics.loyalty && view.config.limits);
  const diag = E(w).diagnostics('adm', '');
  assert.ok(diag.loyalty && diag.waitlist && diag.notification_failures);
  assert.equal(JSON.stringify([w.waits(), w.events(), w.rewards(), w.props.get('ENGAGEMENT_CONFIG_V1')]), before);
  assert.ok(!/@|phone|telefone/i.test(JSON.stringify(view) + JSON.stringify(diag)));
});

test('G07 e-mails: aviso de vaga deixa claro que NÃO há reserva; recompensa explica a regra; texto escapado e sem recursos proibidos', () => {
  const w = createEngagementWorld(); const T = w.api.EmailTemplates;
  const slot = T.render('waitlist_slot', Object.assign({}, T.sampleModel('waitlist_slot'), { professional_name: '<script>alert(1)</script>' }));
  assert.match(slot.subject, /Surgiu um horário/); assert.match(slot.text, /NÃO está reservado/);
  assert.ok(!/<script/i.test(slot.html) && /&lt;script/.test(slot.html)); assert.ok(!/<img|tracking|pixel/i.test(slot.html));
  const reward = T.render('loyalty_reward', T.sampleModel('loyalty_reward'));
  assert.match(reward.subject, /recompensa/i); assert.match(reward.text, /não é automático/i); assert.match(reward.text, /%/);
  for (const type of ['waitlist_slot', 'loyalty_reward']) { assert.ok(T.TYPES.includes(type)); assert.ok(T.render(type, T.sampleModel(type)).html.length > 500); }
  assert.ok(T.render('waitlist_slot', {}).html, 'modelo vazio não quebra');
});

test('G08 tipos novos de notificação nascem desligados, são salváveis e não alteram os existentes', () => {
  const w = createEngagementWorld(); w.enable({ confirmed: true });
  const cfg = w.api.Notifications.config();
  assert.equal(cfg.types.waitlist_slot.on, false); assert.equal(cfg.types.loyalty_reward.on, false);
  assert.equal(cfg.types.confirmed.on, true);
  const out = w.api.Notifications.saveConfig('adm', 'reauth', w.req(), { enabled: true, expected_revision: cfg.revision, types: { confirmed: true, rescheduled: true, cancelled: true, review: true, waitlist_slot: true, loyalty_reward: false } });
  assert.equal(out.config.types.waitlist_slot.on, true); assert.equal(out.config.types.loyalty_reward.on, false); assert.equal(out.config.types.confirmed.on, true);
  assert.ok(code(() => w.api.Notifications.saveConfig('adm', 'reauth', w.req(), { enabled: true, expected_revision: out.config.revision, types: { confirmed: true, rescheduled: true, cancelled: true, review: true, waitlist_slot: 'sim' } })));
});

test('G09 Central Individual: seção "engagement" traz contagens do próprio usuário, sem e-mail ou telefone de terceiros', () => {
  const w = createEngagementWorld({ commerce: true }); w.engage({ waitlist: true, loyalty: true }); w.notifyAll();
  w.fillDay(w.day(2)); w.createWait('cli_1', { date_start: w.day(2) });
  w.program({ target: 2 }); w.complete('ap_g09a', { appointment_date: w.day(-3) }); w.complete('ap_g09b', { appointment_date: w.day(-2) });
  const PA = w.api.PlatformAdmin;
  const section = w.actual(PA.userSection('cli_1', 'engagement', {}));
  assert.equal(section.features.waitlist, true); assert.equal(section.waitlist.as_client.length, 1); assert.equal(section.waitlist.as_client[0].status, 'active');
  assert.equal(section.loyalty.as_client.credits, 2);
  assert.ok(!/cliente\.dois|\+55\d{8,}/.test(JSON.stringify(section)));
  assert.ok(PA.userSection('pro_1', 'engagement', {}).loyalty.as_professional, 'profissional vê o programa e as estatísticas');
  assert.ok(w.actual(PA.userSummary('cli_1')).sections.includes('engagement'), 'a aba aparece na Central Individual');
});

test('G10 auditoria: ações dos módulos entram na categoria própria e a correção de fidelidade é registrada', () => {
  const w = createEngagementWorld(); w.engage({ loyalty: true }); w.program({ target: 2 });
  w.complete('ap_g10a', { appointment_date: w.day(-3) }); w.complete('ap_g10b', { appointment_date: w.day(-2) });
  w.api.Loyalty.adminCorrect('adm', 'reauth', w.req(), 'ap_g10b', 'Lançamento duplicado');
  const actions = w.DB.readAll('ADMIN_AUDIT').map(row => row.action);
  assert.ok(actions.includes('loyalty_program_saved')); assert.ok(actions.includes('loyalty_correction'));
  const audit = w.DB.readAll('ADMIN_AUDIT').find(row => row.action === 'loyalty_correction');
  assert.equal(audit.target_id, 'pro_1'); assert.equal(audit.reason, 'Lançamento duplicado'); assert.equal(audit.result, 'success');
});
