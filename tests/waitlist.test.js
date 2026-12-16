'use strict';
/** Lista de espera inteligente — adesão, regras, detecção de vagas, avisos, concorrência e privacidade. Nenhum e-mail real: MailApp é simulado. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { createEngagementWorld } = require('./helpers/engagement-world');

function world(options, limits) { const w = createEngagementWorld(options); w.engage({ waitlist: true }, limits); w.notifyAll(); return w; }
const code = fn => { try { fn(); } catch (error) { return error.code || error.message; } return null; };
const notices = w => w.queueType('waitlist_slot_available');
/** E-mails de aviso de vaga (o cancelamento em si também gera o seu próprio e-mail, que não é objeto destes testes). */
const slotMail = w => w.mail.sent.filter(message => /Surgiu um horário/.test(message.subject));

/** Dia cheio com UMA reserva do cliente `holder` às 09:00 (a que será cancelada/remarcada). */
function fullDay(w, offset, holder) {
  const date = w.day(offset ?? 2);
  const booking = w.book(holder || 'cli_2', date, '09:00');
  w.fillDay(date);
  return { date, booking };
}

test('W01 os módulos nascem desligados: nada é criado e os recursos ficam ocultos', () => {
  const w = createEngagementWorld(); w.notifyAll();
  assert.deepEqual(w.actual(w.api.Engagement.features()), { waitlist: false, loyalty: false });
  assert.equal(code(() => w.createWait()), 'FEATURE_DISABLED');
  assert.equal(w.waits().length, 0);
});

test('W02 adesão válida: solicitação ativa, sem reserva, sem bloquear o horário e sem expor ids internos', () => {
  const w = world(); const { date } = fullDay(w);
  const out = w.createWait('cli_1', { date_start: date, period: 'morning' });
  assert.equal(out.created, true);
  assert.equal(out.request.status, 'active'); assert.equal(out.request.period_label, 'Manhã');
  assert.equal(out.request.professional.slug, 'pedro');
  assert.equal(out.request.client_user_id, undefined); assert.equal(out.request.request_id, undefined);
  assert.equal(w.waits().length, 1);
  assert.equal(w.DB.readAll('APPOINTMENTS').filter(a => a.client_user_id === 'cli_1').length, 0, 'lista de espera não cria agendamento');
});

test('W03 já existe vaga compatível: mostra a vaga e não cria espera desnecessária', () => {
  const w = world();
  const out = w.createWait('cli_1', { date_start: w.day(2), period: 'any' });
  assert.equal(out.created, false); assert.match(out.available.time, /^\d\d:\d\d$/); assert.equal(w.waits().length, 0);
});

test('W04 duplicadas e sobreposição relevante são bloqueadas; período diferente é permitido', () => {
  const w = world(); const { date } = fullDay(w);
  w.createWait('cli_1', { date_start: date, period: 'any' });
  assert.equal(code(() => w.createWait('cli_1', { date_start: date, period: 'any' })), 'WAITLIST_EXISTS');
  assert.equal(code(() => w.createWait('cli_1', { date_start: w.day(1), date_end: date, period: 'any' })), 'WAITLIST_EXISTS', 'intervalo sobreposto, mesma combinação');
  // período diferente não é "mesma combinação" (o dia cheio não tem vaga em nenhum período)
  assert.equal(w.createWait('cli_1', { date_start: date, period: 'morning' }).created, true);
  assert.equal(w.waits().length, 2);
});

test('W05 limite de solicitações ativas por cliente (configurável)', () => {
  const w = world(null, { max_active_per_client: 2 });
  for (const n of [2, 3, 4]) w.fillDay(w.day(n));
  w.createWait('cli_1', { date_start: w.day(2) }); w.createWait('cli_1', { date_start: w.day(3) });
  assert.equal(code(() => w.createWait('cli_1', { date_start: w.day(4) })), 'WAITLIST_LIMIT');
});

