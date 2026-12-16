/** Medições locais e SINTÉTICAS da gestão em Chrome real (backend simulado que responde na hora, sem rede nem Apps Script).
 *  NÃO são números de produção. Uso: RUNS=5 CPU=4 node tests/browser/measure-superadmin.js */
const {open, ok} = require('./harness');
const median = a => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
const p95 = a => { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.ceil(s.length * 0.95) - 1)]; };
const fmt = a => `mediana ${Math.round(median(a) * 10) / 10} | p95 ${Math.round(p95(a) * 10) / 10} | n=${a.length}`;
const TABS = ['approvals', 'accounts', 'finance', 'advertising', 'reviews', 'insights', 'settings', 'audit', 'announcements', 'overview'];
const OVERVIEW = {clients: 400, professionals: 80, published: 60, paying: 55, pending_approvals: 4, pending_reviews: 2, pending_payments: 1, monthly: [], pending_actions: [], monthly_received_cents: 250000, monthly_net_cents: 240000};
const users = Array.from({length: 20}, (_, i) => ({user_id: 'u' + i, name: 'Pessoa ' + i, email: 'p' + i + '@example.com', role: i % 2 ? 'client' : 'professional', account_status: 'active', approval_status: 'approved', financial_status: 'confirmed', created_at: '2026-11-01T10:00:00', city: 'Natal', state: 'RN'}));

(async () => {
  const runs = +process.env.RUNS || 5, cpu = +process.env.CPU || 4;
  const out = {ready: [], fcp: [], lcp: [], cls: [], rpcOpen: [], longTasks: [], coldTabs: {}, warmTabs: {}, rpcTabs: {}, dom: [], heapMB: []};
  for (let i = 0; i < runs; i++) {
    const calls = [];
    const app = await open({template: 'SuperadminIndex', variables: {identityJson: '{"release_id":"local"}'}, viewport: {width: 390, height: 800}, touch: true,
      session: {agenda_superadmin_account: 'token', agenda_superadmin_session: 'admin'},
      rpc: async name => {
        calls.push(name);
        if (name === 'apiAdminOverview') return ok(OVERVIEW);
        if (name === 'apiAdminAccounts') return ok({items: users, page: 1, pages: 3, total: 55, counts: {total: 55, clients: 30, professionals: 25, blocked: 2}, queue_counts: {}});
        return ok({items: [], page: 1, pages: 1, total: 0, summary: {}, plans: []});
      }});
    try {
      const {page} = app, cdp = await app.context.newCDPSession(page);
      await cdp.send('Emulation.setCPUThrottlingRate', {rate: cpu});
      await page.evaluate(() => { window.__long = 0; window.__cls = 0; window.__lcp = 0;
        new PerformanceObserver(l => { window.__long += l.getEntries().length; }).observe({type: 'longtask', buffered: true});
        new PerformanceObserver(l => { for (const e of l.getEntries()) if (!e.hadRecentInput) window.__cls += e.value; }).observe({type: 'layout-shift', buffered: true});
        new PerformanceObserver(l => { const e = l.getEntries(); window.__lcp = e[e.length - 1].startTime; }).observe({type: 'largest-contentful-paint', buffered: true}); });
      await page.waitForSelector('[data-tab="overview"]');
      await page.waitForFunction(() => document.querySelector('.sa-metric'));
      const t = await page.evaluate(() => ({ready: performance.now(), fcp: (performance.getEntriesByName('first-contentful-paint')[0] || {}).startTime || 0, lcp: window.__lcp, cls: window.__cls}));
      out.ready.push(t.ready); out.fcp.push(t.fcp); out.lcp.push(t.lcp); out.cls.push(t.cls); out.rpcOpen.push(calls.length);
      for (const pass of ['cold', 'warm']) {
        for (const tab of TABS) {
          const before = calls.length;
          const ms = await page.evaluate(name => new Promise(resolve => {
            const started = performance.now();
            if (innerWidth <= 760) document.querySelector('[data-action="toggle-nav"]').click();
            const nav = [...document.querySelectorAll('[data-tab="' + name + '"]')].find(el => el.offsetParent !== null) || document.querySelector('[data-tab="' + name + '"]');
            nav.click();
            const poll = () => { const s = document.querySelector('[data-section="' + name + '"]'); if (s && !s.hidden && s.querySelector('.sa-section-body').children.length) requestAnimationFrame(() => resolve(performance.now() - started)); else setTimeout(poll, 4); };
            poll();
          }), tab);
          await page.waitForTimeout(150);
          const bucket = pass === 'cold' ? out.coldTabs : out.warmTabs;
          (bucket[tab] = bucket[tab] || []).push(ms);
          if (pass === 'warm') (out.rpcTabs[tab] = out.rpcTabs[tab] || []).push(calls.length - before);
        }
      }
      out.longTasks.push(await page.evaluate(() => window.__long));
      out.dom.push(await page.evaluate(() => document.querySelectorAll('*').length));
      out.heapMB.push(await page.evaluate(() => performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576 * 10) / 10 : 0));
    } finally { await app.close(); }
  }
  console.log(`# Gestão (390x800, CPU x${cpu}, ${runs} execuções, backend simulado instantâneo)`);
  console.log('painel pronto (ms):', fmt(out.ready)); console.log('FCP (ms):', fmt(out.fcp)); console.log('LCP (ms):', fmt(out.lcp)); console.log('CLS:', fmt(out.cls));
  console.log('RPCs até o painel pronto:', fmt(out.rpcOpen)); console.log('tarefas longas:', fmt(out.longTasks)); console.log('nós DOM:', fmt(out.dom)); console.log('heap JS (MB):', fmt(out.heapMB));
  console.log('troca de aba — primeira visita (ms):'); for (const t of TABS) console.log('  ' + t.padEnd(14), fmt(out.coldTabs[t]));
  console.log('troca de aba — com dados em cache (ms) e pedidos novos:'); for (const t of TABS) console.log('  ' + t.padEnd(14), fmt(out.warmTabs[t]), '| RPCs:', fmt(out.rpcTabs[t]));
})().catch(error => { console.error(error); process.exit(1); });
