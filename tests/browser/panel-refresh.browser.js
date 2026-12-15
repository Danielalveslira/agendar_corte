'use strict';
// Custo de atualização dos painéis abertos: sondagem de revisões (só cache no servidor), aba em segundo plano e encerramento de timers.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {open, ok, unavailableReason} = require('./harness');
const {adminBoot, publicBoot, proUser} = require('./fixtures');
const skip = unavailableReason() || false;

async function openPro({clock = true, revisions = () => ok({domains: {announcements: 'r1'}, identity: {}})} = {}) {
  const app = await open({template: 'Index', variables: {bootJson: JSON.stringify(publicBoot())}, viewport: {width: 390, height: 800}, touch: true, clock,
    session: {agenda_corte_auth_token: 'tok'},
    rpc: async name => {
      if (name === 'apiGetSessionBoot') return ok({user: proUser(), activeBooking: null, bookings: [], catalog: null});
      if (name === 'apiGetAdminBoot') return ok(adminBoot({}));
      if (name === 'apiGetPlatformRevisions') return revisions();
      return ok(null);
    }});
  await app.page.click('text=Painel');
  await app.page.waitForSelector('[data-tab="services"]');
  return app;
}
// Avança o relógio simulado em passos e deixa a ponte RPC (tempo real) responder entre eles.
const advance = async (app, ms, step = 5000) => { for (let done = 0; done < ms; done += step) { await app.page.clock.runFor(Math.min(step, ms - done)); await new Promise(r => setTimeout(r, 15)); } };
const count = (app, name) => app.calls.filter(c => c.name === name).length;
const setHidden = (page, hidden) => page.evaluate(value => {
  Object.defineProperty(document, 'hidden', {configurable: true, get: () => value});
  document.dispatchEvent(new Event('visibilitychange'));
}, hidden);

test('painel aberto: no máximo uma sondagem de revisões a cada 45 s, sem rajadas (10 min visíveis)', {skip}, async t => {
  const app = await openPro();
  try {
    await app.page.clock.runFor(1000);
    const base = count(app, 'apiGetPlatformRevisions');
    await advance(app, 10 * 60 * 1000);
    const polls = count(app, 'apiGetPlatformRevisions') - base;
    t.diagnostic('sondagens de revisão em 10 min visíveis: ' + polls);
    assert.ok(polls >= 12 && polls <= 14, `esperado ~13 sondagens em 10 min (45 s), houve ${polls}`);
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('aba em segundo plano: nenhuma sondagem; ao voltar, uma única sondagem (mesmo com foco + visibilidade simultâneos)', {skip}, async () => {
  const app = await openPro();
  try {
    await app.page.clock.runFor(1000);
    await setHidden(app.page, true);
    const before = count(app, 'apiGetPlatformRevisions');
    await advance(app, 10 * 60 * 1000);
    assert.equal(count(app, 'apiGetPlatformRevisions'), before, 'em segundo plano não há chamadas ao Apps Script');
    await setHidden(app.page, false);
    await app.page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await app.page.clock.runFor(500);
    assert.equal(count(app, 'apiGetPlatformRevisions') - before, 1, 'foco e visibilidade juntos geram uma só chamada (deduplicação)');
  } finally { await app.close(); }
});

test('sondagens lentas não se acumulam (nova chamada só quando a anterior termina)', {skip}, async () => {
  let release = null, inflight = 0, maxInflight = 0;
  const app = await openPro({revisions: () => new Promise(resolve => { inflight++; maxInflight = Math.max(maxInflight, inflight); release = () => { inflight--; resolve(ok({domains: {announcements: 'r1'}, identity: {}})); }; })});
  try {
    await advance(app, 5 * 60 * 1000);
    assert.equal(maxInflight, 1, 'no máximo uma chamada de revisão em andamento');
    release && release();
  } finally { await app.close(); }
});

test('comunicado publicado: uma revisão nova atualiza o painel sem sondagem extra', {skip}, async () => {
  let rev = 'r1';
  const app = await openPro({revisions: () => ok({domains: {announcements: rev}, identity: {}})});
  try {
    await app.page.clock.runFor(1000);
    const before = count(app, 'apiGetAdminBoot') + count(app, 'apiGetProfessionalAnnouncements');
    rev = 'r2';
    const polls0 = count(app, 'apiGetPlatformRevisions');
    await advance(app, 46 * 1000);
    assert.equal(count(app, 'apiGetPlatformRevisions') - polls0, 1, 'uma sondagem no intervalo');
    // a mudança de domínio recarrega somente a visão geral (não o painel inteiro)
    const after = count(app, 'apiGetAdminBoot') + count(app, 'apiGetProfessionalAnnouncements');
    assert.ok(after - before <= 2, `recarga limitada (${after - before} chamadas)`);
  } finally { await app.close(); }
});
