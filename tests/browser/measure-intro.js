/** Custo da introdução animada (Chrome real, backend simulado, sem rede). NÃO são números de produção.
 *  Compara a carga COM e SEM introdução: tempo até o app estar renderizado por baixo, tarefas longas e quadros perdidos
 *  durante a animação. Uso: RUNS=7 CPU=4 node tests/browser/measure-intro.js */
const {open, ok} = require('./harness');
const {publicBoot} = require('./fixtures');
const median = a => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
const fmt = a => `mediana ${Math.round(median(a) * 10) / 10} (n=${a.length})`;

(async () => {
  const runs = +process.env.RUNS || 5, cpu = +process.env.CPU || 4;
  const res = {with: {render: [], long: [], frames: [], skipMs: []}, without: {render: [], long: [], frames: []}};
  for (const intro of [true, false]) {
    const key = intro ? 'with' : 'without';
    for (let i = 0; i < runs; i++) {
      const app = await open({template: 'Index', variables: {bootJson: JSON.stringify(publicBoot())}, viewport: {width: 390, height: 800}, touch: true, intro,
        init: `window.__t0 = performance.now(); window.__long = 0; window.__frames = 0; window.__gap = 0; let last = 0;
          try { new PerformanceObserver(l => { window.__long += l.getEntries().length; }).observe({type: 'longtask', buffered: true}); } catch (_) {}
          (function tick(t) { if (last && t - last > 50) window.__gap++; last = t; window.__frames++; requestAnimationFrame(tick); })(0);`,
        rpc: async () => ok(null)});
      try {
        const {page} = app, cdp = await app.context.newCDPSession(page);
        await cdp.send('Emulation.setCPUThrottlingRate', {rate: cpu});
        if (intro) await page.evaluate(() => localStorage.removeItem('agenda_intro_seen'));
        await page.reload();
        const render = await page.evaluate(() => new Promise(resolve => {
          const check = () => { const m = document.getElementById('main-view'); if (m && m.innerHTML.length > 200) resolve(performance.now() - window.__t0); else setTimeout(check, 5); };
          check();
        }));
        res[key].render.push(render);
        if (intro) {
          await page.waitForSelector('#app-intro', {timeout: 3000}).catch(() => {});
          await new Promise(r => setTimeout(r, 600)); // meio da animação
          const ms = await page.evaluate(() => new Promise(resolve => { const s = performance.now(); window.addEventListener('intro:done', () => resolve(performance.now() - s), {once: true}); document.getElementById('app-intro').click(); }));
          res.with.skipMs.push(ms);
        } else await new Promise(r => setTimeout(r, 2500));
        const m = await page.evaluate(() => ({long: window.__long, gaps: window.__gap}));
        res[key].long.push(m.long); res[key].frames.push(m.gaps);
      } finally { await app.close(); }
    }
  }
  console.log(`CPU ${cpu}x, ${runs} execuções, 390x800, sem rede`);
  console.log('Tempo até #main-view renderizado (ms)  COM introdução:', fmt(res.with.render), '| SEM:', fmt(res.without.render));
  console.log('Tarefas longas em ~2,5 s                COM:', fmt(res.with.long), '| SEM:', fmt(res.without.long));
  console.log('Quadros com intervalo > 50 ms em ~2,5 s COM:', fmt(res.with.frames), '| SEM:', fmt(res.without.frames));
  console.log('Pular: toque -> intro:done (ms)         ', fmt(res.with.skipMs));
})().catch(error => { console.error(error); process.exit(1); });
