const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function extractScript(file) {
  return fs.readFileSync(path.join(__dirname, '..', file), 'utf8').replace(/<\/?script[^>]*>/gi, '');
}

function makeProfileDom(user, apiImpl = {}) {
  const elementsById = new Map();
  const named = new Map();
  let validityMsg = '';

  function makeControl(name, value = '') {
    const ctrl = {
      name,
      id: 'pf-' + name,
      value: String(value ?? ''),
      disabled: false,
      hidden: false,
      selectionStart: String(value ?? '').length,
      selectionEnd: String(value ?? '').length,
      style: {},
      scrollHeight: 80,
      setCustomValidity(m) { validityMsg = m; },
      reportValidity() { return !validityMsg; },
      setRangeText() {}
    };
    named.set(name, ctrl);
    elementsById.set(ctrl.id, ctrl);
    return ctrl;
  }

  const fields = ['name','specialty','bio','phone','cep','street','address_number','address_complement','neighborhood','city','state','maps_url'];
  const controls = fields.map(f => makeControl(f, user[f] || ''));
  const submitBtn = { type: 'submit', disabled: false, textContent: 'Salvar perfil' };
  const improveBtn = { dataset: { profileAction: 'improve' }, disabled: false };
  const undoBtn = { dataset: { profileAction: 'undo' }, hidden: true };
  const removeBtn = { dataset: { profileAction: 'remove' }, hidden: !user.photo_url };

  for (const id of ['pf-status', 'pf-cep-status', 'pf-phone-error', 'pf-preview-name', 'pf-preview-sub', 'pf-preview-bio', 'pf-preview-address', 'pf-ai-text', 'pf-dirty']) {
    elementsById.set(id, { id, textContent: '', hidden: false, className: '' });
  }
  elementsById.set('pf-ai-review', { id: 'pf-ai-review', hidden: true });
  elementsById.set('pf-crop', { id: 'pf-crop', hidden: true });
  elementsById.set('pf-avatar', { id: 'pf-avatar', innerHTML: '', replaceChildren() {} });
  elementsById.set('pf-preview-avatar', { id: 'pf-preview-avatar', innerHTML: '', replaceChildren() {} });
  elementsById.set('pf-map', {
    id: 'pf-map',
    hidden: true,
    href: '',
    removeAttribute(attr) { if (attr === 'href') this.href = ''; }
  });

  const formEl = {
    id: 'form-profile',
    dataset: { version: user.profile_version || 'v1' },
    elements: Object.fromEntries(controls.map(c => [c.name, c])),
    contains: target => controls.includes(target) || target === improveBtn,
    reportValidity: () => !validityMsg,
    setAttribute() {},
    removeAttribute() {},
    querySelector(sel) {
      if (sel === '[type=submit]') return submitBtn;
      if (sel === '[data-profile-action=improve]') return improveBtn;
      if (sel === '[data-profile-action=undo]') return undoBtn;
      if (sel === '[data-profile-action=remove]') return removeBtn;
      return null;
    },
    querySelectorAll() {
      return [...controls, submitBtn, improveBtn, undoBtn, removeBtn];
    }
  };
  elementsById.set('form-profile', formEl);

  const context = {
    URL,
    MarkdownRenderer: { safeImageUrl: u => (/^https:\/\/[a-z0-9.-]+\.[a-z]{2,}\//i.test(String(u || '')) ? u : '') },
    Api: {
      lookupCep: cep => apiImpl.lookupCep(cep),
      updateProfile: payload => apiImpl.updateProfile(payload),
      improveProfileBio: bio => apiImpl.improveProfileBio(bio)
    },
    document: {
      getElementById: id => elementsById.get(id) || null
    },
    window: { confirm: () => true },
    encodeURIComponent,
    Math, Number, String, Array, Object, Promise, Map, Uint8Array, Error
  };
  vm.createContext(context);
  vm.runInContext(extractScript('ProfileUI.html') + '\nthis.ProfileUI = ProfileUI;', context);
  context.ProfileUI.mount(formEl, user);
  return { ProfileUI: context.ProfileUI, formEl, elementsById, getValidity: () => validityMsg, clearValidity: () => { validityMsg = ''; } };
}

test('ProfileUI formats and validates Brazilian phones and rejects invalid Maps URLs while preserving form on save failure', async () => {
  let failSave = true;
  const user = {
    user_id: 'pro_1',
    name: 'Barbearia Central',
    specialty: 'Corte e Barba',
    bio: 'Especialista em cortes clássicos.',
    phone: '+5511988887777',
    cep: '01001000',
    street: 'Praça da Sé',
    address_number: '10',
    neighborhood: 'Sé',
    city: 'São Paulo',
    state: 'SP',
    maps_url: '',
    profile_version: 'ver_1'
  };
  const harness = makeProfileDom(user, {
    updateProfile: async payload => {
      if (failSave) throw new Error('Falha temporária de rede.');
      return { ...user, ...payload, profile_version: 'ver_2' };
    }
  });

  assert.equal(harness.ProfileUI.formatPhone('11988887777'), '(11) 98888-7777');
  assert.equal(harness.ProfileUI.normalizePhone('(11) 98888-7777'), '+5511988887777');
  assert.equal(harness.ProfileUI.normalizePhone('0012345678'), '');

  // Invalid Google Maps URL is rejected before RPC
  harness.formEl.elements.maps_url.value = 'https://evil.example.com/maps';
  const badMaps = await harness.ProfileUI.save(harness.formEl);
  assert.equal(badMaps, null);
  assert.match(harness.getValidity(), /Google Maps/);
  harness.clearValidity();

  // Valid Maps URL + edited specialty, RPC fails -> form data and dirty state preserved!
  harness.formEl.elements.maps_url.value = 'https://maps.app.goo.gl/abc123';
  harness.formEl.elements.specialty.value = 'Corte Degradê';
  const failed = await harness.ProfileUI.save(harness.formEl);
  assert.equal(failed, null);
  assert.equal(harness.formEl.elements.specialty.value, 'Corte Degradê');
  assert.equal(harness.elementsById.get('pf-status').textContent, 'Falha temporária de rede.');
  assert.equal(harness.ProfileUI.dirty(), true);

  // Retry succeeds
  failSave = false;
  const saved = await harness.ProfileUI.save(harness.formEl);
  assert.equal(saved.specialty, 'Corte Degradê');
});

test('ProfileUI discards out-of-order CEP responses and does not overwrite manual edits', async () => {
  const resolvers = {};
  const user = {
    user_id: 'pro_1',
    name: 'Pro',
    phone: '+5511988887777',
    cep: '',
    street: '',
    neighborhood: '',
    city: '',
    state: '',
    profile_version: 'v1'
  };
  const harness = makeProfileDom(user, {
    lookupCep: cep => new Promise(resolve => { resolvers[cep] = resolve; })
  });

  // 1st CEP typed
  harness.formEl.elements.cep.value = '01001000';
  harness.ProfileUI.onInput({ target: harness.formEl.elements.cep });

  // 2nd CEP typed immediately before 1st resolves
  harness.formEl.elements.cep.value = '20040020';
  harness.ProfileUI.onInput({ target: harness.formEl.elements.cep });

  // User manually types neighborhood while 2nd CEP is in flight
  harness.formEl.elements.neighborhood.value = 'Bairro Manual';

  // 2nd CEP resolves first
  resolvers['20040020']({ found: true, street: 'Rua do Ouvidor', neighborhood: 'Centro', city: 'Rio de Janeiro', state: 'RJ' });
  await new Promise(r => setImmediate(r));

  assert.equal(harness.formEl.elements.street.value, 'Rua do Ouvidor');
  assert.equal(harness.formEl.elements.city.value, 'Rio de Janeiro');
  // Manual edit made during lookup must NOT be overwritten
  assert.equal(harness.formEl.elements.neighborhood.value, 'Bairro Manual');

  // Now stale 1st CEP resolves late -> must be completely ignored!
  resolvers['01001000']({ found: true, street: 'Praça da Sé', neighborhood: 'Sé', city: 'São Paulo', state: 'SP' });
  await new Promise(r => setImmediate(r));

  assert.equal(harness.formEl.elements.street.value, 'Rua do Ouvidor');
  assert.equal(harness.formEl.elements.city.value, 'Rio de Janeiro');
});