test('W06 validações: serviço, profissional, datas, período, papel e autenticação', () => {
  const w = world(); const { date } = fullDay(w);
  assert.equal(code(() => w.createWait('cli_1', { service_id: 'svc_inexistente', date_start: date })), 'INVALID_SERVICE');
  assert.equal(code(() => w.createWait('cli_1', { slug: 'nao-existe', date_start: date })), 'NOT_FOUND');
  assert.equal(code(() => w.createWait('cli_1', { date_start: w.day(-1) })), 'INVALID_DATE', 'data passada');
  assert.equal(code(() => w.createWait('cli_1', { date_start: date, date_end: w.day(40) })), 'INVALID_DATE', 'acima do horizonte');
  assert.equal(code(() => w.createWait('cli_1', { date_start: date, date_end: w.day(1) })), 'INVALID_DATE', 'fim antes do início');
  assert.equal(code(() => w.createWait('cli_1', { date_start: date, period: 'madrugada' })), 'INVALID_INPUT');
  assert.equal(code(() => w.createWait('cli_1', { request_id: 'curto' })), 'INVALID_INPUT');
  assert.equal(code(() => w.createWait('pro_1', { date_start: date })), 'FORBIDDEN', 'profissional não entra em lista de espera');
  assert.equal(code(() => w.createWait('ninguem', { date_start: date })), 'UNAUTHORIZED');
  assert.equal(w.waits().length, 0);
});

test('W07 repetir o mesmo request_id devolve a mesma solicitação (sem duplicar)', () => {
  const w = world(); const { date } = fullDay(w); const request_id = w.req();
  const a = w.createWait('cli_1', { date_start: date, request_id }); const b = w.createWait('cli_1', { date_start: date, request_id });
  assert.equal(b.replayed, true); assert.equal(b.request.id, a.request.id); assert.equal(w.waits().length, 1);
});

test('W08 atualizar e sair da lista: só do próprio dono; cancelar de novo é idempotente', () => {
  const w = world(); const { date } = fullDay(w); const id = w.createWait('cli_1', { date_start: date, period: 'any' }).request.id;
  const up = w.api.Waitlist.update('cli_1', id, { period: 'afternoon' });
  assert.equal(up.request.period, 'afternoon');
  assert.equal(code(() => w.api.Waitlist.update('cli_2', id, { period: 'morning' })), 'NOT_FOUND', 'outro cliente não vê nem altera');
  assert.equal(code(() => w.api.Waitlist.cancel('cli_2', id)), 'NOT_FOUND');
  assert.equal(w.api.Waitlist.cancel('cli_1', id).request.status, 'cancelled');
  assert.equal(w.api.Waitlist.cancel('cli_1', id).request.status, 'cancelled');
  assert.equal(code(() => w.api.Waitlist.update('cli_1', id, { period: 'any' })), 'INVALID_STATUS');
});

test('W09 cancelamento persistido gera diário na MESMA escrita, aviso na fila e e-mail; nenhuma reserva automática', () => {
  const w = world(); const { date, booking } = fullDay(w);
  w.createWait('cli_1', { date_start: date, period: 'any' });
  w.cancel('cli_2', booking.appointment_id);
  const journal = JSON.parse(w.apt(booking.appointment_id).waitlist_journal);
  assert.equal(journal.length, 1); assert.equal(journal[0].s, '09:00');
  assert.equal(notices(w).length, 0, 'nada é enfileirado dentro da operação de cancelamento');
  const report = w.run();
  assert.equal(notices(w).length, 1); assert.equal(report.waitlist_queued, 1);
  assert.equal(w.apt(booking.appointment_id).waitlist_journal, '', 'diário esvaziado depois da fila gravada');
  assert.equal(slotMail(w).length, 1);
  assert.equal(slotMail(w)[0].to, 'cliente.um@example.test');
  assert.match(slotMail(w)[0].body, /NÃO está reservado/);
  assert.equal(w.DB.readAll('APPOINTMENTS').filter(a => a.client_user_id === 'cli_1').length, 0, 'nunca reserva sozinho');
  assert.equal(w.waits()[0].notify_count, '1'); assert.equal(w.waits()[0].status, 'active', 'aviso enviado não significa atendida');
});

test('W10 cancelamento pelo profissional também libera a vaga', () => {
  const w = world(); const { date, booking } = fullDay(w);
  w.createWait('cli_1', { date_start: date });
  w.confirm(booking.appointment_id); w.setStatus(booking.appointment_id, 'cancelled');
  w.run();
  assert.equal(notices(w).length, 1);
});

