/** Medições locais e sintéticas do painel profissional em Chrome real, com backend simulado que responde na hora.
 *  NÃO são números de produção (sem rede nem Apps Script). Uso: RUNS=7 CPU=4 node tests/browser/measure-panel.js */
const {open, ok} = require('./harness');
const {publicBoot, adminBoot, proUser, appt} = require('./fixtures');
const median = a => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
const p95 = a => { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.ceil(s.length * 0.95) - 1)]; };
const fmt = a => `mediana ${Math.round(median(a) * 10) / 10} | p95 ${Math.round(p95(a) * 10) / 10} | n=${a.length}`;
const AGENDA = {date: '2026-12-14', plan: null, appointments: Array.from({length: 12}, (_, i) => appt('a' + i, String(8 + i).padStart(2, '0') + ':00', String(8 + i).padStart(2, '0') + ':40', i % 3 ? 'scheduled' : 'completed', {started: i < 4}))};
const ANALYTICS = {filters: {period: 'month', start: '2026-12-01', end: '2026-12-31'}, metrics: {completed: 40, received: {value: 200000, count: 40}, ticket: 5000, weekday: [{day: 1, count: 9}]},
  series: Array.from({length: 31}, (_, i) => ({label: '2026-12-' + String(i + 1).padStart(2, '0'), received: 3000 + (i * 700) % 9000})), previousSeries: [], services: [{id: 's1', name: 'Corte', count: 30}, {id: 's2', name: 'Barba', count: 10}], servicesTotal: 40, reputation: {count: 12, average: 4.7}, deltas: {}};

(async () => {
  const runs = +process.env.RUNS || 5, cpu = +process.env.CPU || 4;
  const out = {open: [], tabs: {}, dom: {}, longTasks: [], rpcOpen: [], bootBytes: 0, heapMB: []};
  for (let i = 0; i < runs; i++) {
    const calls = [];
    const boot = adminBoot({todayAgenda: AGENDA});
    out.bootBytes = JSON.stringify(boot).length;
    const app = await open({template: 'Index', variables: {bootJson: JSON.stringify(publicBoot())}, viewport: {width: 390, height: 800}, touch: true, session: {agenda_corte_auth_token: 'tok'},
      rpc: async name => {
        calls.push(name);
        if (name === 'apiGetSessionBoot') return ok({user: proUser(), activeBooking: null, bookings: [], catalog: null});
        if (name === 'apiGetAdminBoot') return ok(boot);
        if (name === 'apiGetAdminDayAgenda') return ok(AGENDA);
        if (name === 'apiGetScheduleConfig') return ok(boot.scheduleConfig);
        if (name === 'apiGetAnalytics') return ok(ANALYTICS);
        return ok(null);
      }});
    try {
      const {page} = app, cdp = await app.context.newCDPSession(page);
      await cdp.send('Emulation.setCPUThrottlingRate', {rate: cpu});
      await page.waitForSelector('text=Painel');
      await page.evaluate(() => { window.__long = 0; new PerformanceObserver(l => { window.__long += l.getEntries().length; }).observe({type: 'longtask', buffered: true}); });
      const before = calls.length, t0 = Date.now();
      await page.click('text=Painel');
      await page.waitForSelector('.pro-tiles');
      out.open.push(Date.now() - t0); out.rpcOpen.push(calls.length - before);
      for (const tab of ['agenda', 'services', 'analytics', 'more', 'overview']) {
        const ms = await page.evaluate(tabName => new Promise(resolve => {
          const started = performance.now(), nav = document.querySelector('.bottom-nav [data-tab="' + tabName + '"]');
          nav.click();
          const poll = () => { const el = document.getElementById('admin-content'); if (el && el.querySelector('h1, .pro-tiles') && document.querySelector('.bottom-nav [data-tab="' + tabName + '"][aria-current="page"]') && !el.querySelector('.pro-skeleton')) resolve(Math.round(performance.now() - started)); else requestAnimationFrame(poll); };
          poll();
        }), tab);
        (out.tabs[tab] = out.tabs[tab] || []).push(ms);
        (out.dom[tab] = out.dom[tab] || []).push(await page.evaluate(() => document.querySelectorAll('*').length));
      }
      out.longTasks.push(await page.evaluate(() => window.__long));
      out.heapMB.push(await page.evaluate(() => performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576 * 10) / 10 : 0));
    } finally { await app.close(); }
  }
  console.log(JSON.stringify({ambiente: `sintético local, backend simulado instantâneo, Chrome headless 390x800 toque, CPU ${cpu}x mais lenta`, execucoes: runs,
    abrir_painel_ms: fmt(out.open), chamadas_rpc_ao_abrir_painel: fmt(out.rpcOpen), troca_de_aba_ms: Object.fromEntries(Object.entries(out.tabs).map(([k, v]) => [k, fmt(v)])),
    elementos_no_dom: Object.fromEntries(Object.entries(out.dom).map(([k, v]) => [k, Math.max(...v)])), tarefas_longas_total: fmt(out.longTasks), heap_js_mb: fmt(out.heapMB), payload_boot_bytes: out.bootBytes}, null, 1));
})().catch(e => { console.error(e); process.exit(1); });
