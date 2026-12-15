/** Test world for the real Conversation/AiAssistant/AiOperations/ConversationState code with in-memory Apps Script services.
 *  Not a test file: required by tests/ai-*.test.js. */
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const clone = v => v === undefined ? undefined : JSON.parse(JSON.stringify(v));

function appError(message, code) {return Object.assign(new Error(message), {code, isAppError: true});}

function createWorld(options = {}) {
  const props = {};
  if (options.ai !== false) Object.assign(props, {
    PROXY_IA_URL: 'https://api.openai.com/v1/chat/completions', PROXY_IA_KEY: 'sk-test-secret', PROXY_IA_MODEL: 'gpt-test'
  });
  const cache = new Map(), cachePuts = [];
  const fetches = [], script = [];
  let uuid = 0, nowMs = Date.now();
  const calls = {create: [], cancel: [], reschedule: []};

  const pro = {user_id: 'pro_1', slug: 'ana', name: 'Ana Souza', specialty: 'Cortes femininos', bio: 'Cabeleireira com 10 anos de experiência.', phone: '', role: 'professional', status: 'active'};
  const pro2 = {user_id: 'pro_2', slug: 'bruno', name: 'Bruno Lima', specialty: 'Barba', bio: '', phone: '', role: 'professional', status: 'active'};
  const client = {user_id: 'cli_1', name: 'Carlos Silva', role: 'client', status: 'active', city: '', state: ''};
  const data = {
    members: [pro, pro2],
    services: [{id: 'svc_1', name: 'Corte', duration: 30, price: 45, audience: 'all'}],
    days: [{date: '2026-12-12', slots: [{time: '09:00'}, {time: '10:00'}, {time: '14:00'}, {time: '19:00'}]}],
    active: null,
    ranked: [{name: 'Ana Souza', slug: 'ana', rating: 4.8, review_count: 12, services: [{name: 'Corte', price: 45}], audience_confirmed: true}],
    address: 'Rua das Flores, 100',
    maps: 'https://www.google.com/maps/search/?api=1&query=Rua%20das%20Flores%2C%20100'
  };

  const sandbox = {
    console: {info() {}, warn() {}, log() {}, error() {}},
    PropertiesService: {getScriptProperties: () => ({
      getProperty: k => Object.prototype.hasOwnProperty.call(props, k) ? props[k] : null,
      setProperty: (k, v) => {props[k] = String(v);},
      setProperties: o => Object.keys(o).forEach(k => {props[k] = String(o[k]);}),
      deleteProperty: k => {delete props[k];},
      getProperties: () => ({...props})
    })},
    LockService: {getScriptLock: () => ({tryLock: () => true, releaseLock() {}})},
    Utilities: {getUuid: () => '00000000-0000-4000-8000-' + String(++uuid).padStart(12, '0')},
    UrlFetchApp: {fetch: (url, opts) => {
      const body = JSON.parse(opts.payload);
      fetches.push(body);
      const next = script.shift();
      if (!next) throw new Error('unscripted fetch');
      return typeof next === 'function' ? next(body) : next;
    }},
    AppCache: {
      get: k => cache.has(k) ? clone(cache.get(k)) : null,
      put: (k, v) => {cachePuts.push(k);cache.set(k, clone(v));},
      remove: k => {cache.delete(k);}, bumpPlatformVersion() {}
    },
    Security: {digest: v => 'd_' + String(v).replace(/[^a-z0-9]/gi, '').slice(0, 40), limit() {}, acquireConversationLease() {}, releaseConversationLease() {},
      ensurePropertyCapacity: () => ({allowed: true})},
    DB: {withReadMemo: fn => fn(), readAll: () => [], readColumns: () => [], appendRows() {}},
    SpreadsheetApp: {flush() {}},
    Utils: {
      throwError(message, code) {throw appError(message, code);},
      todayStr: () => '2026-12-11', nowTimeStr: () => '10:00', nowIso: () => '2026-12-11T10:00:00Z', getTimezone: () => 'America/Sao_Paulo',
      addDays: (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10),
      getWeekday: d => new Date(Date.parse(d + 'T00:00:00Z')).getUTCDay(),
      timeToMinutes: t => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5))
    },
    Validation: {validateDateStr: d => d, validateTimeStr: t => t},
    Auth: {tryGetAuthUser: token => token === 'tok' ? client : null},
    Availability: {
      resolveProfessional: slug => data.members.find(p => p.slug === slug) || (() => {throw appError('nf', 'NOT_FOUND');})(),
      range: (_u, serviceId) => ({service: data.services.find(s => s.id === serviceId) || data.services[0], days: clone(data.days)}),
      getPublicScheduleBoot: () => ({summary: 'Agenda'})
    },
    Users: {publicProfessionals: () => data.members, commercialContact: () => null},
    Rules: {services: () => clone(data.services), config: () => ({max_advance_days: 30})},
    Recommendations: {
      fromMessage: () => ({}), rank: () => ({candidates: clone(data.ranked)}),
      forModel: r => ({candidates: r.candidates.map(c => ({name: c.name, rating: c.rating, review_count: c.review_count, services: c.services}))})
    },
    ServiceAudience: {label: () => null},
    Advertising: {pick: () => null},
    ProfileService: {address: () => data.address, maps: () => data.maps},
    Reputation: {summary: () => ({count: 0, average: null})},
    Reviews: {overview: () => ({pending: 0, history: 0}), mine: () => ({summary: {pending: 0, history: 0}, items: []})},
    Schedule: {getBusinessHours: () => []},
    Appointments: {
      getActiveForUser: () => data.active, getUpcomingForUser: () => data.active ? [data.active] : [],
      createAppointment: (_t, payload) => {calls.create.push(clone(payload));
        return {booking: {appointment_date: payload.date, start_time: payload.start_time, service_name: 'Corte', professional: {name: 'Ana Souza'}, appointment_id: 'apt_1'}};},
      cancelMyAppointment: (_t, id, payload) => {calls.cancel.push({id, payload});return {cancelled: true};},
      reschedule: (_t, id, payload) => {calls.reschedule.push({id, payload});return {booking: {appointment_date: payload.date, start_time: payload.start_time, service_name: 'Corte', professional: {name: 'Ana Souza'}}};}
    },
    Date, Number, String, Object, Array, Map, Set, JSON, Error, Math, RegExp, encodeURIComponent, parseInt, isFinite, Promise
  };
  vm.createContext(sandbox);
  const files = ['ConversationState.gs', 'AiTools.gs', 'AiAssistent.gs', 'AiOperations.gs', 'Conversation.gs'];
  vm.runInContext(files.map(read).join('\n') + '\nthis.__api={Conversation,ConversationState,AiAssistant,AiGuard,AiOperations,AiTools};', sandbox);
  const api = sandbox.__api;

  // ---- scripted provider responses
  const reply = content => ({getResponseCode: () => 200, getHeaders: () => ({}), getContentText: () => JSON.stringify({choices: [{message: {content}}], usage: {prompt_tokens: 120, completion_tokens: 30}})});
  const toolCalls = (...items) => ({getResponseCode: () => 200, getHeaders: () => ({}), getContentText: () => JSON.stringify({
    choices: [{message: {content: null, tool_calls: items.map(([name, args], i) => ({id: 'call_' + (i + 1), function: {name, arguments: JSON.stringify(args || {})}}))}}],
    usage: {prompt_tokens: 200, completion_tokens: 40}})});
  const httpError = (status, body) => ({getResponseCode: () => status, getHeaders: () => ({}), getContentText: () => body || ''});

  // ---- conversation driver
  let conversationId = '', revision = 0, proposalId = null, counter = 0;
  function say(prompt, extra = {}, token = 'tok') {
    const payload = {prompt, message_id: 'msg_' + String(++counter).padStart(16, '0'), slug: 'ana', ...extra};
    if (conversationId) {payload.conversation_id = conversationId;payload.revision = revision;}
    if (proposalId && payload.proposal_id === undefined) payload.proposal_id = proposalId;
    const result = api.Conversation.handle(token, payload);
    conversationId = result.conversation_id;revision = result.revision;proposalId = result.proposal_id || null;
    return result;
  }
  return {
    api, props, cache, cachePuts, fetches, script, calls, data, pro, pro2, client, reply, toolCalls, httpError, say, sandbox,
    get conversationId() {return conversationId;},
    set conversationId(v) {conversationId = v;},
    get proposalId() {return proposalId;},
    clearCache: () => cache.clear(),
    checkpoint: () => {const key = Object.keys(props).find(k => k.startsWith('chat_v4_checkpoint_'));return key ? {key, record: JSON.parse(props[key])} : null;},
    setNow: ms => {nowMs = ms;}
  };
}

module.exports = {createWorld, appError};