test('W11 remarcação libera apenas o intervalo antigo', () => {
  const w = world(); const { date, booking } = fullDay(w);
  w.createWait('cli_1', { date_start: date });
  w.reschedule('cli_2', booking.appointment_id, w.day(5), '09:00');
  const journal = JSON.parse(w.apt(booking.appointment_id).waitlist_journal);
  assert.equal(journal[0].d, date); assert.equal(journal[0].s, '09:00');
  w.run();
  const payload = JSON.parse(notices(w)[0].event_payload_json);
  assert.equal(payload.d, date); assert.equal(payload.s, '09:00');
});

test('W12 operação que falha antes do commit não gera diário nem aviso', () => {
  const w = world(); const { date, booking } = fullDay(w);
  w.createWait('cli_1', { date_start: date });
  assert.equal(code(() => w.cancel('cli_1', booking.appointment_id)), 'NOT_FOUND', 'cliente errado não cancela');
  assert.equal(code(() => w.api.Appointments.cancelMyAppointment('cli_2', booking.appointment_id, { request_id: 'x' })), 'INVALID_INPUT');
  assert.equal(w.apt(booking.appointment_id).waitlist_journal, '');
  w.run(); assert.equal(notices(w).length, 0);
});

test('W13 evento repetido (retry/diário restaurado/dois ciclos do worker) não duplica aviso nem e-mail', () => {
  const w = world(); const { date, booking } = fullDay(w);
  w.createWait('cli_1', { date_start: date });
  w.cancel('cli_2', booking.appointment_id);
  const saved = w.apt(booking.appointment_id).waitlist_journal;
  w.run();
  w.DB.updateRowByKey('APPOINTMENTS', 'appointment_id', booking.appointment_id, { waitlist_journal: saved });   // falha após a fila, antes de limpar
  w.run(); w.run();
  assert.equal(notices(w).length, 1); assert.equal(slotMail(w).length, 1);
  assert.equal(w.waits()[0].notify_count, '1');
});

test('W14 cooldown e limite de avisos por solicitação', () => {
  const w = world(null, { cooldown_minutes: 60, max_notices_per_request: 2 }); const { date, booking } = fullDay(w);
  w.createWait('cli_1', { date_start: date });
  w.cancel('cli_2', booking.appointment_id); w.run();
  // outro cliente pega e cancela o mesmo horário logo em seguida
  const again = w.book('cli_2', date, '09:00'); w.cancel('cli_2', again.appointment_id); w.run();
  assert.equal(notices(w).length, 1, 'dentro do cooldown não repete');
  w.advance(61);
  const third = w.book('cli_2', date, '09:00'); w.cancel('cli_2', third.appointment_id); w.run();
  assert.equal(notices(w).length, 2, 'passado o cooldown, avisa de novo');
  w.advance(61);
  const fourth = w.book('cli_2', date, '09:00'); w.cancel('cli_2', fourth.appointment_id); w.run();
  assert.equal(notices(w).length, 2, 'limite de avisos por solicitação atingido');
});

test('W15 lote limitado, em ordem de adesão com desempate estável', () => {
  const w = world(null, { batch_per_release: 2 }); const { date, booking } = fullDay(w);
  const ids = w.clients(5, 'wq');
  ids.forEach(id => { w.createWait(id, { date_start: date }); w.advance(1); });   // ordem de adesão explícita (mesmo segundo teria desempate por id)
  w.cancel('cli_2', booking.appointment_id); w.run();
  const recipients = notices(w).map(row => row.recipient_user_id).sort();
  assert.equal(recipients.length, 2); assert.deepEqual(recipients, ids.slice().sort().slice(0, 2).sort(), 'os dois primeiros a aderir');
});

test('W16 solicitação cancelada, atendida ou expirada não recebe aviso', () => {
  const w = world(); const { date, booking } = fullDay(w);
  const cancelled = w.createWait('cli_1', { date_start: date }); w.api.Waitlist.cancel('cli_1', cancelled.request.id);
  w.client('cli_x'); const closed = w.createWait('cli_x', { date_start: date }); w.DB.updateRowByKey('WAITLIST', 'id', closed.request.id, { status: 'fulfilled' });
  w.client('cli_y'); const old = w.createWait('cli_y', { date_start: date }); w.DB.updateRowByKey('WAITLIST', 'id', old.request.id, { date_end: w.day(-1), date_start: w.day(-1) });
  w.cancel('cli_2', booking.appointment_id); w.run();
  assert.equal(notices(w).length, 0);
});

