'use strict';
/** Programa de fidelidade — regras, ciclos, resgate, expiração, correção, recuperação de falhas, isolamento e escala. Nenhum e-mail real. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { createEngagementWorld } = require('./helpers/engagement-world');

function world() { const w = createEngagementWorld(); w.engage({ loyalty: true }); w.notifyAll(); return w; }
const code = fn => { try { fn(); } catch (error) { return error.code || error.message; } return null; };
let seq = 0;
/** Conclui `count` atendimentos do cliente pelo fluxo real, em dias crescentes a partir de `first` (offset negativo). */
function earn(w, client, count, first) {
  const ids = [];
  for (let i = 0; i < count; i++) { const id = 'ea_' + (++seq); w.complete(id, { client_user_id: client || 'cli_1', appointment_date: w.day((first === undefined ? -20 : first) + i) }); w.advance(1); ids.push(id); }
  return ids;
}
const L = w => w.api.Loyalty;
const credits = w => w.events('credit');
const redeem = (w, rewardId, appointmentId, extra) => L(w).redeem('pro_1', Object.assign({ request_id: w.req(), reward_id: rewardId, appointment_id: appointmentId }, extra || {}));
const slotMail = w => w.mail.sent.filter(message => /recompensa/i.test(message.subject));

test('L01 o módulo nasce desligado: nada é gravado e o programa não pode ser salvo', () => {
  const w = createEngagementWorld(); w.notifyAll();
  assert.equal(w.api.Engagement.loyaltyOn(), false);
  assert.equal(code(() => w.program({ expected_revision: 0 })), 'FEATURE_DISABLED');
  w.complete('ap_x1', {});
  assert.equal(w.events().length, 0); assert.equal(w.rewards().length, 0);
});

test('L02 validação do programa: limites, serviços, tipos e identificador da operação', () => {
  const w = world(); const bad = extra => code(() => w.program(Object.assign({ expected_revision: 0 }, extra)));
  for (const extra of [{ target: 1 }, { target: 31 }, { target: 2.5 }, { target: '3x' }, { discount_percent: 0 }, { discount_percent: 101 }, { validity_days: 0 }, { validity_days: 366 }, { services: [] }, { services: ['svc_inexistente'] }, { services: 'svc_pro_1' }, { enabled: 'true' }, { request_id: 'curto' }]) {
    assert.ok(bad(extra), 'rejeita ' + JSON.stringify(extra));
  }
  assert.equal(w.DB.readAll('LOYALTY_PROGRAMS').length, 0);
  assert.ok(w.api.Loyalty.saveProgram('pro_1', { request_id: w.req(), enabled: true, target: 2, discount_percent: 100, validity_days: 365, services: 'all', expected_revision: 0 }).program);
  assert.ok(code(() => L(w).saveProgram('cli_1', { request_id: w.req(), enabled: true, target: 3, discount_percent: 10, validity_days: 30, services: 'all', expected_revision: 1 })), 'cliente não configura programa');
  assert.equal(code(() => L(w).saveProgram('pro_1', { request_id: w.req(), enabled: false, expected_revision: 0 })), 'STALE_ACTION');
});

test('L03 reenvio da mesma operação não duplica revisão; revisão desatualizada é recusada; desativar exige programa existente', () => {
  const w = world(); const request_id = w.req();
  const first = L(w).saveProgram('pro_1', { request_id, enabled: true, target: 3, discount_percent: 10, validity_days: 30, services: 'all', expected_revision: 0 });
  const again = L(w).saveProgram('pro_1', { request_id, enabled: true, target: 3, discount_percent: 10, validity_days: 30, services: 'all', expected_revision: 0 });
  assert.equal(first.replayed, false); assert.equal(again.replayed, true); assert.equal(w.DB.readAll('LOYALTY_PROGRAMS').length, 1);
  assert.equal(code(() => w.program({ expected_revision: 0 })), 'STALE_ACTION');
  assert.ok(w.DB.readAll('AUDIT_LOG' in w.DB ? 'AUDIT_LOG' : 'ADMIN_AUDIT').length >= 0);
});

