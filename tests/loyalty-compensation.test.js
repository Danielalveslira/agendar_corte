'use strict';
/**
 * Fidelidade — compensação de créditos. O estorno de UM atendimento invalida só o crédito dele: os demais créditos válidos de uma recompensa
 * revogada voltam ao saldo, nunca valem para duas recompensas e o histórico (revogada, vencida, resgatada) é preservado. Nenhum e-mail real.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { createEngagementWorld } = require('./helpers/engagement-world');

function world(target) { const w = createEngagementWorld(); w.engage({ loyalty: true }); w.notifyAll(); w.program({ target: target || 6 }); return w; }
const code = fn => { try { fn(); } catch (error) { return error.code || error.message; } return null; };
let seq = 0;
/** Conclui `count` atendimentos do cliente, um por dia, pelo fluxo real (gera crédito). Devolve os ids dos atendimentos. */
function earn(w, count, client) {
  const ids = [];
  for (let i = 0; i < count; i++) { const id = 'lc_' + (++seq); w.complete(id, { client_user_id: client || 'cli_1', appointment_date: w.day(-28 + ((seq + i) % 27)) }); w.advance(1); ids.push(id); }
  return ids;
}
const L = w => w.api.Loyalty;
const card = (w, client) => L(w).myCards(client || 'cli_1').cards[0];
const live = w => w.rewards().filter(reward => reward.status !== 'revoked');
const creditIds = reward => String(reward.credit_ids).split(',').filter(Boolean);
const creditOf = (w, appointmentId) => w.events('credit').find(event => event.appointment_id === appointmentId);
const snapshot = w => JSON.stringify([w.events(), w.rewards()]);
const redeemOn = (w, rewardId) => { w.complete('rd_' + (++seq), { appointment_date: w.day(-1) }); return L(w).redeem('pro_1', { request_id: w.req(), reward_id: rewardId, appointment_id: 'rd_' + seq }); };

/** Invariantes que valem depois de QUALQUER sequência de eventos. */
function assertInvariants(w, label) {
  const lives = live(w), used = new Map();
  for (const reward of lives) {
    for (const id of creditIds(reward)) { assert.ok(!used.has(id), label + ': crédito ' + id + ' usado em duas recompensas'); used.set(id, reward.id); }
    assert.equal(creditIds(reward).length, Number(w.DB.readAll('LOYALTY_PROGRAMS').find(p => p.revision === reward.program_revision && p.user_id === 'pro_1').target), label + ': recompensa consome exatamente a meta');
  }
  const reversed = new Set(w.events('reversal').map(event => event.appointment_id));
  for (const reward of lives.filter(item => item.status === 'available')) {
    for (const id of creditIds(reward)) assert.ok(!reversed.has(w.events('credit').find(event => event.id === id).appointment_id), label + ': recompensa disponível com crédito estornado');
  }
  const validIds = w.events('credit').filter(event => !reversed.has(event.appointment_id)).map(event => event.id);
  const free = validIds.filter(id => !used.has(id));
  assert.equal(card(w) ? card(w).progress.count : 0, free.length, label + ': progresso = créditos válidos livres');
  assert.equal(L(w).reconcile(true, 0).missing_rewards, 0, label + ': nenhum saldo comporta uma recompensa que não foi emitida');
}

test('LC01 exemplo da regra: 6 válidos → recompensa; 1 invalidado → revogada; 5 créditos preservados; novo atendimento → nova recompensa', () => {
  const w = world(6);
  const ids = earn(w, 6);
  assert.equal(live(w).length, 1); assert.equal(live(w)[0].status, 'available');
  const first = live(w)[0].id;
  const out = w.correct(ids[2], 'Atendimento lançado por engano');
  assert.equal(out.outcome, 'revoke'); assert.equal(out.new_rewards, 0);
  assert.equal(w.rewards().find(reward => reward.id === first).status, 'revoked', 'recompensa não usada é revogada e fica no histórico');
  assert.equal(live(w).length, 0);
  assert.equal(card(w).progress.count, 5, 'os 5 créditos válidos foram preservados (não se perdem com o ciclo)');
  assert.equal(w.events('credit').length, 6, 'o crédito estornado permanece no livro; o estorno é um evento à parte');
  assert.equal(w.events('reversal').length, 1); assert.equal(w.events('reward_revoked').length, 1);
  const [next] = earn(w, 1);
  assert.equal(live(w).length, 1, 'novo atendimento elegível conquista nova recompensa');
  const reward = live(w)[0];
  assert.notEqual(reward.id, first); assert.equal(card(w).progress.count, 0);
  assert.ok(!creditIds(reward).includes(creditOf(w, ids[2]).id), 'o crédito estornado nunca entra na nova recompensa');
  assert.ok(creditIds(reward).includes(creditOf(w, next).id));
  assertInvariants(w, 'LC01');
});