test('W17 cliente com agendamento ativo não recebe oferta enganosa', () => {
  const w = world(); const { date, booking } = fullDay(w);
  w.book('cli_1', w.day(6), '09:00');
  w.createWait('cli_1', { date_start: date });
  w.cancel('cli_2', booking.appointment_id); w.run();
  assert.equal(notices(w).length, 0); assert.equal(w.waits()[0].status, 'active', 'continua na espera: reavaliada depois');
});

test('W18 revalidação antes do envio: vaga ocupada nesse meio tempo suprime o e-mail', () => {
  const w = world(); const { date, booking } = fullDay(w);
  w.createWait('cli_1', { date_start: date });
  w.cancel('cli_2', booking.appointment_id);
  w.api.Waitlist.drain();                       // enfileira, sem enviar
  assert.equal(notices(w).length, 1);
  w.book(w.client('cli_3'), date, '09:00');   // outro cliente confirma antes
  w.run();
  assert.equal(slotMail(w).length, 0); assert.match(notices(w)[0].last_error, /SLOT_TAKEN/); assert.equal(notices(w)[0].status, 'suppressed');
});

test('W19 período: só avisa quando a vaga é compatível com o período pedido', () => {
  const w = world(); const { date, booking } = fullDay(w);
  w.createWait('cli_1', { date_start: date, period: 'evening' });          // 09:00 é manhã
  w.client('cli_m'); w.createWait('cli_m', { date_start: date, period: 'morning' });
  w.client('cli_t'); w.createWait('cli_t', { date_start: date, period: 'afternoon' });
  w.cancel('cli_2', booking.appointment_id); w.run();
  assert.deepEqual(notices(w).map(row => row.recipient_user_id), ['cli_m'], 'noite e tarde não casam com a vaga da manhã');
});

test('W19b serviço: a duração do serviço do solicitante precisa caber na vaga liberada', () => {
  const w = world(); const barba = w.service2(); const date = w.day(2);
  const booking = w.book('cli_2', date, '09:00'); w.fillDay(date);
  // Quem espera por "Barba" (30 min) compete pela mesma vaga de 09:00; quem espera por outro serviço inexistente nunca recebe aviso.
  w.client('cli_b'); w.createWait('cli_b', { date_start: date, service_id: barba });
  w.cancel('cli_2', booking.appointment_id); w.run();
  assert.equal(notices(w).length, 1); assert.equal(JSON.parse(notices(w)[0].event_payload_json).sv, barba);
});

test('W20 tipo de notificação desligado: o evento é consumido sem fila e sem e-mail (nunca retroativo)', () => {
  const w = createEngagementWorld(); w.engage({ waitlist: true }); w.enable();    // waitlist_slot desligado por padrão
  const { date, booking } = fullDay(w);
  w.createWait('cli_1', { date_start: date });
  w.cancel('cli_2', booking.appointment_id); w.run();
  assert.equal(notices(w).length, 0); assert.equal(slotMail(w).length, 0); assert.equal(w.apt(booking.appointment_id).waitlist_journal, '');
});

test('W21 cliente reserva um horário compatível: a solicitação é atendida, com correlação de aviso', () => {
  const w = world(); const { date, booking } = fullDay(w);
  w.createWait('cli_1', { date_start: date });
  w.cancel('cli_2', booking.appointment_id); w.run();
  w.book('cli_1', date, '09:00');
  const row = w.waits()[0];
  assert.equal(row.status, 'fulfilled'); assert.equal(row.fulfilled_after_notice, 'true'); assert.ok(row.fulfilled_appointment_id);
});