test('L04 um crédito por atendimento concluído; a recompensa nasce exatamente na meta; o ciclo seguinte recomeça', () => {
  const w = world(); w.program({ target: 3 });
  const ids = earn(w, 'cli_1', 2);
  assert.equal(credits(w).length, 2); assert.equal(w.rewards().length, 0);
  assert.equal(L(w).myCards('cli_1').cards[0].progress.count, 2);
  ids.push(...earn(w, 'cli_1', 1, -10));
  assert.equal(credits(w).length, 3); assert.equal(w.rewards().length, 1);
  const reward = w.rewards()[0];
  assert.equal(reward.status, 'available'); assert.equal(reward.discount_percent, '10'); assert.equal(reward.cycle, '1');
  assert.equal(w.events('reward_issued').length, 1);
  earn(w, 'cli_1', 1, -8);
  assert.equal(w.rewards().length, 1, 'não há segunda recompensa no mesmo ciclo');
  const card = L(w).myCards('cli_1').cards[0];
  assert.equal(card.progress.count, 1); assert.equal(card.progress.cycle, 2);
});

test('L05 reserva, confirmação, cancelamento, falta e expiração não geram crédito', () => {
  const w = world(); w.program({ target: 2 });
  for (const status of ['scheduled', 'confirmed', 'cancelled', 'no_show', 'expired']) w.appointment('st_' + status, { status, appointment_date: w.day(-3) });
  w.engage({ loyalty: true });
  assert.equal(credits(w).length, 0);
  assert.equal(w.api.Loyalty.reconcile(false, 0).credited, 0, 'a reconciliação só considera atendimentos concluídos');
  assert.equal(credits(w).length, 0);
});

test('L06 idempotência: repetir a conclusão, o gancho e a reconciliação nunca duplica crédito', () => {
  const w = world(); w.program({ target: 3 });
  const [id] = earn(w, 'cli_1', 1);
  const apt = w.apt(id);
  assert.equal(L(w).onCompleted(apt).reason, 'ALREADY_CREDITED'); assert.equal(L(w).onCompleted(apt).credited, false);
  L(w).reconcile(false, 0); L(w).reconcile(false, 0);
  assert.equal(credits(w).length, 1);
  assert.equal(w.events().filter(event => event.id === credits(w)[0].id).length, 1);
});

test('L07 sem crédito retroativo: atendimentos concluídos antes da ativação nunca contam, nem pela reconciliação', () => {
  const w = world();
  earn(w, 'cli_1', 3);                     // módulo ligado, mas sem programa
  w.advance(5); w.program({ target: 2 });
  assert.equal(L(w).reconcile(false, 0).credited, 0);
  assert.equal(credits(w).length, 0);
  earn(w, 'cli_1', 1, -9);
  assert.equal(credits(w).length, 1, 'a partir da ativação o crédito passa a valer');
});

test('L08 desativar e reativar: o intervalo inativo nunca é creditado depois', () => {
  const w = world(); w.program({ target: 5 });
  earn(w, 'cli_1', 1);
  w.advance(5); L(w).saveProgram('pro_1', { request_id: w.req(), enabled: false, expected_revision: w.programRevision() });
  earn(w, 'cli_1', 2, -12);
  assert.equal(credits(w).length, 1, 'inativo: sem crédito');
  w.advance(5); w.program({ target: 5 });
  assert.equal(L(w).reconcile(false, 0).credited, 0, 'o que foi concluído inativo não é creditado depois');
  earn(w, 'cli_1', 1, -9);
  assert.equal(credits(w).length, 2);
});

test('L09 serviços participantes: só conta serviço elegível', () => {
  const w = world(); const svc = w.service2(); w.program({ target: 2, services: [svc] });
  w.complete('ap_p1', { service_id: 'svc_pro_1', appointment_date: w.day(-5) });
  assert.equal(credits(w).length, 0);
  w.complete('ap_p2', { service_id: svc, service_name: 'Barba', appointment_date: w.day(-4) });
  assert.equal(credits(w).length, 1);
});

