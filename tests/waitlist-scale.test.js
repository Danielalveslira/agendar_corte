'use strict';
/**
 * Lista de espera em escala (1.000, 10.000 e 50.000 solicitações sintéticas), em simulação de planilha em memória.
 * Valida elegibilidade, prioridade por ordem de adesão, lote limitado, deduplicação, cooldown, recuperação de falhas, cancelamento e remarcação
 * simultâneos e disputa da mesma vaga; e mede registros processados, leituras de planilha, tamanho das respostas, tempo e memória.
 * Nenhum e-mail real: MailApp é simulado. Rode com MEASURE=1 para ver os números.
 * LIMITE: a simulação mede custo de CPU/dados dos algoritmos; não inclui a latência real da API do Google Sheets.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { createEngagementWorld } = require('./helpers/engagement-world');

const SIZES = [1000, 10000, 50000];
const code = fn => { try { fn(); } catch (error) { return error.code || error.message; } return null; };
const notices = w => w.queueType('waitlist_slot_available');
const pad = (n, size) => String(n).padStart(size, '0');

/** Cliente real da cabeça da fila, com o papel que ele desempenha no cenário. */
const HEAD = ['sc_01', 'sc_02', 'sc_03', 'sc_04', 'sc_05', 'sc_06', 'sc_07', 'sc_08', 'sc_09', 'sc_10', 'sc_11', 'sc_12'];

/**
 * Monta o cenário: dia cheio do profissional principal com UMA reserva (que será liberada) e `n` solicitações sintéticas:
 * 12 clientes reais na frente (cada um com um motivo para ser ou não elegível), 20 fantasmas compatíveis ainda mais à frente (sem conta: pulados),
 * e o resto de ruído (outros profissionais, outras datas e períodos, canceladas, expiradas, atendidas e compatíveis que chegaram depois).
 */
function scenario(n) {
  const w = createEngagementWorld(); w.engage({ waitlist: true }); w.notifyAll();
  const date = w.day(2), yesterday = w.day(-1), now = w.Utils.nowIso();
  const booking = w.book('cli_2', date, '09:00');
  w.fillDay(date);
  HEAD.forEach(id => w.client(id));
  w.appointment('busy_sc02', { client_user_id: 'sc_02', customer_name: 'Cliente sc_02', appointment_date: w.day(5), start_time: '10:00', end_time: '10:40', status: 'scheduled' });
  const rows = [];
  const add = (id, client, extra) => rows.push(Object.assign({ id: 'wl_' + id, client_user_id: client, user_id: 'pro_1', service_id: 'svc_pro_1', service_name: 'Corte masculino', date_start: date, date_end: date,
    period: 'any', status: 'active', created_at: '2000-01-02T00:00:00', updated_at: '2000-01-02T00:00:00', last_notified_at: '', notify_count: '0', closed_reason: '', closed_at: '', fulfilled_appointment_id: '',
    fulfilled_after_notice: '', request_id: 'rq_' + pad(rows.length, 12) }, extra || {}));
  for (let i = 0; i < 20; i++) add('ghost_front_' + pad(i, 3), 'ghost_f' + pad(i, 3), { created_at: '1999-12-31T00:00:' + pad(i, 2) });
  HEAD.forEach((id, index) => {
    const created = { created_at: '2000-01-01T00:00:' + pad(index, 2) };
    const extra = { sc_03: { notify_count: '3' }, sc_04: { last_notified_at: now }, sc_05: { period: 'evening' }, sc_06: { status: 'cancelled', closed_reason: 'client_cancelled' },
      sc_07: { date_start: yesterday, date_end: yesterday } }[id] || {};
    add('head_' + id, id, Object.assign(created, extra));
  });
  const noise = Math.max(0, n - rows.length);
  for (let i = 0; i < noise; i++) {
    const kind = i % 20, client = 'g' + pad(i, 6);
    if (kind < 9) add('n' + i, client, { user_id: 'pro_x' + (i % 40), date_start: w.day(1 + (i % 7)), date_end: w.day(1 + (i % 7)) });          // 45%: outros profissionais
    else if (kind < 12) add('n' + i, client, { status: 'cancelled', closed_reason: 'client_cancelled' });                                         // 15%: canceladas
    else if (kind < 14) add('n' + i, client, { date_start: yesterday, date_end: yesterday });                                                       // 10%: janela já encerrada
    else if (kind < 16) add('n' + i, client, { status: 'fulfilled', closed_reason: 'booked' });                                                     // 10%: já atendidas
    else if (kind < 19) add('n' + i, client, { date_start: w.day(3 + (i % 4)), date_end: w.day(3 + (i % 4)) });                                    // 15%: mesmo profissional, outras datas
    else add('n' + i, client, { created_at: '2000-02-01T00:00:00' });                                                                              // 5%: compatíveis, mas depois da cabeça da fila
  }
  w.DB.appendRows('WAITLIST', rows);
  return { w, date, booking, size: rows.length };
}

