const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

test('ConversationState strips pending proposal on cache-only recovery and recovers valid checkpoint on cache loss', () => {
  const store = {};
  const context = {
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: k => store[k] || null,
        setProperty: (k, v) => { store[k] = String(v); },
        deleteProperty: k => { delete store[k]; },
        getProperties: () => ({ ...store })
      })
    },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
    Security: { digest: v => 'dig_' + v, ensurePropertyCapacity: () => ({ allowed: true }) },
    AppCache: { get: () => null, remove() {} },
    Auth: { requireAuth: () => ({ user_id: 'cli_1' }) },
    Utilities: { getUuid: () => '12345678123456781234567812345678' },
    Utils: { throwError(m, c) { throw Object.assign(new Error(m), { code: c }); } },
    Date, JSON, Object, encodeURIComponent
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'ConversationState.gs'), 'utf8') + '\nthis.ConversationState = ConversationState;', context);

  const proposal = { id: 'prop_1', kind: 'book', status: 'awaiting_confirmation', expires: Date.now() + 300000 };
  context.ConversationState.save('conv1', {
    revision: 3,
    lastId: 'msg_1',
    owner: 'cli_1',
    session: 'dig_tok',
    origin: '',
    slug: 'pro-1',
    intent: 'book',
    filters: {},
    pending: proposal
  }, { proposal_id: 'prop_1', reply: 'Confirma?', changed: false });

  // 1. Cache lost (cached = null), durable checkpoint exists -> recovers pending proposal safely
  const recoveredFromProps = context.ConversationState.recover(null, context.ConversationState.load('conv1'));
  assert.equal(recoveredFromProps.revision, 3);
  assert.equal(recoveredFromProps.pending.id, 'prop_1');

  // 2. Durable checkpoint missing/expired, only cache exists -> pending MUST be stripped (cache cannot authorize write!)
  const stripped = context.ConversationState.recover({ revision: 3, pending: proposal }, null);
  assert.equal(stripped.pending, null);
});

test('AiTools gates context-specific tools and AiAssistant deduplicates repeated read tool calls in one turn', () => {
  let fetchCount = 0;
  let dispatchCount = 0;
  const props = {
    PROXY_IA_URL: 'https://api.openai.com/v1/chat/completions',
    PROXY_IA_KEY: 'sk-test-secret',
    PROXY_IA_MODEL: 'gpt-4o-mini'
  };
  const context = {
    PropertiesService: { getScriptProperties: () => ({ getProperty: k => props[k] || null }) },
    UrlFetchApp: {
      fetch: () => {
        fetchCount++;
        if (fetchCount === 1) {
          return {
            getResponseCode: () => 200,
            getContentText: () => JSON.stringify({
              choices: [{
                message: {
                  content: null,
                  tool_calls: [
                    { id: 'call_1', function: { name: 'consultar_regras', arguments: '{}' } },
                    { id: 'call_2', function: { name: 'consultar_regras', arguments: '{}' } }
                  ]
                }
              }],
              usage: { prompt_tokens: 50, completion_tokens: 20 }
            })
          };
        }
        return {
          getResponseCode: () => 200,
          getContentText: () => JSON.stringify({
            choices: [{ message: { content: 'O expediente é de segunda a sábado.' } }],
            usage: { prompt_tokens: 70, completion_tokens: 15 }
          })
        };
      }
    },
    AiOperations: { before: () => '', after() {}, record() {}, noteConfigurationError() {} },
    AppCache: { get: () => null, put() {} },
    Security: { digest: v => 'h_' + String(v).slice(0, 16) },
    Date, Number, Math, String, Object, Array, Map, Set, JSON, Error, console
  };
  vm.createContext(context);
  vm.runInContext(
    fs.readFileSync(path.join(__dirname, '..', 'AiTools.gs'), 'utf8') + '\n' +
    fs.readFileSync(path.join(__dirname, '..', 'AiAssistent.gs'), 'utf8') +
    '\nthis.AiTools = AiTools; this.AiAssistant = AiAssistant;',
    context
  );

  // Anonymous without pending proposal -> neither esclarecer_proposta nor consultar_avaliacoes_cliente is sent
  const anonDefs = context.AiTools.definitions({ authenticated: false, pending: null }).map(d => d.function.name);
  assert.equal(anonDefs.includes('esclarecer_proposta'), false);
  assert.equal(anonDefs.includes('consultar_avaliacoes_cliente'), false);

  // Authenticated with pending proposal -> both included
  const authDefs = context.AiTools.definitions({ authenticated: true, pending: 'Confirma?' }).map(d => d.function.name);
  assert.equal(authDefs.includes('esclarecer_proposta'), true);
  assert.equal(authDefs.includes('consultar_avaliacoes_cliente'), true);

  // Duplicate consultar_regras calls in same turn dispatch only ONCE
  const reply = context.AiAssistant.converse(
    'Qual o horário de funcionamento?',
    { authenticated: false, pending: null, history: [] },
    () => { dispatchCount++; return { rules: { max_advance_days: 45 } }; },
    () => {},
    { operation: 'attendance' }
  );
  assert.equal(reply, 'O expediente é de segunda a sábado.');
  assert.equal(dispatchCount, 1);
});