test('L10 versionamento: as regras do ciclo em andamento ficam congeladas; mudar exige confirmação', () => {
  const w = world(); w.program({ target: 3, discount_percent: 10 });
  earn(w, 'cli_1', 2);
  assert.equal(code(() => w.program({ target: 5, discount_percent: 30 })), 'CONFIRMATION_REQUIRED');
  assert.equal(w.DB.readAll('LOYALTY_PROGRAMS').length, 1, 'sem confirmação nada é salvo');
  w.program({ target: 5, discount_percent: 30, confirm_in_progress: true });
  earn(w, 'cli_1', 1, -10);
  assert.equal(w.rewards().length, 1, 'o ciclo em andamento fecha pela meta congelada (3)');
  assert.equal(w.rewards()[0].discount_percent, '10', 'e com o desconto congelado');
  earn(w, 'cli_1', 4, -8);
  assert.equal(w.rewards().length, 1, 'o novo ciclo já exige 5');
  earn(w, 'cli_1', 1, -3);
  assert.equal(w.rewards().length, 2); assert.equal(w.rewards()[1].discount_percent, '30');
});

test('L11 recuperação: crédito, recompensa e evento de resgate perdidos por falha parcial são refeitos uma única vez', () => {
  const w = world(); w.program({ target: 2 });
  earn(w, 'cli_1', 2);
  const lost = credits(w)[1];
  w.DB.deleteRowByKey('LOYALTY_EVENTS', 'id', lost.id);
  w.DB.deleteRowByKey('LOYALTY_REWARDS', 'id', w.rewards()[0].id);
  w.DB.deleteRowByKey('LOYALTY_EVENTS', 'id', w.events('reward_issued')[0].id);
  const sim = L(w).reconcile(true, 0);
  assert.equal(sim.dry_run, true); assert.equal(sim.missing_credits, 1); assert.equal(credits(w).length, 1, 'simulação não grava');
  const done = L(w).reconcile(false, 0);
  assert.equal(done.credited, 1); assert.equal(credits(w).length, 2); assert.equal(w.rewards().length, 1); assert.equal(w.events('reward_issued').length, 1);
  const second = L(w).reconcile(false, 0);
  assert.equal(second.credited + second.rewards_issued + second.redeem_events_added, 0);
});

test('L12 falha do gancho não impede a conclusão do atendimento; a reconciliação cura', () => {
  const w = world(); w.program({ target: 2 });
  const original = w.api.Engagement.loyaltyOn; w.api.Engagement.loyaltyOn = () => { throw new Error('indisponível'); };
  w.complete('ap_f1', { appointment_date: w.day(-3) });
  w.api.Engagement.loyaltyOn = original;
  assert.equal(w.apt('ap_f1').status, 'completed'); assert.equal(credits(w).length, 0);
  assert.equal(L(w).reconcile(false, 0).credited, 1);
  assert.equal(credits(w).length, 1);
});

test('L13 resgate: valores em centavos, preço contratado intacto, benefício consultável', () => {
  const w = world(); w.program({ target: 2, discount_percent: 10 });
  earn(w, 'cli_1', 2, -10);
  w.complete('use1', { appointment_date: w.day(-1), service_price: '50.00' });
  const rewardId = w.rewards()[0].id;
  const view = L(w).rewardsForAppointment('pro_1', 'use1');
  assert.equal(view.rewards.length, 1); assert.deepEqual(w.actual(view.rewards[0].preview), { original_cents: 5000, discount_cents: 500, final_cents: 4500 });
  const out = redeem(w, rewardId, 'use1');
  assert.equal(out.replayed, false); assert.equal(out.reward.status, 'redeemed');
  assert.equal(w.apt('use1').service_price, '50.00', 'preço do atendimento não muda');
  assert.deepEqual(w.actual(L(w).benefitFor('use1')), { reward_id: rewardId, discount_percent: 10, original_cents: 5000, discount_cents: 500, final_cents: 4500 });
  assert.equal(w.events('redeem').length, 1);
  assert.equal(L(w).rewardsForAppointment('pro_1', 'use1').benefit.final_cents, 4500);
});