function measure(w, label, fn) {
  const before = process.memoryUsage().heapUsed, reads = w.DB.readCount(), writes = w.DB.writeCount(), t0 = process.hrtime.bigint();
  const value = fn();
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  const stat = { label, ms: Math.round(ms), reads: w.DB.readCount() - reads, writes: w.DB.writeCount() - writes, heapMB: Math.round((process.memoryUsage().heapUsed - before) / 1048576) };
  return { value, stat };
}
const report = (n, stat, extra) => { if (process.env.MEASURE) console.log('MEASURE lista de espera ' + n + ' solicitações; ' + stat.label + ': ' + stat.ms + ' ms, ' + stat.reads + ' leituras, ' + stat.writes + ' gravações, heap ' + stat.heapMB + ' MB' + (extra ? '; ' + extra : '')); };

for (const size of SIZES) {
  test('WS' + size + ' ' + size + ' solicitações: vaga liberada avisa só os elegíveis, na ordem de adesão, em lote limitado, sem duplicar', () => {
    const { w, date, booking } = scenario(size);
    assert.equal(w.waits().length, size);
    w.cancel('cli_2', booking.appointment_id);
    assert.ok(w.apt(booking.appointment_id).waitlist_journal, 'o diário nasce na mesma gravação do cancelamento');
    const drain = measure(w, 'drenagem de 1 vaga liberada', () => w.api.Waitlist.drain());
    const recipients = notices(w).map(row => row.recipient_user_id).sort();
    assert.deepEqual(recipients, ['sc_01', 'sc_08', 'sc_09'], 'os 3 primeiros ELEGÍVEIS por ordem de adesão (lote de 3)');
    assert.equal(drain.value.queued, 3); assert.equal(drain.value.entries, 1);
    const touched = w.waits().filter(row => row.last_notified_at && row.id !== 'wl_head_sc_04').map(row => row.client_user_id).sort();
    assert.deepEqual(touched, ['sc_01', 'sc_08', 'sc_09'], 'só quem foi avisado tem o contador atualizado');
    for (const blocked of ['sc_02', 'sc_03', 'sc_04', 'sc_05', 'sc_06', 'sc_07']) assert.ok(!recipients.includes(blocked), blocked + ' não é elegível');
    assert.equal(w.apt(booking.appointment_id).waitlist_journal, '', 'diário esvaziado só depois de a fila estar gravada');
    // reexecutar (retry/dois ciclos do worker) não duplica
    const again = measure(w, 'drenagem sem trabalho', () => w.api.Waitlist.drain());
    assert.equal(again.value.queued, 0); assert.equal(notices(w).length, 3);
    const sample = w.mail.sent.length;
    w.run();
    assert.equal(notices(w).length, 3); assert.ok(w.mail.sent.length >= sample);
    report(size, drain.stat, 'registros processados=' + size + ', avisos=3');
    report(size, again.stat);
  });

  test('WS' + size + 'b ' + size + ' solicitações: segunda vaga no mesmo dia respeita cooldown (quem foi avisado não é avisado de novo) e segue a ordem de adesão', () => {
    const { w, date, booking } = scenario(size);
    w.cancel('cli_2', booking.appointment_id); w.api.Waitlist.drain();
    assert.equal(notices(w).length, 3);
    const second = w.book('cli_2', date, '09:00'); w.cancel('cli_2', second.appointment_id);
    const drain = measure(w, 'segunda vaga (cooldown ativo)', () => w.api.Waitlist.drain());
    const recipients = notices(w).map(row => row.recipient_user_id).sort();
    assert.equal(recipients.length, 6, 'três novos avisos');
    assert.deepEqual(recipients, ['sc_01', 'sc_08', 'sc_09', 'sc_10', 'sc_11', 'sc_12'], 'quem recebeu continua em cooldown; seguem os próximos da fila');
    assert.equal(new Set(recipients).size, 6, 'ninguém recebeu duas vezes dentro do cooldown');
    report(size, drain.stat);
  });

  test('WS' + size + 'c ' + size + ' solicitações: cancelamento e remarcação simultâneos (duas vagas no mesmo ciclo) não avisam a mesma pessoa duas vezes', () => {
    const { w, date } = scenario(size);
    const holder = index => 'holder_' + date.replace(/-/g, '') + '_' + index;       // titulares das reservas que preenchem o dia
    w.api.Appointments.cancelMyAppointment(holder(0), 'fill_' + date + '_0', { request_id: w.req() });
    w.reschedule(holder(1), 'fill_' + date + '_1', w.day(6), '11:00');
    const drain = measure(w, 'duas vagas no mesmo ciclo', () => w.api.Waitlist.drain());
    assert.equal(drain.value.entries, 2, 'duas liberações processadas');
    const recipients = notices(w).map(row => row.recipient_user_id);
    assert.equal(new Set(recipients).size, recipients.length, 'cooldown vale também dentro do mesmo ciclo: nenhum cliente com dois avisos');
    assert.ok(recipients.length <= 6);
    const perWait = new Map(); w.waits().forEach(row => perWait.set(row.id, Number(row.notify_count)));
    assert.ok(['wl_head_sc_01', 'wl_head_sc_08', 'wl_head_sc_09'].every(id => perWait.get(id) === 1), 'contador de avisos consistente com a fila');
    report(size, drain.stat, 'avisos=' + recipients.length);
  });

  test('WS' + size + 'd ' + size + ' solicitações: falha no meio da drenagem é recuperada sem duplicar avisos', () => {
    const { w, booking } = scenario(size);
    w.cancel('cli_2', booking.appointment_id);
    const original = w.DB.updateRowByKey;
    w.DB.updateRowByKey = (sheet, ...rest) => { if (sheet === 'APPOINTMENTS') { w.DB.updateRowByKey = original; throw new Error('falha simulada de gravação'); } return original(sheet, ...rest); };
    assert.ok(code(() => w.api.Waitlist.drain()), 'a falha interrompe a limpeza do diário');
    assert.equal(notices(w).length, 3, 'a fila já estava gravada'); assert.ok(w.apt(booking.appointment_id).waitlist_journal, 'diário preservado para nova tentativa');
    const retry = measure(w, 'nova tentativa após falha', () => w.api.Waitlist.drain());
    assert.equal(notices(w).length, 3, 'nada foi duplicado'); assert.equal(retry.value.queued, 0); assert.equal(w.apt(booking.appointment_id).waitlist_journal, '');
    assert.equal(w.waits().filter(row => row.notify_count === '1').length, 3, 'um único aviso contabilizado por solicitação');
    report(size, retry.stat);
  });

  test('WS' + size + 'e ' + size + ' solicitações: dois avisados disputam a mesma vaga — um reserva, o outro é recusado e continua na lista', () => {
    const { w, date, booking } = scenario(size);
    w.cancel('cli_2', booking.appointment_id); w.api.Waitlist.drain();
    const first = measure(w, 'reserva do vencedor (fecha a solicitação)', () => w.book('sc_01', date, '09:00'));
    assert.ok(first.value.appointment_id);
    assert.equal(code(() => w.book('sc_08', date, '09:00')), 'SLOT_TAKEN');
    const rows = new Map(w.waits().map(row => [row.id, row]));
    assert.equal(rows.get('wl_head_sc_01').status, 'fulfilled'); assert.equal(rows.get('wl_head_sc_01').fulfilled_after_notice, 'true');
    assert.equal(rows.get('wl_head_sc_08').status, 'active', 'quem não conseguiu continua aguardando');
    assert.equal(w.DB.readAll('APPOINTMENTS').filter(row => row.appointment_date === date && row.start_time === '09:00' && row.status === 'scheduled').length, 1, 'uma única reserva no horário');
    report(size, first.stat);
  });

  test('WS' + size + 'f ' + size + ' solicitações: consultas do cliente e do profissional são paginadas e o tamanho da resposta não cresce com o volume', () => {
    const { w } = scenario(size);
    const mine = measure(w, 'minhas listas (cliente com 1 solicitação)', () => w.api.Waitlist.mine('sc_01'));
    assert.equal(mine.value.active.length, 1);
    const created = measure(w, 'adesão de cliente novo', () => { w.client('novo_1'); return w.api.Waitlist.create('novo_1', { request_id: w.req(), slug: 'pedro', service_id: 'svc_pro_1', date_start: w.day(2), period: 'morning' }); });
    assert.equal(created.value.created, true);
    const pro = measure(w, 'painel do profissional (página de 20)', () => w.api.Waitlist.forProfessional('pro_1', { status: 'active', limit: 20 }));
    assert.equal(pro.value.items.length, 20); assert.ok(pro.value.total > 20);
    const proBytes = JSON.stringify(pro.value).length, mineBytes = JSON.stringify(mine.value).length;
    assert.ok(proBytes < 9000, 'resposta do profissional limitada pela página: ' + proBytes); assert.ok(mineBytes < 2500);
    assert.doesNotMatch(JSON.stringify(pro.value), /@example\.test|\+55\d{9,}|client_user_id|request_id/, 'sem e-mail, telefone ou identificadores internos');
    const cancel = measure(w, 'cancelamento da própria solicitação', () => w.api.Waitlist.cancel('novo_1', created.value.request.id));
    assert.equal(cancel.value.request.status, 'cancelled');
    report(size, mine.stat, 'resposta=' + mineBytes + ' bytes'); report(size, created.stat); report(size, pro.stat, 'resposta=' + proBytes + ' bytes'); report(size, cancel.stat);
  });
}

