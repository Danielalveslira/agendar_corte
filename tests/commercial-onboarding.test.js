/**
 * Ativação, assinatura e onboarding comercial do profissional (backend): resumo consolidado, oferta pública, promoção, período gratuito,
 * pagamento devido, histórico e isolamento. Mundo simulado em Node (não é Apps Script real).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { createBackendWorld } = require('./helpers/backend-world');

const plain = v => JSON.parse(JSON.stringify(v));
let seq = 0;

function world(options) {
  const env = createBackendWorld(options);
  env.ctx.Auth = { requireProfessional: token => { const u = env.w.Users.findById(token, true); if (!u) throw Object.assign(new Error('x'), { code: 'UNAUTHORIZED' });
    if (u.role !== 'professional') throw Object.assign(new Error('x'), { code: 'FORBIDDEN' }); return u; } };
  const { w } = env;
  const cfg = patch => w.PlatformCommerce.run('t', 'a', 'op_cfg_' + String(++seq).padStart(12, '0'), 'settings', '', Object.assign({}, w.PlatformCommerce.settings(), patch));
  const notice = id => plain(w.PlatformAdmin.noticeForUser(w.Users.findById(id, true)));
  const op = (action, id, payload = {}) => w.PlatformCommerce.run('t', 'a', 'op_' + action + '_' + String(++seq).padStart(12, '0'), action, id, payload);
  const bare = (id, extra = {}) => { // conta sem serviço e sem horário
    w.DB.appendRows('USERS', [Object.assign({ user_id: id, name: 'Pedro ' + id, email: id + '@example.test', phone: '(84) 99999-0000', role: 'professional', status: 'active',
      slug: id.replace(/_/g, '-'), city: 'Natal', state: 'RN', approval_status: 'pending', commercial_cohort: 'new', booking_visible: 'true', created_at: '2026-12-01T00:00:00' }, extra)]);
    return id;
  };
  /** Conta com perfil pronto para publicar (serviço + horário). */
  const pro = (id, extra = {}) => { bare(id, extra);
    w.DB.appendRows('SERVICES', [{ id: 'svc_' + id, user_id: id, name: 'Corte', duration: '30', enabled: 'true', price: '45', sort_order: '1', archived: 'false' }]);
    w.DB.appendRows('BUSINESS_HOURS', [{ id: 'bh_' + id, user_id: id, weekday: '1', start_time: '09:00', end_time: '18:00', enabled: 'true' }]);
    return id; };
  return Object.assign(env, { cfg, notice, op, bare, pro });
}
const OFFER = { regular_amount_cents: 7990, promo_enabled: true, promo_price_cents: 3999, promo_months: 3, promo_limit: 10, trial_days: 7, trial_enabled: true, pix_key: 'pix@agenda.test', pix_receiver_name: 'Agenda de Cortes LTDA' };

test('C01 oferta pública: só o que está realmente configurado e disponível; sem preço regular nada é prometido', () => {
  const env = world(); const { w } = env;
  assert.deepEqual(plain(w.PlatformAdmin.publicOffer()), { valid: false }, 'sem preço regular configurado, não há oferta nem pedido de pagamento');
  env.cfg({ regular_amount_cents: 7990, promo_enabled: false });
  let offer = plain(w.PlatformAdmin.publicOffer());
  assert.equal(offer.valid, true); assert.equal(offer.regularMonthlyPriceCents, 7990); assert.equal(offer.promotion.status, 'unavailable');
  env.cfg(OFFER);
  offer = plain(w.PlatformAdmin.publicOffer());
  assert.deepEqual(offer.promotion, { status: 'available', monthlyPriceCents: 3999, months: 3, limit: 10 });
  assert.deepEqual(offer.trial, { days: 7 });
  env.cfg({ trial_enabled: false });
  assert.equal(plain(w.PlatformAdmin.publicOffer()).trial, null);
  env.cfg({ promo_limit: 1, trial_enabled: true });
  env.bare('p1'); env.w.DB.appendRows('PLATFORM_CONTRACTS', [{ id: 'promo_x', user_id: 'p1', kind: 'promotion', status: 'reserved', plan: 'launch:3', amount_cents: '3999', start_date: '2026-12-11', created_at: '2026-12-11T00:00:00' }]);
  assert.deepEqual(plain(w.PlatformAdmin.publicOffer()).promotion, { status: 'sold_out' });
  const json = JSON.stringify(plain(w.PlatformAdmin.publicOffer()));
  for (const secret of ['p1', 'pix@agenda.test', '@']) assert.equal(json.includes(secret), false, 'não vaza ' + secret);
});