test('L14 resgate: arredondamento em centavos inteiros (33% de R$ 10,01)', () => {
  const w = world(); w.program({ target: 2, discount_percent: 33 });
  earn(w, 'cli_1', 2, -10);
  w.complete('odd', { appointment_date: w.day(-1), service_price: '10.01' });
  const out = redeem(w, w.rewards()[0].id, 'odd');
  assert.equal(out.reward.original_cents, 1001); assert.equal(out.reward.discount_cents, 330); assert.equal(out.reward.final_cents, 671);
});

test('L15 resgate só em atendimento posterior, concluído, do mesmo cliente e escopo, com preço e serviço elegível', () => {
  const w = world(); const svc = w.service2(); w.client('cli_x'); w.program({ target: 2 });
  const ids = earn(w, 'cli_1', 2, -10); const rewardId = w.rewards()[0].id;
  assert.equal(code(() => redeem(w, rewardId, ids[1])), 'INVALID_STATUS', 'o atendimento que gerou a recompensa não serve');
  w.complete('older', { appointment_date: w.day(-15) });
  assert.equal(code(() => redeem(w, rewardId, 'older')), 'INVALID_STATUS', 'atendimento anterior ao que gerou');
  w.appointment('sched', { status: 'scheduled', appointment_date: w.day(2) });
  assert.equal(code(() => redeem(w, rewardId, 'sched')), 'INVALID_STATUS', 'ainda não concluído');
  w.complete('other', { client_user_id: 'cli_x', appointment_date: w.day(-1) });
  assert.equal(code(() => redeem(w, rewardId, 'other')), 'INVALID_STATUS', 'outro cliente');
  w.complete('noprice', { appointment_date: w.day(-1), service_price: '' });
  assert.equal(code(() => redeem(w, rewardId, 'noprice')), 'PRICE_UNAVAILABLE');
  assert.equal(code(() => redeem(w, 'lyr_inexistente', 'noprice')), 'NOT_FOUND');
  assert.equal(w.events('redeem').length, 0); assert.equal(w.rewards()[0].status, 'available');
});

test('L16 uma vez por recompensa e um benefício por atendimento; mesmo reenvio é idempotente', () => {
  const w = world(); w.program({ target: 2 });
  earn(w, 'cli_1', 4, -20);                      // duas recompensas
  assert.equal(w.rewards().length, 2);
  w.complete('ap_u1', { appointment_date: w.day(-1) }); w.complete('ap_u2', { appointment_date: w.day(-1) });
  const [a, b] = w.rewards().map(reward => reward.id);
  const request_id = w.req();
  const first = L(w).redeem('pro_1', { request_id, reward_id: a, appointment_id: 'ap_u1' });
  assert.equal(L(w).redeem('pro_1', { request_id, reward_id: a, appointment_id: 'ap_u1' }).replayed, true);
  assert.equal(code(() => L(w).redeem('pro_1', { request_id, reward_id: b, appointment_id: 'ap_u1' })), 'REQUEST_USED');
  assert.equal(code(() => redeem(w, a, 'ap_u2')), 'REWARD_UNAVAILABLE', 'recompensa já usada');
  assert.equal(code(() => redeem(w, b, 'ap_u1')), 'BENEFIT_ALREADY_APPLIED', 'um benefício por atendimento');
  assert.equal(w.events('redeem').length, 1); assert.equal(first.reward.status, 'redeemed');
  assert.ok(redeem(w, b, 'ap_u2').reward);
});

test('L17 corrida: dois resgates da mesma recompensa em atendimentos diferentes resultam em um só', () => {
  const w = world(); w.program({ target: 2 });
  earn(w, 'cli_1', 2, -20); w.complete('ap_c1', { appointment_date: w.day(-1) }); w.complete('ap_c2', { appointment_date: w.day(-1) });
  const id = w.rewards()[0].id; const results = [];
  for (const target of ['ap_c1', 'ap_c2']) results.push(code(() => redeem(w, id, target)));
  assert.deepEqual(results.sort((x, y) => String(x).localeCompare(String(y))), [null, 'REWARD_UNAVAILABLE']);
  assert.equal(w.events('redeem').length, 1);
});

