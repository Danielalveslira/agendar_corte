/**
 * Medição SINTÉTICA (simulação em Node; não é Apps Script real) do custo do resumo comercial do profissional, do histórico e da oferta pública.
 * Uso: node tests/measure-commercial.js — imprime leituras de planilha, bytes e tempo por volume de contas/pagamentos.
 */
const { createBackendWorld } = require('./helpers/backend-world');
const rows = [];
for (const total of [10, 200, 1000, 5000]) {
  const env = createBackendWorld();
  const { w } = env;
  env.ctx.Auth = { requireProfessional: token => w.Users.findById(token, true) };
  w.PlatformCommerce.run('t', 'a', 'op_measure_cfg_0001', 'settings', '', Object.assign({}, w.PlatformCommerce.settings(), { regular_amount_cents: 7990, promo_enabled: true, promo_price_cents: 3999, promo_months: 3, promo_limit: 10, trial_days: 7, pix_key: 'pix@agenda.test' }));
  const now = '2026-12-01T00:00:00';
  w.DB.appendRows('USERS', Array.from({ length: total }, (_, i) => ({ user_id: 'p' + i, name: 'Pro ' + i, email: 'p' + i + '@x.test', phone: '(84) 99999-0000', role: 'professional', status: 'active', slug: 'p' + i,
    city: 'Natal', state: 'RN', approval_status: 'approved', commercial_cohort: 'new', booking_visible: 'true', created_at: now })));
  w.DB.appendRows('PLATFORM_CONTRACTS', Array.from({ length: total }, (_, i) => ({ id: 'c' + i, user_id: 'p' + i, kind: 'paid', status: 'confirmed', plan: 'regular:x', start_date: '2026-11-01', end_date: '2027-01-30', amount_cents: '7990', payment_id: 'pay' + i, created_at: now })));
  w.DB.appendRows('PLATFORM_PAYMENTS', Array.from({ length: total * 3 }, (_, i) => ({ id: 'pay' + i, user_id: 'p' + (i % total), contract_id: 'c' + (i % total), kind: 'receipt', amount_cents: '7990', method: 'pix', paid_date: '2026-11-0' + (1 + i % 9), reference: 'R' + i, created_at: now, product_type: 'subscription' })));
  const user = w.Users.findById('p0', true), reads = () => w.DB.readCount(), measure = fn => { const r0 = reads(), t0 = process.hrtime.bigint(); const out = fn(); return { out, reads: reads() - r0, ms: Math.round(Number(process.hrtime.bigint() - t0) / 1e6) }; };
  const summary = measure(() => w.PlatformAdmin.noticeForUser(user)), history = measure(() => w.PlatformAdmin.subscriptionHistory('p0', 1)), offer = measure(() => w.PlatformAdmin.publicOffer());
  rows.push({ contas: total, pagamentos: total * 3, leituras_resumo: summary.reads, ms_resumo: summary.ms, bytes_resumo: JSON.stringify(summary.out).length,
    leituras_historico: history.reads, ms_historico: history.ms, bytes_historico: JSON.stringify(history.out).length, leituras_oferta: offer.reads, ms_oferta: offer.ms, bytes_oferta: JSON.stringify(offer.out).length });
}
console.table(rows);
console.log(JSON.stringify(rows));

/* Linha de base: o que o aviso anterior já exigia (contexto + estado oficial + configurações), sem o resumo novo. */
{
  const env = createBackendWorld(); const { w } = env;
  const now = '2026-12-01T00:00:00', total = 1000;
  w.DB.appendRows('USERS', Array.from({ length: total }, (_, i) => ({ user_id: 'p' + i, name: 'Pro ' + i, email: 'p' + i + '@x.test', phone: '(84) 99999-0000', role: 'professional', status: 'active', slug: 'p' + i, city: 'Natal', state: 'RN', approval_status: 'approved', commercial_cohort: 'new', created_at: now })));
  w.DB.appendRows('PLATFORM_CONTRACTS', Array.from({ length: total }, (_, i) => ({ id: 'c' + i, user_id: 'p' + i, kind: 'paid', status: 'confirmed', plan: 'regular:x', start_date: '2026-11-01', end_date: '2027-01-30', amount_cents: '7990', created_at: now })));
  const user = w.Users.findById('p0', true);
  const r0 = w.DB.readCount(); const ctx = w.CommercialPolicy.context([user], true); w.CommercialPolicy.status(user, ctx); w.PlatformCommerce.settings();
  const base = w.DB.readCount() - r0; const r1 = w.DB.readCount(); w.PlatformAdmin.noticeForUser(user);
  console.log(JSON.stringify({ linha_de_base_leituras: base, resumo_novo_leituras: w.DB.readCount() - r1, nota: 'simulação; o resumo novo não acrescenta leituras ao que o aviso anterior já fazia' }));
}