test('C02 conta recém-criada: onboarding real (4 etapas), próxima ação e primeiro pagamento com valor, referência e Pix', () => {
  const env = world(); env.cfg(OFFER);
  env.bare('pro_new');
  let n = env.notice('pro_new');
  assert.equal(n.onboarding.completed, false); assert.equal(n.onboarding.totalSteps, 4);
  assert.deepEqual(n.onboarding.steps, { account: true, business: false, approval: false, commercial: false });
  assert.deepEqual(n.onboarding.business.map(b => [b.key, b.done]), [['profile', true], ['services', false], ['hours', false]]);
  assert.equal(n.onboarding.nextAction, 'configure_services');
  assert.equal(n.registration.status, 'pending'); assert.equal(n.publication.status, 'not_published');
  assert.equal(n.payment.isDue, true); assert.equal(n.payment.amountDueCents, 7990, 'sem promoção concedida, o valor devido é o regular');
  assert.equal(n.payment.label, 'Mensalidade regular'); assert.match(n.payment.reference, /^ASSIN-[A-Z0-9]+-1$/);
  assert.equal(n.payment.method, 'pix'); assert.equal(n.payment.pix.key, 'pix@agenda.test'); assert.equal(n.payment.pix.receiver, 'Agenda de Cortes LTDA');
  assert.equal(n.promotion.status, 'available', 'oferta disponível ≠ concedida'); assert.equal(n.trial.status, 'available');
  // etapas em paralelo: com negócio configurado a próxima ação passa a ser o pagamento; aprovação é independente do pagamento
  env.w.DB.appendRows('SERVICES', [{ id: 's1', user_id: 'pro_new', name: 'Corte', duration: '30', enabled: 'true', price: '45', sort_order: '1', archived: 'false' }]);
  env.w.DB.appendRows('BUSINESS_HOURS', [{ id: 'h1', user_id: 'pro_new', weekday: '1', start_time: '09:00', end_time: '18:00', enabled: 'true' }]);
  n = env.notice('pro_new');
  assert.equal(n.onboarding.steps.business, true); assert.equal(n.onboarding.nextAction, 'pay'); assert.equal(n.onboarding.completedSteps, 2);
  env.w.DB.updateRowByKey('USERS', 'user_id', 'pro_new', { approval_status: 'approved' });
  env.op('confirm_payment', 'pro_new', { amount_cents: 7990, method: 'pix', modality: 'period', start_date: '2026-12-11', end_date: '2027-01-09' });
  n = env.notice('pro_new');
  assert.equal(n.onboarding.completed, true); assert.equal(n.onboarding.nextAction, 'none'); assert.equal(n.publication.status, 'published');
  assert.equal(n.payment.isDue, false); assert.equal(n.payment.pix, null, 'sem cobrança exigível não há chave Pix isolada');
  assert.equal(n.subscription.status, 'confirmed'); assert.equal(n.subscription.nextDueOn, '2027-01-10');
});

test('C03 preço regular ausente: nenhum valor é cobrado ou inventado, e não há Pix', () => {
  const env = world(); env.bare('pro_cfg');
  const n = env.notice('pro_cfg');
  assert.equal(n.payment.isDue, true); assert.equal(n.payment.status, 'config_incomplete');
  assert.equal(n.payment.amountDueCents, null); assert.equal(n.payment.pix, null); assert.equal(n.pix_key, '');
  assert.equal(n.offer.valid, false);
});

