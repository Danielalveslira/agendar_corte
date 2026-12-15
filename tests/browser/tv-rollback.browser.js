const test = require('node:test');
const assert = require('node:assert/strict');
const {open, ok, unavailableReason} = require('./harness');
const {world, plain, seedAppointment, KEY} = require('../helpers/tv-rollback-world');

/** A TELA nova (TvView/TvClient) recebendo a resposta de um servidor ANTERIOR (TvBoard antigo, sem current/reference/public_url/sync/show_qr
 *  e com utc_offset_min nulo): não pode quebrar nem inventar dados. */
const skip = unavailableReason() || false;

test('rollback: a Tela de TV nova exibe sem erro o payload do servidor anterior (campos novos ausentes), sem QR e sem dados inventados', {skip}, async () => {
  const o = world('old'); seedAppointment(o.api);
  const payload = plain(o.api.apiGetTvDashboardData('rafael', KEY, ''));
  assert.equal(payload.ok, true);
  for (const missing of ['current', 'reference', 'public_url', 'sync']) assert.equal(payload.data[missing], undefined, missing + ' não existe no servidor anterior');
  const app = await open({template: 'TvIndex', variables: {slugJson: JSON.stringify('rafael')}, theme: 'dark', viewport: {width: 1920, height: 1080}, local: {agenda_tv_rafael: KEY},
    rpc: async name => name === 'apiGetTvDashboardData' ? payload : ok(null)});
  try {
    const {page} = app;
    await page.waitForSelector('.tv-main:not([hidden])', {timeout: 6000});
    const t = await page.locator('#tv').innerText();
    assert.match(t, /Rafael Barber/); assert.match(t, /Lucas S\./, 'o servidor anterior ainda manda o nome abreviado');
    assert.equal(await page.locator('canvas.tv-qr-canvas:visible').count(), 0, 'sem public_url não há QR (nada inventado)');
    assert.deepEqual(await page.evaluate(() => ({h: document.documentElement.scrollHeight - innerHeight, w: document.documentElement.scrollWidth - innerWidth})), {h: 0, w: 0});
    assert.match(await page.locator('#tv-sync').innerText(), /^Sincronizado/);
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});