test('LC02 um crédito nunca vale para duas recompensas (sequências variadas, determinísticas)', () => {
  const w = world(3);
  let rnd = 12345; const next = n => { rnd = (rnd * 1103515245 + 12345) & 0x7fffffff; return rnd % n; };
  const all = [];
  for (let step = 0; step < 40; step++) {
    const action = next(5);
    if (action <= 2 || !all.length) all.push(...earn(w, 1 + next(2)));
    else {
      const candidates = all.filter(id => !w.events('reversal').some(event => event.appointment_id === id));
      if (candidates.length) w.correct(candidates[next(candidates.length)], 'Correção ' + step);
    }
    assertInvariants(w, 'passo ' + step);
  }
  const before = snapshot(w);
  L(w).reconcile(false, 0); L(w).reconcile(false, 0);
  assert.equal(snapshot(w), before, 'a reconciliação não altera um estado consistente');
});

test('LC03 várias recompensas: o estorno afeta só a recompensa do crédito; as demais permanecem intactas', () => {
  const w = world(3);
  const ids = earn(w, 6);
  const [rewardA, rewardB] = w.rewards().sort((a, b) => Number(a.cycle) - Number(b.cycle));
  assert.equal(rewardA.cycle, '1'); assert.equal(rewardB.cycle, '2');
  w.correct(ids[1], 'Duplicado');
  assert.equal(w.rewards().find(reward => reward.id === rewardA.id).status, 'revoked');
  assert.equal(w.rewards().find(reward => reward.id === rewardB.id).status, 'available', 'recompensa de outro grupo de créditos não é tocada');
  assert.equal(card(w).progress.count, 2, 'os 2 créditos válidos da recompensa revogada voltam ao saldo');
  assertInvariants(w, 'LC03');
  earn(w, 1);
  assert.equal(live(w).length, 2); assert.equal(card(w).progress.count, 0);
  assertInvariants(w, 'LC03 depois');
});

test('LC04 novo ciclo já iniciado: créditos devolvidos + créditos posteriores formam a próxima recompensa, sem reutilizar nenhum', () => {
  const w = world(4);
  const ids = earn(w, 4); const first = live(w)[0];
  earn(w, 3);                                           // ciclo seguinte em andamento: 3 de 4
  assert.equal(card(w).progress.count, 3);
  const out = w.correct(ids[0], 'Atendimento inválido');   // devolve 3 créditos; saldo = 3 + 3 = 6 ≥ 4
  assert.equal(out.outcome, 'revoke'); assert.equal(out.new_rewards, 1, 'a correção já emite a recompensa que o saldo permite');
  assert.equal(w.rewards().find(reward => reward.id === first.id).status, 'revoked');
  assert.equal(live(w).length, 1); assert.equal(card(w).progress.count, 2, 'sobram 2 créditos livres');
  const used = creditIds(live(w)[0]);
  assert.equal(used.length, 4); assert.ok(!used.includes(creditOf(w, ids[0]).id));
  assertInvariants(w, 'LC04');
});

test('LC05 recompensa já resgatada: resgate preservado e sinalizado; sem cobrança, sem saldo negativo, sem tocar outras recompensas', () => {
  const w = world(3);
  const ids = earn(w, 6); const rewards = w.rewards().sort((a, b) => Number(a.cycle) - Number(b.cycle));
  redeemOn(w, rewards[0].id);
  const redeemedBefore = JSON.stringify(w.rewards()[0]);
  const preview = w.preview(ids[1]);
  assert.equal(preview.outcome, 'needs_review'); assert.equal(preview.reward.status, 'redeemed');
  const out = w.correct(ids[1], 'Atendimento duplicado');
  assert.equal(out.outcome, 'needs_review');
  const after = w.rewards().find(reward => reward.id === rewards[0].id);
  assert.equal(after.status, 'redeemed', 'o resgate é preservado'); assert.equal(after.note, 'needs_review'); assert.equal(after.discount_cents, JSON.parse(redeemedBefore).discount_cents);
  assert.equal(w.rewards().find(reward => reward.id === rewards[1].id).status, 'available', 'outras recompensas válidas não são revogadas');
  assert.equal(w.DB.readAll('PAYMENTS').length, 0, 'nenhuma cobrança automática');
  assert.equal(w.events('reward_review').length, 1);
  assert.equal(card(w).progress.count, 1, 'só sobra o crédito do atendimento do resgate; nada é "devolvido" de recompensa usada e o saldo nunca fica negativo');
  assert.equal(code(() => w.correct(ids[1], 'de novo')), 'INVALID_STATUS');
  const audit = w.DB.readAll('ADMIN_AUDIT').filter(row => row.action === 'loyalty_correction');
  assert.equal(audit.length, 1); assert.match(audit[0].after_json || audit[0].after || JSON.stringify(audit[0]), /needs_review/);
  assertInvariants(w, 'LC05');
});