test('C04 promoção concedida: preço do contrato preservado após mudança global, consumo 1/3→3/3 e transição ao preço regular', () => {
  const env = world(); env.cfg(OFFER);
  env.pro('pro_promo', { approval_status: 'approved' });
  env.op('reserve_promotion', 'pro_promo');
  let n = env.notice('pro_promo');
  assert.deepEqual([n.promotion.status, n.promotion.monthlyPriceCents, n.promotion.totalInstallments, n.promotion.usedInstallments, n.promotion.remainingInstallments], ['granted', 3999, 3, 0, 3]);
  assert.equal(n.payment.amountDueCents, 3999); assert.equal(n.payment.label, '1ª mensalidade promocional (1/3)');
  // O superadmin muda a promoção global: o contrato já concedido não muda.
  env.cfg({ promo_price_cents: 4999, promo_months: 2 });
  n = env.notice('pro_promo');
  assert.equal(n.promotion.monthlyPriceCents, 3999); assert.equal(n.promotion.totalInstallments, 3); assert.equal(n.payment.amountDueCents, 3999);
  const months = [['2026-12-11', '2027-01-09'], ['2027-01-10', '2027-02-08'], ['2027-02-09', '2027-03-10']];
  months.forEach(([start, end], i) => {
    env.op(i === 0 ? 'confirm_payment' : 'renew', 'pro_promo', { amount_cents: 3999, method: 'pix', modality: 'period', start_date: start, end_date: end });
    n = env.notice('pro_promo');
    assert.equal(n.promotion.usedInstallments, i + 1);
    env.state.today = end; // último dia da vigência: renovação passa a ser devida
    const due = env.notice('pro_promo');
    env.state.today = '2026-12-11';
    if (i < 2) assert.equal(due.payment.amountDueCents, 3999, 'ainda promocional');
    else assert.equal(due.payment.amountDueCents, 7990, 'após 3 mensalidades, valor regular');
  });
  n = env.notice('pro_promo');
  assert.equal(n.promotion.status, 'completed'); assert.equal(n.promotion.remainingInstallments, 0);
  assert.throws(() => env.op('renew', 'pro_promo', { amount_cents: 3999, method: 'pix', modality: 'period', start_date: '2027-03-11', end_date: '2027-04-09' }), e => e.code === 'PRICE_CHANGED', 'promoção encerrada: o valor promocional não é mais aceito');
});

test('C05 vagas promocionais: última vaga é de quem reservar primeiro; sem concessão duplicada; contato repetido recusado', () => {
  const env = world(); env.cfg(Object.assign({}, OFFER, { promo_limit: 1 }));
  for (const id of ['pro_a', 'pro_b']) {
    env.bare(id, { approval_status: 'approved', email: id + '@x.test', phone: '(84) 9' + id.charCodeAt(4) + '000000' });
    env.w.DB.appendRows('SERVICES', [{ id: 's_' + id, user_id: id, name: 'Corte', duration: '30', enabled: 'true', price: '45', sort_order: '1', archived: 'false' }]);
    env.w.DB.appendRows('BUSINESS_HOURS', [{ id: 'h_' + id, user_id: id, weekday: '1', start_time: '09:00', end_time: '18:00', enabled: 'true' }]);
  }
  env.op('reserve_promotion', 'pro_a');
  assert.throws(() => env.op('reserve_promotion', 'pro_b'), e => e.code === 'LIMIT');
  assert.throws(() => env.op('reserve_promotion', 'pro_a'), e => e.code === 'INVALID_STATE', 'sem concessão duplicada');
  assert.equal(env.w.DB.readAll('PLATFORM_CONTRACTS').filter(c => c.kind === 'promotion').length, 1);
  assert.equal(env.notice('pro_b').promotion.status, 'sold_out');
  assert.equal(env.notice('pro_a').promotion.status, 'granted');
  // O profissional não consegue conceder a si mesmo: o resumo é só leitura e a mutação exige o superadmin (AdminAuth).
  assert.equal(typeof env.w.PlatformAdmin.noticeForUser, 'function');
  assert.equal(env.w.PlatformAdmin.grantPromotion, undefined); assert.equal(env.w.PlatformAdmin.confirmPayment, undefined);
});