test('WS-S profissional ou serviço indisponível: a vaga é consumida sem aviso e sem erro', () => {
  const w = createEngagementWorld(); w.engage({ waitlist: true }); w.notifyAll();
  const date = w.day(2), booking = w.book('cli_2', date, '09:00'); w.fillDay(date);
  w.createWait('cli_1', { date_start: date });
  w.cancel('cli_2', booking.appointment_id);
  w.DB.updateRowByKey('USERS', 'user_id', 'pro_1', { booking_visible: 'false' });
  w.api.AppCache.invalidateUserSchedule('pro_1');
  const out = w.api.Waitlist.drain();
  assert.equal(out.queued, 0); assert.ok(out.dropped >= 1); assert.equal(notices(w).length, 0); assert.equal(w.apt(booking.appointment_id).waitlist_journal, '');
  assert.equal(w.waits()[0].status, 'active', 'a solicitação continua aguardando');
});

test('WS-T a confirmação do aviso continua revalidando no momento do envio (nunca o cache): vaga ocupada entre a fila e o envio suprime o e-mail', () => {
  const { w, date, booking } = scenario(1000);
  w.cancel('cli_2', booking.appointment_id); w.api.Waitlist.drain();
  w.book('sc_01', date, '09:00');                   // a vaga foi ocupada antes do envio dos demais avisos
  const before = w.mail.sent.filter(message => /Surgiu um horário/.test(message.subject)).length;
  w.run();
  assert.equal(w.mail.sent.filter(message => /Surgiu um horário/.test(message.subject)).length, before, 'nenhum aviso de vaga é enviado para um horário já ocupado');
});