test('LC06 recompensa vencida permanece no histórico e não ressuscita créditos', () => {
  const w = world(3);
  const ids = earn(w, 3); const reward = live(w)[0];
  w.advance(60 * 24 * 40);                                 // 40 dias: passa da validade de 30
  assert.equal(L(w).expireDue(), 1);
  assert.equal(w.rewards()[0].status, 'expired');
  assert.equal(w.preview(ids[0]).outcome, 'expired_unchanged');
  const out = w.correct(ids[0], 'Atendimento inválido');
  assert.equal(out.outcome, 'expired_unchanged');
  assert.equal(w.rewards().find(item => item.id === reward.id).status, 'expired');
  assert.equal(card(w).progress.count, 0, 'os créditos de uma recompensa que venceu não voltam ao saldo');
  assertInvariants(w, 'LC06');
});

test('LC07 versão das regras: o ciclo original mantém sua meta, e o ciclo novo usa as regras vigentes', () => {
  const w = world(3);
  const ids = earn(w, 3);                                    // ciclo 1 sob a revisão 1 (meta 3)
  w.program({ target: 5, confirm_in_progress: true });       // revisão 2 (meta 5)
  const rev1 = w.rewards()[0].program_revision;
  w.correct(ids[0], 'Duplicado');                            // devolve 2 créditos (revisão 1) ao saldo
  assert.equal(card(w).progress.count, 2);
  assert.equal(card(w).progress.target, 3, 'o ciclo reaberto continua sob as regras da revisão original');
  earn(w, 1);
  assert.equal(live(w).length, 1, 'fecha com 3 créditos (meta da revisão 1)'); assert.equal(live(w)[0].program_revision, rev1);
  earn(w, 2);
  assert.equal(card(w).progress.target, 5, 'o próximo ciclo nasce sob a revisão atual'); assert.equal(card(w).progress.count, 2);
  assertInvariants(w, 'LC07');
});

test('LC08 idempotência: mesma operação repetida não estorna nem emite de novo; execução interrompida é completada no reenvio', () => {
  const w = world(3);
  const ids = earn(w, 3);
  const preview = w.preview(ids[1]), op = w.req();
  const first = w.correct(ids[1], 'Motivo válido', { op, state: preview.state_token });
  const again = w.correct(ids[1], 'Motivo válido', { op, state: preview.state_token });
  assert.equal(first.replayed, false); assert.equal(again.replayed, true); assert.equal(again.outcome, 'revoke');
  assert.equal(w.events('reversal').length, 1); assert.equal(w.events('reward_revoked').length, 1);
  assert.equal(code(() => w.correct(ids[0], 'Outro atendimento', { op, state: w.preview(ids[0]).state_token })), 'REQUEST_USED');

  // falha no meio: o estorno foi gravado, mas a revogação não
  const w2 = world(3); const ids2 = earn(w2, 3);
  const state = w2.preview(ids2[1]).state_token, op2 = w2.req(), original = w2.DB.updateRowByKey;
  w2.DB.updateRowByKey = (sheet, ...rest) => { if (sheet === 'LOYALTY_REWARDS') { w2.DB.updateRowByKey = original; throw new Error('falha simulada de gravação'); } return original(sheet, ...rest); };
  assert.ok(code(() => w2.correct(ids2[1], 'Motivo válido', { op: op2, state })));
  assert.equal(w2.events('reversal').length, 1); assert.equal(w2.rewards()[0].status, 'available', 'estado intermediário: estornado, ainda não revogado');
  const healed = w2.correct(ids2[1], 'Motivo válido', { op: op2, state });
  assert.equal(healed.replayed, true); assert.equal(w2.rewards()[0].status, 'revoked'); assert.equal(w2.events('reversal').length, 1);
  assertInvariants(w2, 'LC08');
});

