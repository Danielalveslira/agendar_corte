const test = require('node:test');
const assert = require('node:assert/strict');
const {createWorld} = require('./ai-chat-world.js');

const propose = w => {
  const r = w.say('quero agendar amanhã às 14h');
  assert.ok(r.proposal_id, 'a proposal was created: ' + r.reply);
  return r;
};

test('a proposal is stored durably, bound to client, conversation, professional, service, date, time and expiry', () => {
  const w = createWorld({ai: false});
  const r = propose(w);
  const {record} = w.checkpoint();
  const p = record.state.pending;
  assert.equal(p.id, r.proposal_id);
  assert.equal(p.conversationId, w.conversationId);
  assert.equal(p.owner, 'cli_1');
  assert.equal(p.professionalId, 'pro_1');
  assert.equal(p.slug, 'ana');
  assert.equal(p.serviceId, 'svc_1');
  assert.equal(p.date, '2026-12-12');
  assert.equal(p.time, '14:00');
  assert.equal(p.duration, 30);
  assert.equal(p.price, 45);
  assert.ok(p.expires > Date.now() && p.expires <= Date.now() + 300000);
  // The transcript is not persisted in properties.
  assert.equal(JSON.stringify(record).includes('quero agendar'), false);
  assert.equal(record.state.history, undefined);
});

test('"sim" books exactly what was proposed, also after the cache is lost (durable checkpoint)', () => {
  const w = createWorld({ai: false});
  propose(w);
  w.clearCache();
  const r = w.say('sim');
  assert.equal(r.changed, true);
  assert.equal(w.calls.create.length, 1);
  assert.deepEqual([w.calls.create[0].date, w.calls.create[0].start_time, w.calls.create[0].service_id, w.calls.create[0].slug], ['2026-12-12', '14:00', 'svc_1', 'ana']);
  assert.equal(w.calls.create[0].expected_price, 45);
});

test('a "sim" without a valid proposal never books: lost, expired, foreign or invalidated by a topic change', () => {
  // 1. Everything lost: the conversation itself is gone.
  let w = createWorld({ai: false});
  propose(w);
  w.clearCache();
  Object.keys(w.props).filter(k => k.startsWith('chat_v4_checkpoint_')).forEach(k => delete w.props[k]);
  assert.throws(() => w.say('sim'), e => e.code === 'CONVERSATION_EXPIRED');
  assert.equal(w.calls.create.length, 0);

  // 2. Expired in the checkpoint: the proposal is dropped on recovery.
  w = createWorld({ai: false});
  propose(w);
  const cp = w.checkpoint();
  cp.record.state.pending.expires = Date.now() - 1000;
  w.props[cp.key] = JSON.stringify(cp.record);
  w.clearCache();
  let r = w.say('sim');
  assert.match(r.reply, /expirou/);
  assert.equal(r.changed, undefined);
  assert.equal(w.calls.create.length, 0);

  // 3. Expired while the cache still holds the old state: same explicit answer, still no booking.
  w = createWorld({ai: false});
  propose(w);
  const key = [...w.cache.keys()].find(k => k.startsWith('conv_v4_'));
  const cached = JSON.parse(JSON.stringify(w.cache.get(key)));
  cached.pending.expires = Date.now() - 1;
  w.cache.set(key, cached);
  const cp3 = w.checkpoint();
  cp3.record.state.pending.expires = Date.now() - 1;
  w.props[cp3.key] = JSON.stringify(cp3.record);
  r = w.say('sim');
  assert.match(r.reply, /expirou/);
  assert.equal(w.calls.create.length, 0);

  // 4. A checkpoint copied into another conversation / another client is not honoured.
  w = createWorld({ai: false});
  propose(w);
  const forged = w.checkpoint();
  forged.record.state.pending.conversationId = 'ffffffffffffffffffffffffffffffff';
  w.props[forged.key] = JSON.stringify(forged.record);
  w.clearCache();
  r = w.say('sim');
  assert.equal(w.calls.create.length, 0);
  w = createWorld({ai: false});
  propose(w);
  const other = w.checkpoint();
  other.record.state.pending.owner = 'cli_other';
  w.props[other.key] = JSON.stringify(other.record);
  w.clearCache();
  w.say('sim');
  assert.equal(w.calls.create.length, 0);

  // 5. Changing topic invalidates the proposal: a later "sim" cannot book it.
  w = createWorld({ai: false});
  propose(w);
  w.say('quais profissionais vocês têm?');
  r = w.say('sim');
  assert.equal(w.calls.create.length, 0);
  assert.equal(r.changed, undefined);
});

