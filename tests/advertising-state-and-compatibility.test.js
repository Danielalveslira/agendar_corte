const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

/** Loads Advertising.gs + Recommendations.gs against in-memory tables (local simulation, not a deployed Apps Script). */
function world(overrides = {}) {
  const tables = {
    AD_PLANS: [], AD_CAMPAIGNS: [], SERVICES: [], SERVICE_CATEGORIES: [], USERS: [], AD_EVENTS: []
  };
  const state = {published: new Set(), serving: true, whatsapp: '+5584999998888', counts: {}, today: '2026-12-11'};
  const context = {
    DB: {
      readAll: name => (tables[name] || []).map(row => ({...row})),
      readColumns: name => (tables[name] || []).map(row => ({...row})),
      readByKey: (name, key, value) => (tables[name] || []).find(row => row[key] === value) || null,
      getSettings: () => ({})
    },
    PropertiesService: {getScriptProperties: () => ({getProperty: key => key === 'ADS_ACTIVE' ? 'true' : ''})},
    CommercialPolicy: {active: () => true, context: () => ({}), eligible: user => state.published.has(user.user_id)},
    PlatformCommerce: {settings: () => ({ad_serving_enabled: state.serving, ad_sales_enabled: true,
      ad_frequency_per_day: 2, platform_whatsapp: state.whatsapp})},
    Reputation: {summaries: () => ({}), empty: () => ({average: null, average_exact: 0, count: 0, services: [], categories: {}})},
    Availability: {computeDayTimeline: () => ({slots: []})},
    Validation: {validateDateStr: v => v, validateTimeStr: v => v},
    AdEvents: {counts: () => state.counts, recentForClient: () => ({}), issue: (campaign) => 'token_' + campaign.id},
    Security: {digest: value => String(value)},
    Utils: {todayStr: () => state.today, getTimezone: () => 'America/Sao_Paulo',
      throwError(message, code) {throw Object.assign(new Error(message), {code});}},
    Date, Number, String, Math, encodeURIComponent, console, ...overrides
  };
  vm.createContext(context);
  vm.runInContext(source('ServiceAudience.gs') + '\n' + source('Recommendations.gs') + '\n' + source('Advertising.gs') +
    '\nthis.ServiceAudience = ServiceAudience; this.Recommendations = Recommendations; this.Advertising = Advertising;', context);
  return {tables, state, Advertising: context.Advertising, Recommendations: context.Recommendations, ServiceAudience: context.ServiceAudience};
}

const pro = (id, extra = {}) => ({user_id: id, name: 'Profissional ' + id, slug: id, role: 'professional', status: 'active', ...extra});
const campaign = (id, userId, extra = {}) => ({id, user_id: userId, plan_name: 'Impulso', duration_days: '7', status: 'active',
  payment_status: 'confirmed', approval_status: 'approved', start_date: '2026-12-10', end_date: '2026-12-20',
  spaces: 'assistant,catalog', ...extra});

test('professional advertising state is derived from one official evaluation', () => {
  const w = world();
  const user = pro('p1');
  w.state.published.add('p1');

  let summary = w.Advertising.professionalSummary(user);
  assert.equal(summary.state, 'none');
  assert.equal(summary.can_contract, true);
  assert.match(summary.whatsapp_url, /^https:\/\/wa\.me\/5584999998888\?text=/);

  w.tables.AD_CAMPAIGNS.push(campaign('c1', 'p1'));
  summary = w.Advertising.professionalSummary(user);
  assert.equal(summary.state, 'active');
  assert.equal(summary.can_contract, false);
  assert.equal(summary.whatsapp_url, '');
  assert.equal(summary.campaign.end_date, '2026-12-20');
  assert.equal(summary.campaign.days_remaining, 10);

  // Vigent but the profile is not eligible: never presented as active, no internal reason exposed.
  w.state.published.delete('p1');
  summary = w.Advertising.professionalSummary(user);
  assert.equal(summary.state, 'unavailable');
  assert.equal(summary.active_campaign, null);
  assert.equal(JSON.stringify(summary).includes('profile_ineligible'), false);
  assert.equal(w.Advertising.eligible(w.tables.AD_CAMPAIGNS[0], user, {}), false);
  w.state.published.add('p1');

  // Global serving switch: vigent but unavailable.
  w.state.serving = false;
  assert.equal(w.Advertising.professionalSummary(user).state, 'unavailable');
  w.state.serving = true;

  w.tables.AD_CAMPAIGNS[0].status = 'suspended';
  summary = w.Advertising.professionalSummary(user);
  assert.equal(summary.state, 'suspended');
  assert.equal(summary.can_contract, false);

  w.tables.AD_CAMPAIGNS[0] = campaign('c1', 'p1', {start_date: '2026-12-14', end_date: '2026-12-20', status: 'scheduled'});
  summary = w.Advertising.professionalSummary(user);
  assert.equal(summary.state, 'scheduled');
  assert.equal(summary.campaign.start_date, '2026-12-14');
  assert.equal(summary.can_contract, false);

  // Ended campaign: hiring is available again.
  w.tables.AD_CAMPAIGNS[0] = campaign('c1', 'p1', {start_date: '2026-11-01', end_date: '2026-11-08', status: 'active'});
  summary = w.Advertising.professionalSummary(user);
  assert.equal(summary.state, 'none');
  assert.equal(summary.can_contract, true);
});