test('LC09 a prévia não grava nada; a confirmação recalcula e recusa se o estado mudou desde a prévia', () => {
  const w = world(3);
  const ids = earn(w, 3);
  const before = snapshot(w);
  const preview = w.preview(ids[1]);
  assert.equal(snapshot(w), before, 'prévia é somente leitura');
  assert.equal(preview.outcome, 'revoke'); assert.equal(preview.released_credits, 2); assert.equal(preview.balance.before, 0); assert.equal(preview.balance.after, 2);
  assert.equal(preview.balance.target, 3); assert.equal(preview.new_rewards, 0); assert.equal(preview.reward.status, 'available'); assert.equal(preview.professional.id, 'pro_1');
  // o profissional resgata a recompensa entre a prévia e a confirmação
  redeemOn(w, live(w)[0].id);
  assert.equal(code(() => w.correct(ids[1], 'Motivo válido', { state: preview.state_token })), 'STALE_ACTION');
  assert.equal(w.events('reversal').length, 0, 'nada foi gravado');
  assert.equal(w.preview(ids[1]).outcome, 'needs_review', 'a nova prévia mostra o impacto atualizado');
  // token inventado ou ausente
  assert.equal(code(() => w.correct(ids[1], 'Motivo válido', { state: 'a'.repeat(16) })), 'STALE_ACTION');
  assert.ok(code(() => L(w).adminCorrect('adm', 'reauth', w.req(), ids[1], 'Motivo válido')));
});