test('C06 período gratuito: datas reais, dias restantes (inclui o último dia), sem cobrança devida, não reinicia e respeita o interruptor', () => {
  const env = world(); env.cfg(OFFER);
  env.bare('pro_t', { approval_status: 'approved' });
  env.w.DB.appendRows('SERVICES', [{ id: 'st', user_id: 'pro_t', name: 'Corte', duration: '30', enabled: 'true', price: '45', sort_order: '1', archived: 'false' }]);
  env.w.DB.appendRows('BUSINESS_HOURS', [{ id: 'ht', user_id: 'pro_t', weekday: '1', start_time: '09:00', end_time: '18:00', enabled: 'true' }]);
  assert.equal(env.notice('pro_t').trial.status, 'available');
  env.op('grant_trial', 'pro_t');
  let n = env.notice('pro_t');
  assert.deepEqual([n.trial.status, n.trial.startsAt, n.trial.endsAt, n.trial.durationDays, n.trial.remainingDays], ['active', '2026-12-11', '2026-12-17', 7, 7]);
  assert.equal(n.payment.isDue, false, 'nenhum pagamento devido durante o período gratuito'); assert.equal(n.payment.pix, null);
  assert.equal(n.payment.nextPaymentCents, 7990); assert.equal(n.subscription.nextDueOn, '2026-12-18'); assert.equal(n.subscription.pricingType, 'trial');
  assert.equal(n.promotion.usedInstallments, 0, 'o período gratuito não consome mensalidade promocional');
  env.state.today = '2026-12-17'; assert.equal(env.notice('pro_t').trial.remainingDays, 1, 'no último dia ainda é válido');
  assert.equal(env.notice('pro_t').subscription.status, 'trial');
  env.state.today = '2026-12-18'; n = env.notice('pro_t');
  assert.equal(n.trial.status, 'ended'); assert.equal(n.subscription.status, 'expired'); assert.equal(n.payment.isDue, true, 'terminado: passa a existir cobrança, sem mudar nenhuma escrita');
  env.state.today = '2026-12-11';
  assert.throws(() => env.op('grant_trial', 'pro_t'), e => e.code === 'INVALID_STATE', 'não reinicia nem repete');
  env.bare('pro_t2', { approval_status: 'approved' });
  env.cfg({ trial_enabled: false });
  assert.throws(() => env.op('grant_trial', 'pro_t2'), e => /desabilitado|INVALID_STATE/.test(e.message + e.code));
  assert.equal(env.notice('pro_t').trial.status, 'active', 'desabilitar o benefício não altera o já concedido');
});

test('C07 período gratuito futuro, conta isenta e conta legada: sem cobrança e sem experiência de primeiro acesso indevida', () => {
  const env = world(); env.cfg(OFFER);
  env.bare('pro_future', { approval_status: 'approved' });
  env.w.DB.appendRows('PLATFORM_CONTRACTS', [{ id: 'tr_f', user_id: 'pro_future', kind: 'trial', status: 'trial', plan: 'Período gratuito', start_date: '2026-12-20', end_date: '2026-12-26', amount_cents: '0', created_at: '2026-12-11T00:00:00' }]);
  assert.equal(env.notice('pro_future').trial.status, 'scheduled');
  env.bare('pro_ex', { approval_status: 'approved' });
  env.op('exempt', 'pro_ex', { start_date: '2026-12-11', end_date: '', reason: 'Parceria comercial' });
  let n = env.notice('pro_ex');
  assert.equal(n.subscription.status, 'exempt'); assert.equal(n.subscription.pricingType, 'exempt'); assert.equal(n.payment.isDue, false); assert.equal(n.payment.pix, null);
  assert.equal(n.onboarding.steps.commercial, true, 'isenção regulariza a etapa comercial');
  const legacy = world({ props: { COMMERCIAL_POLICY_ACTIVE: 'false' } });
  legacy.cfg(OFFER);
  legacy.bare('pro_old', { commercial_cohort: 'legacy', approval_status: '' });
  n = legacy.notice('pro_old');
  assert.equal(n.onboarding.completed, true, 'conta anterior à política não recebe primeiro acesso'); assert.equal(n.payment.isDue, false); assert.equal(n.subscription.status, 'unknown');
});