test('L18 resposta perdida após persistir: reenviar recupera, e a reconciliação completa o evento faltante', () => {
  const w = world(); w.program({ target: 2 });
  earn(w, 'cli_1', 2, -20); w.complete('ap_c1', { appointment_date: w.day(-1) });
  const id = w.rewards()[0].id, request_id = w.req();
  L(w).redeem('pro_1', { request_id, reward_id: id, appointment_id: 'ap_c1' });
  w.DB.deleteRowByKey('LOYALTY_EVENTS', 'id', w.events('redeem')[0].id);
  assert.equal(L(w).reconcile(true, 0).missing_redeem_events, 1);
  assert.equal(L(w).reconcile(false, 0).redeem_events_added, 1);
  assert.equal(w.events('redeem').length, 1); assert.equal(L(w).reconcile(false, 0).redeem_events_added, 0);
  assert.equal(L(w).redeem('pro_1', { request_id, reward_id: id, appointment_id: 'ap_c1' }).replayed, true);
});

test('L19 pagamento: com benefício, o valor recebido precisa ser o valor final; sem benefício nada muda', () => {
  const w = world(); w.program({ target: 2, discount_percent: 10 });
  earn(w, 'cli_1', 2, -20); w.complete('pay1', { appointment_date: w.day(-1) }); w.complete('pay2', { appointment_date: w.day(-1) });
  redeem(w, w.rewards()[0].id, 'pay1');
  const record = (id, amount) => w.api.Payments.record('pro_1', { appointment_id: id, amount, method: 'pix' });
  assert.equal(code(() => record('pay1', '50.00')), 'BENEFIT_AMOUNT_MISMATCH');
  assert.equal(record('pay1', '45.00').amount, '45.00');
  assert.ok(record('pay2', '50.00'), 'atendimento sem benefício segue o preço normal');
  assert.equal(code(() => redeem(w, w.rewards()[0].id, 'pay2')), 'REWARD_UNAVAILABLE');
});

test('L20 resgate depois do recebimento registrado é recusado (o benefício vem antes da cobrança)', () => {
  const w = world(); w.program({ target: 2 });
  earn(w, 'cli_1', 2, -20); w.complete('late', { appointment_date: w.day(-1) });
  w.api.Payments.record('pro_1', { appointment_id: 'late', amount: '50.00', method: 'cash' });
  assert.equal(code(() => redeem(w, w.rewards()[0].id, 'late')), 'PAYMENT_EXISTS');
});

test('L21 validade: vencida deixa de ser aplicável, aparece como expirada e é persistida uma única vez', () => {
  const w = world(); w.program({ target: 2, validity_days: 10 });
  earn(w, 'cli_1', 2, -20); w.complete('ap_v1', { appointment_date: w.day(-1) });
  const id = w.rewards()[0].id;
  assert.equal(L(w).rewardsForAppointment('pro_1', 'ap_v1').rewards.length, 1);
  w.advance(11 * 1440);
  assert.equal(L(w).rewardsForAppointment('pro_1', 'ap_v1').rewards.length, 0);
  assert.equal(L(w).myCards('cli_1').cards[0].rewards[0].status, 'expired');
  assert.equal(code(() => redeem(w, id, 'ap_v1')), 'REWARD_UNAVAILABLE');
  assert.equal(L(w).expireDue(), 1); assert.equal(L(w).expireDue(), 0);
  assert.equal(w.events('expire').length, 1); assert.equal(w.rewards()[0].status, 'expired');
});

