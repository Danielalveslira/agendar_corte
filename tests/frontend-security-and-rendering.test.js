const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const TRANSPORT = require('./helpers/transport-src');

function extractScript(file) {
  const raw = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
  return raw.replace(/<\/?script[^>]*>/gi, '');
}

test('MarkdownRenderer sanitizes untrusted HTML, blocks unsafe links/images, and enforces safeImageUrl', () => {
  const vendor = extractScript('MarkdownVendor.html');
  const renderer = extractScript('MarkdownRenderer.html');
  const context = { URL, Math, Number, String, Error, Array };
  vm.createContext(context);
  vm.runInContext(vendor + '\n' + renderer + '\nthis.MarkdownRenderer = MarkdownRenderer;', context);

  assert.equal(context.MarkdownRenderer.safeImageUrl('https://cdn.example.com/a.jpg'), 'https://cdn.example.com/a.jpg');
  assert.equal(context.MarkdownRenderer.safeImageUrl('http://cdn.example.com/a.jpg'), '');
  assert.equal(context.MarkdownRenderer.safeImageUrl('javascript:alert(1)'), '');
  assert.equal(context.MarkdownRenderer.safeImageUrl('https://user:pass@cdn.example.com/a.jpg'), '');
  assert.equal(context.MarkdownRenderer.safeImageUrl('data:image/svg+xml,<svg onload=alert(1)>'), '');

  const html = context.MarkdownRenderer.render('Olá <script>alert(1)</script> [clique](javascript:alert(2)) [ok](https://example.com)');
  assert.equal(html.includes('<script>'), false);
  assert.equal(html.includes('javascript:'), false);
  assert.ok(html.includes('&lt;script&gt;'));
  assert.ok(html.includes('href="https://example.com/"'));
});

test('Components.renderClientExperience rejects unsafe photo_url and escapes professional name', () => {
  const renderer = extractScript('MarkdownRenderer.html');
  const components = extractScript('Components.html');
  const context = {
    URL,
    BOOT: {},
    document: { querySelector: () => null },
    window: {},
    console
  };
  vm.createContext(context);
  vm.runInContext(extractScript('MarkdownVendor.html') + '\n' + renderer + '\n' + components + '\n' + extractScript('ProPanel.html') + '\nthis.UI = UI; this.ProUI = ProUI;', context);

  const baseState = pro => ({
    adminTab: 'team',
    adminHasData: true,
    user: pro,
    team: { members: [pro] }
  });

  const bad = context.ProUI.renderContent(baseState({ slug: 'p1', name: '<img src=x>', photo_url: 'javascript:alert(1)' }));
  assert.equal(bad.includes('<img'), false);
  assert.equal(bad.includes('javascript:'), false);

  const http = context.ProUI.renderContent(baseState({ slug: 'p2', name: 'Carlos', photo_url: 'http://insecure.example/a.jpg' }));
  assert.equal(http.includes('<img'), false);

  const good = context.ProUI.renderContent(baseState({ slug: 'p3', name: 'Carlos', photo_url: 'https://lh3.googleusercontent.com/a.jpg' }));
  assert.ok(good.includes('<img'));
  assert.ok(good.includes('https://lh3.googleusercontent.com/a.jpg'));
});

test('AnalyticsUI.render handles malformed numbers, XSS payloads, and missing fields safely', () => {
  const analytic = extractScript('Analytic.html');
  const context = {
    MarkdownRenderer: { render: s => '<p>' + String(s) + '</p>' },
    window: { __BOOT__: { today: '2026-12-11' } },
    document: {},
    Number, Math, Array, Object, String
  };
  vm.createContext(context);
  vm.runInContext(analytic + '\nthis.AnalyticsUI = AnalyticsUI;', context);

  const malformed = {
    adminHasData: true,
    analyticsFilters: { period: 'month' },
    analytics: {
      filters: { start: '2026-12-01', end: '2026-12-11' },
      options: { categories: [], services: [] },
      series: [],
      previousSeries: [],
      services: [{ name: '<script>x</script>', count: 'NaN', revenue: { value: 'oops' }, revenueShare: 'bad', ticket: null }],
      categories: [],
      metrics: {
        revenue: { value: 0, known: 0, total: 0 },
        received: { value: 0, count: 0 },
        potential: { value: 0, known: 0, total: 0 },
        completed: 0,
        ticket: null,
        clients: 0,
        newClients: 0,
        returningClients: 0,
        cancelled: 0,
        noShow: 0,
        expired: 0,
        unidentified: '<img onerror=alert(1)>',
        returnSamples: 'bad',
        leadSamples: 'bad',
        occupancy: { rate: null, reservedRate: null, knownDays: 0, totalDays: 0, heat: Array.from({ length: 7 }, () => Array.from({ length: 24 }, () => ({ available: 0, worked: 0, count: 0, knownDays: 0 }))) },
        weekday: []
      },
      reputation: {
        average: '<script>1</script>',
        count: '<svg onload=1>',
        participation: 'bad',
        categories: { technical: { average: '<img src=x onerror=1>' } },
        distribution: {},
        services: [{ name: '<b>Corte</b>', average: 5, count: 'bad' }],
        trend: []
      }
    }
  };

  const out = context.AnalyticsUI.render(malformed);
  assert.equal(typeof out, 'string');
  assert.equal(out.includes('<script>'), false);
  assert.equal(out.includes('<svg'), false);
  assert.equal(out.includes('<img onerror'), false);
  assert.equal(out.includes('NaN'), false);
});

test('ClientServices Api deduplicates in-flight calls, caches public reads, and clears token on UNAUTHORIZED', async () => {
  const clientSrc = extractScript('ClientServices.html');
  const storage = new Map();
  let rpcCalls = 0;
  let nextResponse = { ok: true, data: [{ slug: 'pro-1' }] };
  const runner = {
    withSuccessHandler(fn) {
      return {
        withFailureHandler() {
          return {
            apiGetPublicCatalog: () => { rpcCalls++; Promise.resolve().then(() => fn(nextResponse)); },
            apiGetAdminBoot: () => { rpcCalls++; Promise.resolve().then(() => fn({ ok: false, error: { code: 'UNAUTHORIZED', message: 'Expirado' } })); }
          };
        }
      };
    }
  };
  const context = {
    sessionStorage: {
      getItem: k => storage.get(k) || null,
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: k => storage.delete(k)
    },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    document: { documentElement: { setAttribute() {} } },
    window: { __BOOT__: {}, google: { script: { run: runner } } },
    google: { script: { run: runner } },
    performance: { now: () => 10 },
    crypto: { randomUUID: () => '12345678-1234-4123-8123-1234567890ab' },
    Map, Date, Math, Error, Promise, console
  };
  vm.createContext(context);
  vm.runInContext(TRANSPORT + '\n' + clientSrc + '\nthis.Api = Api;', context);

  context.Api.setToken('tok_valid');
  // Two concurrent calls -> deduplicated into 1 RPC
  const [r1, r2] = await Promise.all([context.Api.getPublicCatalog(''), context.Api.getPublicCatalog('')]);
  assert.equal(rpcCalls, 1);
  assert.equal(r1.length, 1);
  assert.equal(r2.length, 1);

  // Subsequent call within 15s -> served from cache
  await context.Api.getPublicCatalog('');
  assert.equal(rpcCalls, 1);

  // UNAUTHORIZED clears stored session token
  await assert.rejects(() => context.Api.getAdminBoot(), err => err.code === 'UNAUTHORIZED');
  assert.equal(context.Api.getToken(), '');
});