test('WS-H falha ANTES de gravar os contadores (avisos já na fila): a nova tentativa não abre outro lote e recupera os contadores', () => {
  const { w, booking } = scenario(1000);
  w.cancel('cli_2', booking.appointment_id);
  const original = w.DB.updateRowByKey;
  w.DB.updateRowByKey = (sheet, ...rest) => { if (sheet === 'WAITLIST') { w.DB.updateRowByKey = original; throw new Error('falha simulada de gravação'); } return original(sheet, ...rest); };
  assert.ok(code(() => w.api.Waitlist.drain()));
  assert.equal(notices(w).length, 3); assert.equal(w.waits().filter(row => row.notify_count === '1').length, 0, 'contadores perdidos');
  const retry = w.api.Waitlist.drain();
  assert.equal(notices(w).length, 3, 'o mesmo lote; nenhum cliente a mais é avisado pela mesma vaga'); assert.equal(retry.queued, 0);
  assert.deepEqual(w.waits().filter(row => row.notify_count === '1').map(row => row.client_user_id).sort(), ['sc_01', 'sc_08', 'sc_09'], 'contadores recuperados');
  assert.equal(w.apt(booking.appointment_id).waitlist_journal, '');
});

test('WS-R leitura seletiva (DB.readWhere) devolve exatamente o mesmo que a leitura completa e lê só o necessário', () => {
  const { w } = scenario(1000);
  const all = w.DB.readAll('WAITLIST'), expected = all.filter(row => row.client_user_id === 'sc_01');
  const reads = w.DB.readCount();
  const got = w.DB.readWhere('WAITLIST', ['client_user_id'], row => row.client_user_id === 'sc_01');
  assert.deepEqual(JSON.parse(JSON.stringify(got)), JSON.parse(JSON.stringify(expected)));
  assert.ok(w.DB.readCount() - reads <= 3, 'coluna de filtro + linhas dos acertos');
  assert.deepEqual(Array.from(w.DB.readWhere('WAITLIST', ['client_user_id'], row => row.client_user_id === 'ninguem')), []);
  // muitos acertos (mais que o limite) caem para a leitura completa, com o mesmo resultado
  const many = w.DB.readWhere('WAITLIST', ['client_user_id', 'status'], row => row.status === 'cancelled');
  assert.equal(many.length, all.filter(row => row.status === 'cancelled').length);
});