test('LC10 segurança da correção: sessão privilegiada, motivo obrigatório, nenhum caminho para criar crédito ou editar saldo', () => {
  const w = world(3);
  const ids = earn(w, 3); const state = w.preview(ids[0]).state_token;
  assert.ok(code(() => w.correct(ids[0], 'Motivo válido', { admin: 'sem-reauth', state })), 'exige reautenticação recente');
  assert.equal(code(() => L(w).adminCorrect('cli_1', 'reauth', w.req(), ids[0], 'Motivo válido', state)), 'FORBIDDEN');
  assert.equal(code(() => L(w).adminPreview('cli_1', 'reauth', ids[0])), 'FORBIDDEN');
  assert.equal(code(() => L(w).adminDetail('cli_1', 'reauth', 'cli_1', {})), 'FORBIDDEN');
  assert.ok(code(() => w.correct(ids[0], 'x', { state })), 'motivo curto demais');
  assert.equal(code(() => w.correct('ap_inexistente', 'Motivo válido', { state })), 'NOT_FOUND');
  assert.equal(code(() => w.preview('ap_inexistente')), 'NOT_FOUND');
  assert.equal(w.events('reversal').length, 0);
  const fs = require('node:fs'), path = require('node:path');
  const exposed = (fs.readFileSync(path.join(__dirname, '..', 'Code.gs'), 'utf8').match(/^function (api\w*Loyalty\w*)\(/gm) || []).map(line => line.slice(9, -1)).sort();
  assert.deepEqual(exposed, ['apiAdminLoyaltyCorrect', 'apiAdminLoyaltyDetail', 'apiAdminLoyaltyPreview', 'apiGetLoyaltyClients', 'apiGetLoyaltyProgram', 'apiGetLoyaltyRewardsForAppointment', 'apiGetMyLoyalty', 'apiRedeemLoyaltyReward', 'apiSaveLoyaltyProgram'].sort(),
    'a API não tem caminho para conceder ou editar créditos: só estorno (com prévia), resgate e configuração do programa');
  w.correct(ids[0], 'Motivo válido', { state });
  const audit = w.DB.readAll('ADMIN_AUDIT').find(row => row.action === 'loyalty_correction');
  assert.equal(audit.reason, 'Motivo válido'); assert.ok(audit.operation_id, 'identificador da operação'); assert.equal(audit.actor_id, 'adm', 'responsável registrado'); assert.equal(audit.target_id, 'pro_1');
  const before = JSON.parse(audit.before_state), after = JSON.parse(audit.after_state);
  assert.equal(before.appointment_id, ids[0]); assert.equal(before.valid_credits, 3); assert.equal(after.valid_credits, 2); assert.equal(after.outcome, 'revoke');
  assert.ok(w.h.context.AdminAuth.calls.filter(call => call.sensitive).length >= 1, 'a correção exige sessão privilegiada (reautenticação recente)');
});

test('LC11 Central Individual: resumo, créditos, recompensas e ajustes com paginação no servidor; sem dados de contato', () => {
  const w = world(3);
  const ids = earn(w, 12);
  w.correct(ids[0], 'Duplicado'); w.correct(ids[5], 'Lançamento indevido');
  const client = L(w).adminDetail('adm', 'reauth', 'cli_1', {});
  assert.equal(client.role, 'client'); assert.equal(client.scopes.length, 1); assert.equal(client.selected, 'pro_1');
  const scope = client.scopes[0];
  assert.equal(scope.professional.id, 'pro_1'); assert.equal(scope.program.revision, 1); assert.equal(scope.program.target, 3);
  assert.equal(scope.valid_credits, 10); assert.equal(scope.adjustments >= 2, true);
  assert.deepEqual(Object.keys(scope.rewards).sort(), ['available', 'expired', 'redeemed', 'revoked']);
  assert.equal(client.table.items.length, 10); assert.equal(client.table.total, 12); assert.equal(client.table.pages, 2);
  assert.equal(L(w).adminDetail('adm', 'reauth', 'cli_1', { page: 2 }).table.items.length, 2);
  assert.equal(L(w).adminDetail('adm', 'reauth', 'cli_1', { page: 99 }).table.page, 2, 'página fora do intervalo é limitada');
  const reversedRows = client.table.items.concat(L(w).adminDetail('adm', 'reauth', 'cli_1', { page: 2 }).table.items).filter(row => row.status === 'reversed');
  assert.equal(reversedRows.length, 2); assert.ok(reversedRows.every(row => row.can_correct === false));
  const adjustments = L(w).adminDetail('adm', 'reauth', 'cli_1', { kind: 'adjustments' });
  assert.ok(adjustments.table.total >= 2); assert.ok(adjustments.table.items.every(row => ['reversal', 'reward_revoked', 'reward_review'].includes(row.type)));
  const rewards = L(w).adminDetail('adm', 'reauth', 'cli_1', { kind: 'rewards' });
  assert.ok(rewards.table.items.some(row => row.status === 'revoked'));
  const pro = L(w).adminDetail('adm', 'reauth', 'pro_1', {});
  assert.equal(pro.role, 'professional'); assert.equal(pro.scopes[0].participants, 1); assert.ok(pro.table.items.every(row => typeof row.client === 'string' && row.client));
  assert.doesNotMatch(JSON.stringify([client, adjustments, rewards, pro]), /@example\.test|\+55\d{9,}|password|hash/i, 'sem e-mail, telefone ou credenciais');
  assert.equal(code(() => L(w).adminDetail('adm', 'reauth', 'usuario_inexistente', {})), 'NOT_FOUND');
});

test('LC12 recuperação: a reconciliação cura recompensa sem evento de emissão e saldo que já comporta recompensa', () => {
  const w = world(3);
  earn(w, 2);
  // falha parcial na emissão: a recompensa é gravada, o evento de emissão não
  const original = w.DB.appendRows;
  w.DB.appendRows = (sheet, rows, ...rest) => { if (sheet === 'LOYALTY_EVENTS' && rows.some(row => row.type === 'reward_issued')) { w.DB.appendRows = original; throw new Error('falha simulada de gravação'); } return original(sheet, rows, ...rest); };
  earn(w, 1);
  assert.equal(w.rewards().length, 1, 'recompensa gravada'); assert.equal(w.events('reward_issued').length, 0, 'evento de emissão perdido');
  const reward = w.rewards()[0];
  const dry = L(w).reconcile(true, 0);
  assert.equal(dry.missing_issue_events, 1); assert.equal(w.events('reward_issued').length, 0, 'a simulação não grava');
  const done = L(w).reconcile(false, 0);
  assert.equal(done.missing_issue_events, 1); assert.equal(w.events('reward_issued').length, 1); assert.equal(w.rewards().length, 1); assert.equal(w.rewards()[0].id, reward.id, 'nenhuma recompensa duplicada');
  assert.equal(L(w).reconcile(true, 0).missing_issue_events, 0);
  assertInvariants(w, 'LC12');
});

test('LC13 manifesto do Worker: prévia e detalhe do Superadmin são leituras (repetíveis); a correção é escrita não repetível e exige reautenticação', () => {
  const fs = require('node:fs'), path = require('node:path');
  const text = fs.readFileSync(path.join(__dirname, '..', 'worker', 'operations.generated.mjs'), 'utf8');
  const op = name => JSON.parse(text.match(new RegExp('"' + name + '": (\\{[^}]*\\})'))[1].replace(/"(\w+)":/g, '"$1":'));
  for (const name of ['apiAdminLoyaltyPreview', 'apiAdminLoyaltyDetail']) { const o = op(name); assert.equal(o.read, true, name); assert.equal(o.bucket, 'read', name); assert.equal(o.a, 1, name + ' exige sessão administrativa'); assert.equal(o.retry, true, name); }
  const correct = op('apiAdminLoyaltyCorrect');
  assert.equal(correct.read, false); assert.equal(correct.retry, false, 'escrita nunca é repetida automaticamente'); assert.equal(correct.a, 1); assert.equal(correct.bucket, 'write');
});