test('C08 renovação: aviso só perto do vencimento; vencida volta a ser devida; contrato futuro contínuo não gera aviso', () => {
  const env = world(); env.cfg(Object.assign({}, OFFER, { warning_days: 5 }));
  env.bare('pro_r', { approval_status: 'approved' });
  env.w.DB.appendRows('SERVICES', [{ id: 'sr', user_id: 'pro_r', name: 'Corte', duration: '30', enabled: 'true', price: '45', sort_order: '1', archived: 'false' }]);
  env.w.DB.appendRows('BUSINESS_HOURS', [{ id: 'hr', user_id: 'pro_r', weekday: '1', start_time: '09:00', end_time: '18:00', enabled: 'true' }]);
  env.op('confirm_payment', 'pro_r', { amount_cents: 7990, method: 'pix', modality: 'period', start_date: '2026-12-11', end_date: '2027-01-09' });
  let n = env.notice('pro_r');
  assert.equal(n.payment.isDue, false); assert.equal(n.subscription.expiringSoon, false);
  env.state.today = '2027-01-05'; n = env.notice('pro_r');
  assert.equal(n.subscription.expiringSoon, true); assert.equal(n.payment.reason, 'renewal'); assert.equal(n.payment.amountDueCents, 7990); assert.equal(n.payment.dueOn, '2027-01-10');
  env.state.today = '2027-01-10'; n = env.notice('pro_r');
  assert.equal(n.subscription.status, 'expired'); assert.equal(n.payment.reason, 'expired'); assert.equal(n.payment.isDue, true);
});

test('C09 histórico: só pagamentos da própria assinatura, valores históricos, estorno, paginação sob demanda e sem dados de terceiros', () => {
  const env = world(); env.cfg(OFFER);
  for (const id of ['pro_h', 'pro_o']) env.pro(id, { approval_status: 'approved' });
  env.op('reserve_promotion', 'pro_h');
  env.op('confirm_payment', 'pro_h', { amount_cents: 3999, method: 'pix', modality: 'period', start_date: '2026-12-11', end_date: '2027-01-09', reference: 'REF-123', note: 'NOTA-INTERNA' });
  env.cfg({ promo_price_cents: 5000, regular_amount_cents: 9990 });
  env.op('confirm_payment', 'pro_o', { amount_cents: 9990, method: 'pix', modality: 'period', start_date: '2026-12-11', end_date: '2027-01-09', reference: 'DE-OUTRO' });
  env.w.DB.appendRows('PLATFORM_PAYMENTS', [{ id: 'adpay_1', user_id: 'pro_h', kind: 'receipt', amount_cents: '1000', method: 'pix', paid_date: '2026-12-11', product_type: 'advertising', product_id: 'c1', created_at: '2026-12-11T00:00:00' }]);
  const h = plain(env.w.PlatformAdmin.subscriptionHistory('pro_h', 1));
  assert.equal(h.total, 1, 'sem publicidade e sem pagamentos de outros');
  assert.deepEqual([h.items[0].amount_cents, h.items[0].label, h.items[0].status, h.items[0].reference], [3999, 'Mensalidade promocional 1/3', 'confirmed', 'REF-123']);
  const json = JSON.stringify(h);
  for (const secret of ['NOTA-INTERNA', 'DE-OUTRO', 'pro_o', 'created_by', 'user_admin']) assert.equal(json.includes(secret), false, secret);
  const pay = env.w.DB.readAll('PLATFORM_PAYMENTS').find(p => p.user_id === 'pro_h' && p.kind === 'receipt' && p.product_type !== 'advertising');
  env.op('reverse', 'pro_h', { payment_id: pay.id, reason: 'Pix devolvido ao profissional' });
  const after = plain(env.w.PlatformAdmin.subscriptionHistory('pro_h', 1));
  assert.deepEqual(after.items.map(i => i.status).sort(), ['reversal', 'reversed']);
  assert.throws(() => env.w.PlatformAdmin.subscriptionHistory('visitante', 1), e => e.code === 'UNAUTHORIZED');
  assert.throws(() => env.w.PlatformAdmin.subscriptionHistory('user_admin', 1), e => e.code === 'FORBIDDEN');
  for (let i = 0; i < 12; i++) env.w.DB.appendRows('PLATFORM_PAYMENTS', [{ id: 'pp' + i, user_id: 'pro_h', contract_id: '', kind: 'receipt', amount_cents: '100', method: 'pix', paid_date: '2026-11-' + String(i + 10), product_type: 'subscription', created_at: '2026-11-01T00:00:00' }]);
  const p1 = plain(env.w.PlatformAdmin.subscriptionHistory('pro_h', 1)), p2 = plain(env.w.PlatformAdmin.subscriptionHistory('pro_h', 2));
  assert.deepEqual([p1.items.length, p2.items.length, p1.has_more, p2.has_more], [10, 4, true, false]);
  assert.equal(new Set([...p1.items, ...p2.items].map(i => i.id)).size, 14);
});