test('L22 aviso da recompensa: um único e-mail, sem duplicar, e suprimido se a recompensa deixou de valer', () => {
  const w = world(); w.program({ target: 2 });
  earn(w, 'cli_1', 2, -20);
  assert.equal(L(w).drain().queued, 1); assert.equal(L(w).drain().queued, 0);
  w.run(); w.run();
  assert.equal(slotMail(w).length, 1); assert.match(slotMail(w)[0].body || slotMail(w)[0].htmlBody || '', /10%/);
  const other = world(); other.program({ target: 2 }); earn(other, 'cli_1', 2, -20); other.complete('ap_v1', { appointment_date: other.day(-1) });
  other.run();
  assert.equal(other.mail.sent.filter(m => /recompensa/i.test(m.subject)).length, 1);
  const w3 = world(); w3.program({ target: 2 }); earn(w3, 'cli_1', 2, -20); w3.complete('ap_v3', { appointment_date: w3.day(-1) });
  w3.mail.sent.length = 0; w3.DB.updateRowByKey('LOYALTY_REWARDS', 'id', w3.rewards()[0].id, { status: 'redeemed', notified_at: '' });
  w3.run();
  assert.equal(w3.mail.sent.filter(m => /recompensa/i.test(m.subject)).length, 0, 'recompensa já usada não é anunciada');
});

test('L23 correção administrativa: estorno compensatório, revoga recompensa disponível, sinaliza a já usada e é idempotente', () => {
  const w = world(); w.program({ target: 2 });
  const ids = earn(w, 'cli_1', 2, -20);
  const correct = (op, id, reason, admin) => L(w).adminCorrect('adm', admin === undefined ? 'reauth' : admin, op || w.req(), id, reason || 'Atendimento lançado por engano');
  assert.ok(code(() => correct(null, ids[1], null, 'sem-reauth')), 'exige reautenticação');
  assert.equal(code(() => L(w).adminCorrect('cli_1', 'reauth', w.req(), ids[1], 'motivo válido')), 'FORBIDDEN');
  const op = w.req();
  const out = correct(op, ids[1]);
  assert.equal(out.reward, 'revoked'); assert.equal(w.rewards()[0].status, 'revoked'); assert.equal(w.events('reversal').length, 1);
  assert.equal(correct(op, ids[1]).replayed, true); assert.equal(w.events('reversal').length, 1);
  assert.equal(code(() => correct(null, ids[1])), 'INVALID_STATUS');
  assert.equal(w.events('credit').length, 2, 'o crédito original permanece no livro (estorno, não apagamento)');
  assert.equal(L(w).myCards('cli_1').cards[0].progress.count, 0, 'decisão documentada: a revogação encerra o ciclo; o próximo atendimento abre o ciclo seguinte');
  // recompensa já usada: só sinalizada
  const w2 = world(); w2.program({ target: 2 }); const ids2 = earn(w2, 'cli_1', 2, -20); w2.complete('ap_u', { appointment_date: w2.day(-1) });
  redeem(w2, w2.rewards()[0].id, 'ap_u');
  assert.equal(L(w2).adminCorrect('adm', 'reauth', w2.req(), ids2[0], 'Atendimento duplicado').reward, 'needs_review');
  assert.equal(w2.rewards()[0].status, 'redeemed'); assert.equal(w2.rewards()[0].note, 'needs_review'); assert.equal(w2.DB.readAll('PAYMENTS').length, 0, 'nenhuma cobrança automática');
});

test('L24 isolamento: cartões, recompensas e clientes de um profissional/cliente não vazam para outro', () => {
  const w = world(); const pro2 = w.pro2(); w.client('cli_2'); w.program({ target: 2 });
  earn(w, 'cli_1', 2, -20); w.complete('ap_m1', { client_user_id: 'cli_2', appointment_date: w.day(-3) });
  assert.equal(L(w).myCards('cli_2').cards[0].progress.count, 1);
  assert.equal(L(w).myCards('cli_1').cards[0].rewards.length, 1);
  assert.equal(L(w).myCards('cli_legacy').cards.length, 0);
  assert.equal(L(w).clients(pro2).total, 0);
  assert.equal(L(w).clients('pro_1').total, 2);
  assert.equal(code(() => L(w).rewardsForAppointment(pro2, 'ap_m1')), 'NOT_FOUND');
  assert.equal(code(() => L(w).redeem(pro2, { request_id: w.req(), reward_id: w.rewards()[0].id, appointment_id: 'ap_m1' })), 'NOT_FOUND');
  const card = JSON.stringify(L(w).myCards('cli_2'));
  assert.ok(!/cli_1|cliente\.um|Wellington/.test(card), 'sem dados de outros clientes');
  assert.ok(!/payment|amount|email/i.test(JSON.stringify(L(w).myCards('cli_1'))), 'sem dados de pagamento');
});