test('W22 dois avisados disputando a vaga: só uma reserva é aceita pelo backend', () => {
  const w = world(); const { date, booking } = fullDay(w);
  w.createWait('cli_1', { date_start: date }); w.client('cli_z'); w.createWait('cli_z', { date_start: date });
  w.cancel('cli_2', booking.appointment_id); w.run();
  assert.equal(notices(w).length, 2);
  w.book('cli_z', date, '09:00');
  assert.equal(code(() => w.book('cli_1', date, '09:00')), 'SLOT_TAKEN');
  assert.equal(w.DB.readAll('APPOINTMENTS').filter(a => a.appointment_date === date && a.start_time === '09:00' && a.status === 'scheduled').length, 1);
});

test('W23 e-mail sem verificação ou conta inativa: aviso suprimido e solicitação preservada', () => {
  const w = world(); const { date, booking } = fullDay(w);
  w.client('cli_nv', { email_verified: '' }); w.createWait('cli_nv', { date_start: date });
  w.cancel('cli_2', booking.appointment_id); w.run();
  assert.equal(slotMail(w).length, 0); assert.match(notices(w)[0].last_error, /EMAIL_NOT_VERIFIED/); assert.equal(w.waits()[0].status, 'active');
});

test('W24 visão do profissional: só o próprio escopo, sem e-mail/telefone, paginada, com oportunidades', () => {
  const w = world(); const { date } = fullDay(w); w.pro2();
  w.createWait('cli_1', { date_start: date });
  const mine = w.api.Waitlist.forProfessional('pro_1', {});
  assert.equal(mine.summary.active, 1); assert.equal(mine.items.length, 1); assert.equal(mine.items[0].client_name, 'Wellington Lira');
  assert.equal(JSON.stringify(mine).includes('@'), false, 'nenhum e-mail'); assert.equal(JSON.stringify(mine).includes('+55'), false, 'nenhum telefone');
  assert.equal(w.api.Waitlist.forProfessional('pro_2', {}).summary.active, 0, 'outro profissional não vê');
  assert.equal(code(() => w.api.Waitlist.forProfessional('cli_1', {})), 'FORBIDDEN');
  // oportunidade real: abrir uma vaga sem passar pelo worker
  w.DB.updateRowByKey('APPOINTMENTS', 'appointment_id', 'fill_' + date + '_0', { status: 'cancelled' }); w.api.AppCache.invalidateUserSchedule('pro_1');
  assert.equal(w.api.Waitlist.forProfessional('pro_1', {}).summary.opportunities, 1);
});

test('W25 minhas listas: só as do próprio cliente; módulo desligado ainda permite consultar e sair', () => {
  const w = world(); const { date } = fullDay(w);
  const id = w.createWait('cli_1', { date_start: date }).request.id; w.client('cli_o'); w.createWait('cli_o', { date_start: date });
  w.engage({ waitlist: false });
  const mine = w.api.Waitlist.mine('cli_1');
  assert.equal(mine.active.length, 1); assert.equal(mine.active[0].id, id); assert.equal(mine.features.waitlist, false);
  assert.equal(w.api.Waitlist.cancel('cli_1', id).request.status, 'cancelled');
});

test('W26 a manutenção diária persiste a expiração por janela encerrada', () => {
  const w = world(); const { date } = fullDay(w, 1);
  w.createWait('cli_1', { date_start: date });
  w.advance(3 * 1440);
  assert.equal(w.api.Waitlist.mine('cli_1').active.length, 0, 'a leitura já trata como expirada');
  assert.equal(w.api.Waitlist.expireDue(), 1); assert.equal(w.waits()[0].status, 'expired'); assert.equal(w.api.Waitlist.expireDue(), 0);
});

test('W27 módulo desligado depois: diários pendentes são descartados e nada é enviado', () => {
  const w = world(); const { date, booking } = fullDay(w);
  w.createWait('cli_1', { date_start: date });
  w.cancel('cli_2', booking.appointment_id);
  w.engage({ waitlist: false }); w.run();
  assert.equal(notices(w).length, 0); assert.equal(w.apt(booking.appointment_id).waitlist_journal, '');
});

test('W28 diário não é gravado com o módulo desligado e o cancelamento continua funcionando', () => {
  const w = createEngagementWorld(); w.notifyAll();
  const b = w.book('cli_2', w.day(2), '09:00'); w.cancel('cli_2', b.appointment_id);
  assert.equal(w.apt(b.appointment_id).status, 'cancelled'); assert.equal(w.apt(b.appointment_id).waitlist_journal, '');
});