test('C10 o resumo é isolado por conta: nenhuma informação de outro profissional, e o valor nunca vem do navegador', () => {
  const env = world(); env.cfg(OFFER);
  env.pro('pro_x', { approval_status: 'approved', email: 'x@secreto.test' }); env.pro('pro_y', { email: 'y@secreto.test' });
  env.op('reserve_promotion', 'pro_x');
  const y = JSON.stringify(env.notice('pro_y'));
  for (const secret of ['pro_x', 'x@secreto.test', 'promo_']) assert.equal(y.includes(secret), false, secret);
  assert.equal(env.notice('pro_y').promotion.status, 'available', 'a concessão de outro não vira concessão minha');
  assert.equal(env.w.PlatformAdmin.noticeForUser.length, 1, 'a função recebe só o usuário; sem preço/valor do cliente');
  const x = env.notice('pro_x');
  assert.equal(JSON.stringify(x).includes('pro_y'), false);
});

test('C11 configurações do superadmin: validações, promoção coerente e campos novos aditivos (JSON, sem esquema novo)', () => {
  const env = world();
  assert.throws(() => env.cfg({ promo_enabled: true, regular_amount_cents: null }), e => e.code === 'INVALID_INPUT');
  assert.throws(() => env.cfg({ promo_enabled: true, regular_amount_cents: 3000, promo_price_cents: 3999 }), e => e.code === 'INVALID_INPUT', 'promoção não pode custar mais que o regular');
  for (const bad of [{ promo_months: 0 }, { promo_limit: 0 }, { trial_days: 0 }, { regular_amount_cents: -5 }, { promo_price_cents: 0 }]) assert.throws(() => env.cfg(bad), e => e.code === 'INVALID_INPUT', JSON.stringify(bad));
  env.cfg(OFFER);
  const saved = env.w.PlatformCommerce.settings();
  assert.equal(saved.pix_receiver_name, 'Agenda de Cortes LTDA'); assert.equal(saved.trial_enabled, true);
  const slots = plain(env.w.PlatformAdmin.promotionSlots());
  assert.deepEqual(slots, { granted: 0, limit: 10, available: 10 });
  const audit = JSON.stringify(plain(env.w.DB.readAll('ADMIN_AUDIT')));
  assert.equal(audit.includes('pix@agenda.test'), false, 'a chave Pix não é gravada em claro na auditoria');
});

test('C12 desempenho sintético: o resumo consolidado faz um número constante de leituras, independente do total de contas', () => {
  const rows = [];
  for (const total of [10, 200, 1000]) {
    const env = world(); env.cfg(OFFER);
    for (let i = 0; i < total; i++) env.bare('p' + i);
    env.w.DB.appendRows('PLATFORM_CONTRACTS', Array.from({ length: total }, (_, i) => ({ id: 'c' + i, user_id: 'p' + i, kind: 'trial', status: 'trial', plan: 't', start_date: '2026-12-01', end_date: '2026-12-07', amount_cents: '0', created_at: '2026-12-01T00:00:00' })));
    const user = env.w.Users.findById('p0', true);
    const before = env.w.DB.readCount(), t0 = process.hrtime.bigint();
    env.w.PlatformAdmin.noticeForUser(user);
    rows.push({ contas: total, leituras: env.w.DB.readCount() - before, ms: Math.round(Number(process.hrtime.bigint() - t0) / 1e6) });
  }
  assert.ok(rows.every(r => r.leituras === rows[0].leituras), 'leituras constantes: ' + JSON.stringify(rows));
  console.log('C12 medição sintética (simulação): ' + JSON.stringify(rows));
});