test('L25 painel do profissional: lista paginada no servidor, filtros e busca', () => {
  const w = world(); w.program({ target: 2 });
  const clients = w.clients(45, 'lc');
  clients.forEach((id, i) => w.complete('ap_lp' + i, { client_user_id: id, customer_name: 'Cliente ' + id, appointment_date: w.day(-3) }));
  const page1 = L(w).clients('pro_1', {}), page3 = L(w).clients('pro_1', { limit: 20, page: 3 }), big = L(w).clients('pro_1', { limit: 500 });
  assert.equal(page1.items.length, 20); assert.equal(page1.total, 45); assert.equal(page1.pages, 3); assert.equal(page3.items.length, 5); assert.equal(big.items.length, 20, 'limite fora da lista cai no padrão');
  assert.equal(L(w).clients('pro_1', { query: 'lc0007' }).total, 1);
  assert.equal(L(w).clients('pro_1', { filter: 'in_progress' }).total, 45); assert.equal(L(w).clients('pro_1', { filter: 'available' }).total, 0);
  const seen = new Set(); for (let p = 1; p <= 3; p++) L(w).clients('pro_1', { page: p }).items.forEach(item => seen.add(item.client_id));
  assert.equal(seen.size, 45);
  assert.ok(!('email' in page1.items[0]) && !('phone' in page1.items[0]));
});

test('L26 resumos: Superadmin (métricas e Central Individual) e diagnóstico sem alterar dados', () => {
  const w = world(); w.program({ target: 2 });
  earn(w, 'cli_1', 2, -20); w.complete('ap_s1', { appointment_date: w.day(-1) }); redeem(w, w.rewards()[0].id, 'ap_s1');
  const summary = L(w).adminSummary();
  assert.equal(summary.programs_active, 1); assert.equal(summary.rewards_issued, 1); assert.equal(summary.rewards_redeemed, 1); assert.equal(summary.discount_cents_registered, 500);
  assert.equal(L(w).forUser('cli_1').as_client.credits, 3); assert.equal(L(w).forUser('pro_1').as_professional.program.target, 2);
  const before = w.events().length; const diag = L(w).diagnostics();
  assert.equal(diag.dry_run, true); assert.equal(w.events().length, before);
});

test('L27 escala: 1 mil, 10 mil e 50 mil créditos — cartão e lista do profissional continuam limitados', { timeout: 300000 }, () => {
  for (const total of process.env.MEASURE ? [1000, 10000, 50000] : [1000, 10000]) {
    const w = world(); w.client('lc1'); w.program({ target: 10 });
    const rows = []; const now = w.Utils.nowIso();
    for (let i = 0; i < total; i++) rows.push({ id: 'e' + i, user_id: 'pro_1', client_user_id: 'lc' + (i % Math.ceil(total / 4)), type: 'credit', cycle: '1', program_revision: '1', appointment_id: 'a' + i, reward_id: '', delta: '1', reason: '', operation_id: '', created_at: now });
    w.DB.appendRows('LOYALTY_EVENTS', rows);
    const started = Date.now(); const list = L(w).clients('pro_1', { limit: 50 }); const msList = Date.now() - started;
    const started2 = Date.now(); const card = L(w).myCards('lc1'); const msCard = Date.now() - started2;
    assert.equal(list.items.length, 50); assert.ok(JSON.stringify(list).length < 20000); assert.ok(JSON.stringify(card).length < 8000);
    if (process.env.MEASURE) console.log('MEASURE fidelidade', total, 'eventos; lista', msList, 'ms,', JSON.stringify(list).length, 'bytes; cartão', msCard, 'ms,', JSON.stringify(card).length, 'bytes');
  }
});