test('delayed lifecycle trigger: past open appointment does not block new booking creation', () => {
  const appointments = [{
    appointment_id: 'apt_old',
    user_id: 'pro_1',
    client_user_id: 'cli_1',
    appointment_date: '2026-12-09',
    start_time: '09:00',
    end_time: '09:30',
    status: 'scheduled', // Trigger did not expire it yet!
    request_id: 'req_old_1234567890'
  }];
  const pro = { user_id: 'pro_1', slug: 'pro-1', name: 'Pro', role: 'professional', status: 'active' };
  const cli = { user_id: 'cli_1', name: 'Cliente', phone: '+5511999991111', role: 'client', status: 'active' };
  const service = { id: 'svc_1', name: 'Corte', duration_minutes: 30, price: 45 };

  const context = {
    DB: {
      readAll: () => appointments.map(a => ({ ...a })),
      appendRows: (_n, rows) => appointments.push(...rows),
      withReadMemo: fn => fn()
    },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
    SpreadsheetApp: { flush() {} },
    Auth: { requireAuth: () => cli },
    Users: { resolvePublicProfessional: () => pro, isPublicProfessional: () => true, findById: () => pro, toPublicView: u => ({ name: u.name, slug: u.slug }) },
    Rules: { config: () => ({ min_advance_minutes: 30, max_advance_days: 45 }), services: () => [service], service: () => service },
    Availability: {
      resolveProfessional: () => pro,
      computeDayTimeline: () => ({ slots: [{ time: '14:00', endTime: '14:30', status: 'available' }] })
    },
    Security: { limit() {}, audit() {} },
    AdEvents: { attribute: () => '' },
    AppCache: { invalidateDaySlots() {}, bumpAnalyticsVersion() {}, bumpPlatformVersion() {} },
    Validation: { validateDateStr: d => d, validateTimeStr: t => t },
    Utils: {
      getTimezone: () => 'America/Sao_Paulo',
      todayStr: () => '2026-12-11',
      nowMinutes: () => 600,
      timeToMinutes: t => Number(t.split(':')[0]) * 60 + Number(t.split(':')[1]),
      generateId: p => p + '_new',
      generateConfirmationToken: () => 'NEWCONF1',
      nowIso: () => '2026-12-11T10:00:00Z',
      throwError(m, c) { throw Object.assign(new Error(m), { code: c }); }
    },
    Date, Number, String, Object, JSON
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'Appointments.gs'), 'utf8') + '\nthis.Appointments = Appointments;', context);

  const created = context.Appointments.createAppointment('tok', {
    request_id: 'req_fresh_1234567890',
    date: '2026-12-12',
    start_time: '14:00',
    service_id: 'svc_1',
    expected_price: 45
  });
  assert.equal(created.booking.appointment_id, 'apt_new');
  assert.equal(appointments.length, 2);
});
