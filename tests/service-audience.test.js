const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

/** Rules.gs + ServiceAudience.gs + Recommendations.gs against in-memory tables (local simulation). */
function world() {
  const tables = {SERVICES: [], SERVICE_CATEGORIES: [], USERS: [], PROFESSIONAL_SETTINGS: []};
  const published = new Set();
  let counter = 0;
  const context = {
    DB: {
      readAll: name => (tables[name] || []).map(row => ({...row})),
      readColumns: name => (tables[name] || []).map(row => ({...row})),
      readByKey: () => null,
      getSettings: () => ({}),
      appendRows: (name, rows) => tables[name].push(...rows.map(row => ({...row}))),
      replaceUserRows: (name, userId, rows) => {
        tables[name] = tables[name].filter(row => row.user_id !== userId).concat(rows.map(row => ({...row})));
      }
    },
    AppCache: {get: () => null, put() {}, remove() {}, invalidateUserSchedule() {}},
    Auth: {requireProfessional: token => ({user_id: token})},
    LockService: {getScriptLock: () => ({tryLock: () => true, releaseLock() {}})},
    SpreadsheetApp: {flush() {}},
    Validation: {
      requireString: value => String(value).trim(),
      sanitizeText: value => String(value || '').trim(),
      validateServicePrice: value => (value === '' || value == null ? '' : String(value)),
      validateDateStr: value => value,
      validateTimeStr: value => value
    },
    Utils: {
      nowIso: () => '2026-12-11T10:00:00',
      generateId: prefix => prefix + '_' + (++counter),
      throwError(message, code) {throw Object.assign(new Error(message), {code});}
    },
    CommercialPolicy: {context: () => ({}), eligible: user => published.has(user.user_id)},
    Reputation: {summaries: () => ({}), empty: () => ({average: null, average_exact: 0, count: 0, services: [], categories: {}})},
    Availability: {computeDayTimeline: () => ({slots: []})},
    Date, Number, String, Math, Array, Set, Map, Object, JSON, console
  };
  vm.createContext(context);
  vm.runInContext(source('ServiceAudience.gs') + '\n' + source('Rules.gs') + '\n' + source('Recommendations.gs') +
    '\nthis.ServiceAudience = ServiceAudience; this.Rules = Rules; this.Recommendations = Recommendations;', context);
  return {tables, published, ...context};
}

const professional = id => ({user_id: id, name: 'Profissional ' + id, slug: id, role: 'professional', status: 'active'});
const row = (id, userId, name, extra = {}) => ({id, user_id: userId, name, enabled: 'true', archived: 'false', price: '50', duration: '30',
  sort_order: '0', category_id: '', ...extra});

test('audience values are normalized into one canonical stored format', () => {
  const {ServiceAudience: a} = world();
  assert.equal(a.normalize(['female', 'male']), 'male,female');
  assert.equal(a.normalize('kids'), 'kids');
  assert.equal(a.normalize(['male', 'female', 'kids']), 'all');
  assert.equal(a.normalize(['all', 'male']), 'all');
  assert.equal(a.normalize(''), '');
  assert.equal(a.normalize([]), '');
  assert.equal(a.normalize(['robots']), null);
  assert.equal(a.matches('male,kids', 'kids'), true);
  assert.equal(a.matches('male,kids', 'female'), false);
  assert.equal(a.matches('all', 'female'), true);
  assert.equal(a.matches('', 'female'), false);
  assert.equal(a.label('male,kids'), 'Masculino, Infantil');
});

test('services keep an unspecified audience; nothing is classified automatically', () => {
  const w = world();
  w.tables.SERVICES.push(row('s1', 'p1', 'Corte tradicional'), row('s2', 'p1', 'Corte feminino'));
  const [plain, named] = w.Rules.adminServices('p1');
  assert.equal(plain.audience, '');
  assert.equal(plain.audience_suggested, '');
  // An explicit word is only a suggestion for the professional to confirm; it is not persisted.
  assert.equal(named.audience, '');
  assert.equal(named.audience_suggested, 'female');
  assert.equal(w.tables.SERVICES[1].audience, undefined);
});

test('saving services persists audience, keeps it when omitted and rejects invalid values', () => {
  const w = world();
  w.tables.SERVICES.push(row('s1', 'p1', 'Corte tradicional', {audience: 'male'}));
  const base = {id: 's1', name: 'Corte tradicional', duration: 30, price: '50', enabled: true};

  // Omitted audience: the saved value survives (older clients, partial payloads).
  w.Rules.saveServices('p1', [base]);
  assert.equal(w.tables.SERVICES.find(r => r.id === 's1').audience, 'male');

  w.Rules.saveServices('p1', [{...base, audience: ['male', 'female']}]);
  assert.equal(w.tables.SERVICES.find(r => r.id === 's1').audience, 'male,female');

  w.Rules.saveServices('p1', [{...base, audience: ['male', 'female', 'kids']}]);
  assert.equal(w.tables.SERVICES.find(r => r.id === 's1').audience, 'all');

  // Explicitly clearing returns to "not informed".
  w.Rules.saveServices('p1', [{...base, audience: []}]);
  assert.equal(w.tables.SERVICES.find(r => r.id === 's1').audience, '');

  assert.throws(() => w.Rules.saveServices('p1', [{...base, audience: ['everyone']}]), /Público atendido inválido/);
  // Price, duration, name and history are untouched by the audience change.
  const saved = w.tables.SERVICES.find(r => r.id === 's1');
  assert.deepEqual([saved.price, saved.duration, saved.name], ['50', '30', 'Corte tradicional']);
});