test('C13 segurança: endpoints do profissional só leem a PRÓPRIA conta (sem id de alvo) e nenhuma ação comercial é exposta a ele', () => {
  const fs = require('node:fs'), path = require('node:path');
  const code = fs.readFileSync(path.join(__dirname, '..', 'Code.gs'), 'utf8').replace(/\r\n/g, '\n');
  const line = name => { const m = code.match(new RegExp('^function ' + name + '\\(([^)]*)\\)\\{(.*)\\}\\s*$', 'm')); assert.ok(m, name); return { params: m[1], body: m[2] }; };
  assert.equal(line('apiGetSubscriptionHistory').params, 'token,page', 'sem parâmetro de conta alvo');
  assert.match(line('apiGetSubscriptionHistory').body, /PlatformAdmin\.subscriptionHistory\(token,page\)/);
  assert.equal(line('apiGetCommercialStatus').params, 'token');
  assert.match(line('apiGetCommercialStatus').body, /PlatformAdmin\.professionalNotice\(token\)/);
  assert.equal(line('apiGetCommercialOffer').params, '', 'oferta pública não usa credencial nem dados da conta');
  assert.match(line('apiGetCommercialOffer').body, /PlatformAdmin\.publicOffer\(\)/);
  // mutações comerciais (preço, promoção, período gratuito, confirmação de pagamento, aprovação) só existem atrás do guarda administrativo
  const callers = code.split('\n').filter(l => /PlatformCommerce\.run\(/.test(l));
  assert.ok(callers.length >= 1 && callers.every(l => /^function apiAdmin/.test(l) || /^  \(\)=>PlatformCommerce\.run/.test(l)), 'PlatformCommerce.run só via apiAdmin*: ' + callers.join(' | '));
});

test('C14 onboarding.phase: ativação inicial ≠ renovação ≠ regularizada ≠ anterior à política — conta vencida nunca reinicia a ativação', () => {
  const env = world(); env.cfg(Object.assign({}, OFFER, { warning_days: 5 }));
  const phase = id => env.notice(id).onboarding;
  // conta nova sem negócio, e conta nova com negócio mas ainda sem aprovação/pagamento: ativação
  env.bare('ph_new'); assert.equal(phase('ph_new').phase, 'activation'); assert.equal(phase('ph_new').completed, false);
  env.pro('ph_wait'); assert.equal(phase('ph_wait').phase, 'activation'); assert.equal(phase('ph_wait').approvalState, 'pending');
  // aprovada e paga: regularizada
  env.pro('ph_ok', { approval_status: 'approved' });
  env.op('confirm_payment', 'ph_ok', { amount_cents: 7990, method: 'pix', modality: 'period', start_date: '2026-12-11', end_date: '2027-01-09' });
  assert.equal(phase('ph_ok').phase, 'regular'); assert.equal(phase('ph_ok').completed, true);
  // mesma conta com a assinatura vencida: renovação (orientação comercial sem reiniciar a ativação)
  env.state.today = '2027-01-10';
  const o = phase('ph_ok'); assert.equal(o.phase, 'renewal'); assert.equal(o.steps.account && o.steps.business && o.steps.approval, true); assert.equal(o.steps.commercial, false);
  assert.equal(env.notice('ph_ok').payment.reason, 'expired');
  // conta anterior à política (coorte vazia) com a política desligada: legada, nunca vira ativação
  const off = world({ props: { COMMERCIAL_POLICY_ACTIVE: 'false' } }); off.cfg(OFFER); off.pro('ph_old', { commercial_cohort: 'legacy', approval_status: '' });
  assert.equal(off.notice('ph_old').onboarding.phase, 'legacy'); assert.equal(off.notice('ph_old').onboarding.completed, true);
});