test('invalid or missing commercial WhatsApp never yields a contracting button', () => {
  const w = world();
  const user = pro('p1');
  for (const [value, status] of [['', 'missing'], ['12345', 'invalid'], ['+5500000000000', 'invalid']]) {
    w.state.whatsapp = value;
    const summary = w.Advertising.professionalSummary(user);
    assert.equal(summary.whatsapp_status, status);
    assert.equal(summary.can_contract, false);
    assert.equal(summary.whatsapp_url, '');
  }
  // The professional's own phone is never used as a substitute.
  w.state.whatsapp = '';
  assert.equal(w.Advertising.professionalSummary(pro('p1', {phone: '+5584911112222'})).whatsapp_url, '');
  assert.equal(w.Advertising.adminList({subtab: 'plans'}).whatsapp_status, 'missing');
});

test('superadmin diagnosis separates vigency from eligibility with a reason', () => {
  const w = world();
  w.tables.USERS.push(pro('p1'));
  w.tables.AD_CAMPAIGNS.push(campaign('c1', 'p1'));
  let item = w.Advertising.adminList({subtab: 'campaigns'}).items[0];
  assert.equal(item.diagnosis.state, 'unavailable');
  assert.match(item.diagnosis.label, /inelegível/);
  w.state.published.add('p1');
  item = w.Advertising.adminList({subtab: 'campaigns'}).items[0];
  assert.equal(item.diagnosis.state, 'active');
  assert.equal(item.serving, true);
});

function recommendationFixture(w) {
  const mens = pro('male'), womens = pro('female'), generic = pro('generic');
  w.tables.USERS.push(mens, womens, generic);
  ['male', 'female', 'generic'].forEach(id => w.state.published.add(id));
  w.tables.SERVICES.push(
    {id: 's1', user_id: 'male', name: 'Corte de cabelo masculino', enabled: 'true', archived: 'false', price: '40'},
    {id: 's2', user_id: 'female', name: 'Corte de cabelo feminino', enabled: 'true', archived: 'false', price: '70'},
    {id: 's3', user_id: 'generic', name: 'Corte de cabelo', enabled: 'true', archived: 'false', price: '50'}
  );
  return [mens, womens, generic];
}

test('a generic word is not enough to recommend a male-only professional for a female request', () => {
  const w = world();
  const members = recommendationFixture(w);
  const filters = w.Recommendations.fromMessage('Quem corta cabelo feminino?', members);
  assert.equal(filters.audience, 'female');
  assert.equal(filters.service, ''); // "cabelo" alone no longer selects a service

  const ranked = w.Recommendations.rank(members, {audience: filters.audience}).candidates;
  const ids = ranked.map(c => c.user_id);
  assert.equal(ids.includes('male'), false);
  assert.equal(JSON.stringify(ids), JSON.stringify(['female', 'generic'])); // explicit match first, unspecified audience flagged as unconfirmed
  assert.equal(ranked[0].audience_confirmed, true);
  assert.equal(ranked[1].audience_confirmed, false);

  // The same rule applies when the model passes the audience inside the service argument.
  assert.equal(w.Recommendations.rank(members, {service: 'corte feminino'}).candidates.some(c => c.user_id === 'male'), false);
  // Without an audience, nothing is filtered out.
  assert.equal(w.Recommendations.rank(members, {}).candidates.length, 3);
  // Ambiguous audience requests do not filter.
  assert.equal(w.ServiceAudience.requested('corte masculino ou feminino'), '');
});

test('sponsored selection never promotes an incompatible or unconfirmed professional', () => {
  const w = world();
  const members = recommendationFixture(w);
  w.tables.AD_CAMPAIGNS.push(campaign('c_male', 'male'), campaign('c_generic', 'generic'), campaign('c_female', 'female'));
  const ranked = w.Recommendations.rank(members, {audience: 'female'}).candidates;
  const picked = w.Advertising.pick(ranked, 'conv1', [], null, 'assistant', 'visitor_1234567890abcdef');
  assert.equal(picked.campaign_id, 'c_female');
  // Excluding the only confirmed candidate leaves nothing sponsorable: unconfirmed audience is not promoted.
  const withoutFemale = ranked.filter(c => c.user_id !== 'female');
  assert.equal(w.Advertising.pick(withoutFemale, 'conv1', [], null, 'assistant', 'visitor_1234567890abcdef'), null);
  // A male-only sponsor is not even a candidate.
  assert.equal(ranked.some(c => c.user_id === 'male'), false);
});

test('campaign rotation favours the lowest exposure rate and respects suspension', () => {
  const w = world();
  const a = pro('a'), b = pro('b');
  w.tables.USERS.push(a, b);
  w.state.published.add('a'); w.state.published.add('b');
  w.tables.AD_CAMPAIGNS.push(campaign('ca', 'a'), campaign('cb', 'b'));
  const cands = ['a', 'b'].map(id => ({user_id: id, slug: id, name: id, rating: null, review_count: 0, services: [{name: 'Corte'}], available: null, date: null}));
  const pick = () => w.Advertising.pick(cands, 'conv', [], null, 'assistant', 'visitor_1234567890abcdef');
  w.state.counts = {ca: 50, cb: 5};
  assert.equal(pick().campaign_id, 'cb'); // fewer exposures per day first
  w.state.counts = {ca: 2, cb: 40};
  assert.equal(pick().campaign_id, 'ca');
  w.tables.AD_CAMPAIGNS[0].status = 'suspended';
  w.state.counts = {ca: 0, cb: 999};
  assert.equal(pick().campaign_id, 'cb'); // suspended campaign no longer participates
  w.tables.AD_CAMPAIGNS[1].status = 'suspended';
  assert.equal(pick(), null);
});
