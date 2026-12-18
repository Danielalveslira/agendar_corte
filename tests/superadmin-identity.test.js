'use strict';
// Conta administrativa (platform_role = superadmin): selo próprio, filtro no backend antes de paginar, sem estados comerciais e fora das métricas de clientes.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function world() {
  const users = [
    { user_id: 'root', name: 'Dono', email: 'dono@example.test', role: 'client', platform_role: 'superadmin', status: 'active', created_at: '2026-01-01', approval_status: '' },
    { user_id: 'c1', name: 'Cliente', email: 'c@example.test', role: 'client', platform_role: '', status: 'active', created_at: '2026-02-01', approval_status: '' },
    { user_id: 'p1', name: 'Pro', email: 'p@example.test', role: 'professional', platform_role: '', status: 'active', created_at: '2026-03-01', approval_status: 'pending' }
  ];
  const tables = { USERS: users, PLATFORM_CONTRACTS: [], PLATFORM_PAYMENTS: [], AD_CAMPAIGNS: [], REVIEWS: [], ADMIN_OPERATIONS: [], APPOINTMENTS: [] };
  const context = {
    DB: { readAll: t => tables[t].map(r => ({ ...r })), readColumns: (t, f) => tables[t].map(r => Object.fromEntries(f.map(k => [k, r[k]]))) },
    CommercialPolicy: {
      context: () => ({ today: '2026-12-10', contracts: new Map() }),
      expiry: () => ({ current: null, end: '', renewed: false, expired: false }),
      status: user => user.role === 'professional' ? { published: false, financial: 'pending', reason: 'approval_pending', payment_state: 'pending' } : { published: false, reason: 'not_professional', financial: 'pending', payment_state: 'not_applicable' },
      profileReady: () => false, missingProfileItems: () => []
    },
    PlatformCommerce: { settings: () => ({ warning_days: 7, promo_enabled: false, promo_limit: 0, regular_amount_cents: 0 }) },
    AdminAuth: { twoFactorEnabled: id => id === 'root' },
    Utils: { addDays: () => '2026-12-17' },
    console
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'PlatformAdmin.gs'), 'utf8') + '\nthis.PA = PlatformAdmin;', context);
  return context.PA;
}

test('superadmin: selo e estados não aplicáveis; cliente nunca "pendente"; 2FA só como estado', () => {
  const PA = world();
  const list = PA.people({}).items;
  const root = list.find(u => u.user_id === 'root'), client = list.find(u => u.user_id === 'c1'), pro = list.find(u => u.user_id === 'p1');
  assert.equal(root.is_superadmin, true);
  assert.equal(root.two_factor_enabled, true);
  assert.equal(root.approval_status, 'not_applicable'); assert.equal(root.financial_status, 'not_applicable'); assert.equal(root.payment_status, 'not_applicable');
  assert.equal(client.is_superadmin, false); assert.equal(client.two_factor_enabled, null);
  assert.equal(client.approval_status, 'not_applicable'); assert.equal(client.financial_status, 'not_applicable');
  assert.equal(pro.approval_status, 'pending');
  assert.equal(JSON.stringify(root).includes('SECRET'), false);
});

test('superadmin: filtro "Superadmin" no backend, antes de paginar; "Cliente" não inclui a conta administrativa', () => {
  const PA = world();
  const onlyAdmin = PA.people({ role: 'superadmin', limit: 1 });
  assert.equal(onlyAdmin.total, 1); assert.equal(onlyAdmin.items[0].user_id, 'root');
  const clients = PA.people({ role: 'client' });
  assert.deepEqual(clients.items.map(u => u.user_id), ['c1']);
  assert.equal(PA.people({ role: 'professional' }).total, 1);
  assert.equal(PA.people({ approval_status: 'pending' }).items.some(u => u.user_id === 'c1' || u.user_id === 'root'), false, 'só profissional entra em filtro de cadastro');
});

test('superadmin: fora da contagem de clientes da visão geral (conta exclusivamente administrativa)', () => {
  const PA = world();
  const overview = PA.overview();
  assert.equal(overview.clients, 1);
  assert.equal(overview.professionals, 1);
});
