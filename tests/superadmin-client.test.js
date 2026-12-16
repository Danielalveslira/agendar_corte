const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const TRANSPORT = require('./helpers/transport-src');

test('nine sections render with empty responses and money parsing stays exact', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'SuperadminClient.html'), 'utf8')
    .replace(/^<script>\s*/, '').replace(/\s*<\/script>\s*$/, '')
    .replace('return {navigate};', 'return {navigate, renderTab, parseReais, money, reviewActions, invalidateSession, state};');
  const root = {className: '', innerHTML: ''};
  const dialog = {closed: false, removed: false, close() { this.closed = true; }, remove() { this.removed = true; }};
  const context = {
    document: {
      getElementById: () => root,
      addEventListener() {},
      querySelectorAll: () => [dialog],
      documentElement: {dataset: {}, style: {setProperty() {}}}
    },
    window: {addEventListener() {}, innerHeight: 800},
    sessionStorage: {getItem: () => null},
    localStorage: {getItem: () => null},
    Intl, Date, Map, Set, URL, performance: {now: () => 0},
    crypto: {randomUUID: () => '12345678-1234-1234-1234-123456789abc'},
    requestAnimationFrame() {}
  };
  vm.createContext(context);
  vm.runInContext(TRANSPORT + '\n' + source + '\nthis.ui = SuperadminUI;', context);
  for (const tab of ['overview', 'approvals', 'accounts', 'finance', 'reviews',
    'advertising', 'insights', 'settings', 'audit']) {
    const html = context.ui.renderTab(tab, {});
    assert.ok(typeof html === 'string' && html.length > 20, tab);
  }
  assert.equal(context.ui.parseReais('R$ 19,99'), 1999);
  assert.equal(context.ui.parseReais('1.234,50'), 123450);
  assert.equal(context.ui.money(null), '—');
  assert.throws(() => context.ui.parseReais('19.99'), /valor em reais/);
  assert.deepEqual(Array.from(context.ui.reviewActions({comment: 'x', comment_public_opt_in: true,
    review_status: 'invalid', comment_status: 'private'})), ['history', 'restore']);
  context.ui.state.cache.set('accounts', {data: {items: [{name: 'Privado'}]}});
  context.ui.state.views.insights.chat.push({role: 'assistant', text: 'Privado'});
  context.ui.state.views.advertising.planEditor = {name: 'Rascunho'};
  context.ui.invalidateSession('Encerrada');
  assert.equal(context.ui.state.cache.size, 0);
  assert.equal(context.ui.state.views.insights.chat.length, 0);
  assert.equal(context.ui.state.views.advertising.planEditor, null);
  assert.equal(dialog.closed && dialog.removed, true);
});

test('a confirmed mutation does not reuse a pre-mutation administrative read', async () => {
  const handlers=[];
  const runner={withSuccessHandler(handler){this.success=handler;return this;},
    withFailureHandler(handler){this.failure=handler;return this;},
    apiAdminAdvertising(){handlers.push(this.success);}};
  const source=fs.readFileSync(path.join(__dirname,'..','SuperadminClient.html'),'utf8')
    .replace(/^<script>\s*/,'').replace(/\s*<\/script>\s*$/,'')
    .replace('return {navigate};','return {readAdmin,invalidate,state};');
  const context={document:{getElementById:()=>({}),addEventListener(){}},
    window:{google:{script:{run:runner}},addEventListener(){},innerHeight:800},
    google:{script:{run:runner}},sessionStorage:{getItem:()=>null},localStorage:{getItem:()=>null},
    Intl,Date,Map,Set,URL,performance:{now:()=>0},crypto:{randomUUID:()=> '12345678-1234-1234-1234-123456789abc'},
    requestAnimationFrame(){}};
  vm.createContext(context);
  vm.runInContext(TRANSPORT+'\n'+source+'\nthis.ui=SuperadminUI;',context);
  const stale=context.ui.readAdmin('apiAdminAdvertising',{});
  context.ui.invalidate(['advertising']);
  const fresh=context.ui.readAdmin('apiAdminAdvertising',{});
  assert.equal(handlers.length,2);
  handlers[0]({ok:true,data:{master_enabled:false}});
  handlers[1]({ok:true,data:{master_enabled:true}});
  assert.equal((await stale).master_enabled,false);
  assert.equal((await fresh).master_enabled,true);
});

test('moderação de avaliações: nunca oferece publicar sem consentimento; a tabela mostra a visibilidade derivada no servidor', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'SuperadminClient.html'), 'utf8')
    .replace(/^<script>\s*/, '').replace(/\s*<\/script>\s*$/, '')
    .replace('return {navigate};', 'return {navigate, renderTab, reviewActions, state};');
  const people = fs.readFileSync(path.join(__dirname, '..', 'SuperadminPeople.html'), 'utf8').replace(/^<style>[^]*?<\/style>\s*<script>\s*/, '').replace(/\s*<\/script>\s*$/, '');
  const context = {
    document: {getElementById: () => ({className: '', innerHTML: ''}), addEventListener() {}, dispatchEvent() {}, querySelectorAll: () => [], documentElement: {dataset: {}, style: {setProperty() {}}}},
    window: {addEventListener() {}, innerHeight: 800}, sessionStorage: {getItem: () => null}, localStorage: {getItem: () => null}, Event: class {},
    Intl, Date, Map, Set, URL, performance: {now: () => 0}, crypto: {randomUUID: () => '12345678-1234-1234-1234-123456789abc'}, requestAnimationFrame() {}
  };
  vm.createContext(context);
  vm.runInContext(TRANSPORT + '\n' + source + '\nthis.ui = SuperadminUI;\n' + people, context);
  const base = {id: 'r1', professional_name: 'Pro', service_name: 'Corte', created_at: '2026-12-01T10:00:00', average: 4, scores: {}, review_status: 'active', comment: 'Texto'};
  const noConsent = {...base, comment_status: 'private', comment_public_opt_in: false, visibility: 'private'};
  const consent = {...base, id: 'r2', comment_status: 'private', comment_public_opt_in: true, visibility: 'pending'};
  assert.equal(Array.from(context.ui.reviewActions(noConsent)).includes('publish_comment'), false, 'sem consentimento não há ação de publicar');
  assert.equal(Array.from(context.ui.reviewActions(consent)).includes('publish_comment'), true);
  const html = context.ui.renderTab('reviews', {items: [noConsent, consent], summary: {exceptions: 0}, counts: {all: 2}, page: 1, pages: 1, total: 2});
  assert.match(html, /Privado/); assert.match(html, /Público · em conferência/);
  assert.doesNotMatch(html, /aguardando moderação/, 'a regra nova não tem aprovação prévia');
  assert.doesNotMatch(html, /Comentários pendentes/);
  assert.match(html, /Exceções para tratar/);
});