test('price, duration, service and professional are revalidated before the write', () => {
  const cases = [
    ['price', w => {w.data.services[0].price = 60;}, /valor/i],
    ['duration', w => {w.data.services[0].duration = 60;}, /dura/i],
    ['service', w => {w.data.services = [{id: 'svc_9', name: 'Barba', duration: 20, price: 30}];}, /servi/i],
    ['professional', w => {w.data.members = [{...w.pro, user_id: 'pro_replaced'}, w.pro2];}, /profissional/i]
  ];
  for (const [name, mutate, message] of cases) {
    const w = createWorld({ai: false});
    propose(w);
    mutate(w);
    const r = w.say('sim');
    assert.equal(w.calls.create.length, 0, name);
    assert.match(r.reply, message, name);
    assert.equal(r.proposal_id, null, name);
  }
});

test('a proposal confirmed by the wrong session or after "não" is not executed; cancel proposals are bound too', () => {
  const w = createWorld({ai: false});
  propose(w);
  w.say('não');
  w.say('sim');
  assert.equal(w.calls.create.length, 0);
  const c = createWorld({ai: false});
  c.data.active = {appointment_id: 'apt_9', appointment_date: '2026-12-13', start_time: '10:00', service_id: 'svc_1', service_name: 'Corte', service_price: 45, revision: 2, professional: {slug: 'ana', name: 'Ana Souza'}};
  const r = c.say('quero cancelar meu horário');
  assert.ok(r.proposal_id);
  const p = c.checkpoint().record.state.pending;
  assert.equal(p.kind, 'cancel');
  assert.equal(p.conversationId, c.conversationId);
  c.say('sim');
  assert.equal(c.calls.cancel.length, 1);
});

// ---- naturalness of the deterministic (degraded) understanding -------------------------------------------------

test('"mais tarde" is relative to the options just shown and never repeats them', () => {
  const w = createWorld({ai: false});
  const first = w.say('quais horários tem amanhã de manhã?');
  assert.match(first.reply, /9h/);
  const later = w.say('tem mais tarde?');
  assert.equal(/\b(?:9|10)h/.test(later.reply), false, later.reply);
  assert.match(later.reply, /14h/);
  assert.match(later.reply, /19h/);
});

test('"e aquele outro profissional?" is a new topic: it lists professionals and drops the old proposal', () => {
  const w = createWorld({ai: false});
  propose(w);
  const r = w.say('e aquele outro profissional?');
  assert.match(r.reply, /Profissionais compatíveis/);
  w.say('sim');
  assert.equal(w.calls.create.length, 0);
});

test('"gostei desse, mas só depois das 18h" applies the time restriction instead of confirming', () => {
  const w = createWorld({ai: false});
  w.say('quais horários tem amanhã?');
  const r = w.say('gostei desse, mas só depois das 18h');
  assert.match(r.reply, /19h/);
  assert.equal(/\b(?:9|10|14)h/.test(r.reply), false, r.reply);
  assert.equal(w.calls.create.length, 0);
});

test('common typos still reach the right intent, but names are never "corrected" into commands', () => {
  let w = createWorld({ai: false});
  let r = w.say('qero agendr amanha as 14h');
  assert.match(r.reply, /Posso confirmar corte para amanhã/);
  w = createWorld({ai: false});
  r = w.say('quais horarios tem amanha');
  assert.match(r.reply, /Encontrei estes horários/);
  w = createWorld({ai: false});
  w.data.members = [{...w.pro, name: 'Amanda Reis', slug: 'ana'}, w.pro2];
  r = w.say('quero cortar com a Amanda');
  assert.equal(/amanhã/i.test(r.reply), false, r.reply);
});