test('removed services stay archived with their audience (history is preserved)', () => {
  const w = world();
  w.tables.SERVICES.push(row('s1', 'p1', 'Corte feminino', {audience: 'female'}));
  w.Rules.saveServices('p1', [{name: 'Escova', duration: 40, price: '60', enabled: true, audience: ['female']}]);
  const archived = w.tables.SERVICES.find(r => r.id === 's1');
  assert.equal(archived.archived, 'true');
  assert.equal(archived.audience, 'female');
});

function recommend(w, text) {
  const members = w.tables.USERS;
  const filters = w.Recommendations.fromMessage(text, members);
  return w.Recommendations.rank(members, {...filters});
}

test('a registered audience qualifies a generic service name without depending on its words', () => {
  const w = world();
  w.tables.USERS.push(professional('f1'), professional('m1'), professional('u1'));
  ['f1', 'm1', 'u1'].forEach(id => w.published.add(id));
  w.tables.SERVICES.push(
    row('a', 'f1', 'Degradê', {audience: 'female,kids'}),
    row('b', 'm1', 'Degradê', {audience: 'male'}),
    row('c', 'u1', 'Degradê')
  );
  const female = recommend(w, 'Quem faz degradê feminino?').candidates;
  const byId = Object.fromEntries(female.map(item => [item.user_id, item]));
  assert.equal(byId.f1.audience_confirmed, true);
  assert.equal(byId.m1, undefined, 'a male-only registration is incompatible');
  assert.equal(byId.u1.audience_confirmed, false, 'unclassified stays possible but never confirmed');
  assert.equal(female[0].user_id, 'f1', 'confirmed audience is listed before unconfirmed');

  const kids = recommend(w, 'Quero um degradê infantil').candidates.map(item => item.user_id);
  assert.equal(JSON.stringify(kids.filter(id => id !== 'u1')), '["f1"]');
});

test('all-audience services are compatible with every request and unclassified ones are never confirmed', () => {
  const w = world();
  w.tables.USERS.push(professional('a1'), professional('b1'));
  ['a1', 'b1'].forEach(id => w.published.add(id));
  w.tables.SERVICES.push(row('a', 'a1', 'Corte na tesoura', {audience: 'all'}), row('b', 'b1', 'Corte na tesoura'));
  const result = recommend(w, 'Quero corte na tesoura infantil').candidates;
  assert.equal(result.find(item => item.user_id === 'a1').audience_confirmed, true);
  assert.equal(result.find(item => item.user_id === 'b1').audience_confirmed, false);
});

test('the cheapest ordering compares real prices and leaves unknown prices last', () => {
  const w = world();
  w.tables.USERS.push(professional('a1'), professional('b1'), professional('c1'));
  ['a1', 'b1', 'c1'].forEach(id => w.published.add(id));
  w.tables.SERVICES.push(row('a', 'a1', 'Barba completa', {price: '45'}), row('b', 'b1', 'Barba completa', {price: '30'}),
    row('c', 'c1', 'Barba completa', {price: ''}));
  const ranked = w.Recommendations.rank(w.tables.USERS, {service: 'barba', order: 'price'}).candidates.map(item => item.user_id);
  assert.equal(JSON.stringify(ranked), '["b1","a1","c1"]');
});

test('schema, cache version and UI carry the audience field end to end', () => {
  assert.match(source('Database.gs'), /SERVICES: \[[^\]]*'category_id', 'audience'\]/);
  assert.match(source('Cache.gs'), /dbInit: function \(\) \{ return 'db_init_v2[3-9]'/);
  const components = source('ProPanel.html'), scripts = source('ProController.html'), core = source('Scripts.html');
  assert.match(components, /name="service-audience"/);
  assert.match(components, /Público atendido/);
  assert.match(components, /sem público atendido/);
  assert.match(scripts, /audience:audience\.includes\('all'\)\?\['all'\]:audience/);
  assert.match(core, /name==='service-audience'/);   // o tratamento do campo fica no núcleo (listener de change)
  assert.match(source('AiTools.gs'), /audience:\{type:'string',enum:\['male','female','kids'\]\}/);
});

test('the recommendation result sent to the model drops internal ids, raw scores and notes',()=>{
  const w=world();
  for(let i=0;i<10;i++){const id='p'+i;w.tables.USERS.push({...professional(id),specialty:'Cabelo'});w.published.add(id);
    w.tables.SERVICES.push(row('s'+i,id,'Corte feminino',{audience:'female',price:String(40+i)}));}
  const full=w.Recommendations.rank(w.tables.USERS,{service:'corte',audience:'female'});
  const compact=w.Recommendations.forModel(full);
  const before=JSON.stringify(full).length,after=JSON.stringify(compact).length;
  console.log(JSON.stringify({event:'tool_payload_chars',candidates:10,before,after}));
  assert.ok(after<before*0.6,'compact payload is at least 40% smaller: '+before+' -> '+after);
  const text=JSON.stringify(compact);
  assert.doesNotMatch(text,/user_id|slug|bayesian_score|prior_weight|global_reference|"note"/);
  assert.equal(compact.candidates.length,10);
  assert.ok(compact.candidates.every(c=>c.name&&c.services[0].price!==undefined&&c.audience_confirmed===true));
});
