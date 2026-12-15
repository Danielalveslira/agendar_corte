const test = require('node:test');
const assert = require('node:assert/strict');
const { createBackendWorld } = require('./helpers/backend-world');

const statusOf = (w, id) => {
  const user = w.Users.findById(id, true);
  return w.CommercialPolicy.status(user, w.CommercialPolicy.context([user], true));
};

test('contract states: a future contract is "scheduled", never "expired", and never invalidates the current one', () => {
  const env = createBackendWorld();
  const { w, addPro, addContract } = env;

  // only a future contract: not started yet
  addPro('pro_future');
  addContract('c_future_only', 'pro_future', { start_date: '2026-12-20', end_date: '2027-01-19' });
  let state = statusOf(w, 'pro_future');
  assert.equal(state.contract_state, 'scheduled');
  assert.equal(state.published, false);
  assert.equal(state.reason, 'payment_scheduled');
  assert.equal(state.payment_state, 'confirmed', 'the payment itself is confirmed');

  // current + renewal scheduled: current keeps governing, still published
  addPro('pro_renew');
  addContract('c_cur', 'pro_renew', { start_date: '2026-12-01', end_date: '2026-12-31' });
  addContract('c_next', 'pro_renew', { start_date: '2027-01-01', end_date: '2027-01-31' });
  state = statusOf(w, 'pro_renew');
  assert.equal(state.contract_state, 'confirmed');
  assert.equal(state.published, true);

  // expired + a later (gap) contract: scheduled, not expired
  addPro('pro_gap');
  addContract('c_old', 'pro_gap', { start_date: '2026-10-01', end_date: '2026-10-31' });
  addContract('c_gap_next', 'pro_gap', { start_date: '2027-02-01', end_date: '2027-02-28' });
  assert.equal(statusOf(w, 'pro_gap').contract_state, 'scheduled');

  // expired with nothing ahead stays expired; suspended wins over scheduled; reversed stays reversed
  addPro('pro_expired');
  addContract('c_exp', 'pro_expired', { start_date: '2026-10-01', end_date: '2026-10-31' });
  assert.equal(statusOf(w, 'pro_expired').contract_state, 'expired');
  addPro('pro_susp');
  addContract('c_susp', 'pro_susp', { status: 'suspended' });
  addContract('c_susp_next', 'pro_susp', { start_date: '2027-03-01', end_date: '2027-03-31' });
  assert.equal(statusOf(w, 'pro_susp').contract_state, 'suspended');
  addPro('pro_rev');
  addContract('c_rev', 'pro_rev', { status: 'reversed' });
  assert.equal(statusOf(w, 'pro_rev').contract_state, 'reversed');

  // official date rule: at the start date the scheduled contract becomes the governing one
  env.state.today = '2026-12-20';
  assert.equal(statusOf(w, 'pro_future').contract_state, 'confirmed');
  assert.equal(statusOf(w, 'pro_future').published, true);
  env.state.today = '2026-12-11';

  // overview does not count scheduled contracts as expired
  const overview = w.PlatformAdmin.overview();
  assert.equal(overview.expired, 1, 'only pro_expired is expired');
});

test('expiry notice follows the contract in force and ignores a continuous scheduled renewal', () => {
  const env = createBackendWorld();
  const { w, addPro, addContract } = env;
  env.setRegularPrice();
  addPro('pro_notice');
  addContract('c_now', 'pro_notice', { start_date: '2026-12-01', end_date: '2026-12-15' });
  let notice = w.PlatformAdmin.noticeForUser(w.Users.findById('pro_notice', true));
  assert.equal(notice.expires_on, '2026-12-15');
  assert.equal(notice.expiring_soon, true);
  addContract('c_renewal', 'pro_notice', { start_date: '2026-12-16', end_date: '2027-01-15' });
  notice = w.PlatformAdmin.noticeForUser(w.Users.findById('pro_notice', true));
  assert.equal(notice.expires_on, '2026-12-15', 'the scheduled contract must not replace the current end date');
  assert.equal(notice.expiring_soon, false, 'a continuous renewal removes the warning');
  assert.equal(notice.starts_on, '2026-12-16');
});

test('advertising reversal: generic reversal stays blocked and ad_reverse only records the campaign\'s own receipt, once', () => {
  const env = createBackendWorld({ props: { ADS_ACTIVE: 'true' } });
  const { w, addPro, addContract, setRegularPrice } = env;
  setRegularPrice();
  addPro('pro_ad');
  addContract('c_ad', 'pro_ad', { start_date: '2026-12-01', end_date: '2027-01-30' });
  w.PlatformCommerce.run('t', 'a', 'op_ad_plan_00000000001', 'save_ad_plan', 'adplan_t1',
    { id: 'adplan_t1', name: 'Plano T', duration_days: 7, price_cents: 1999, max_active: 3, spaces: 'assistant,catalog', enabled: true, creating: true });
  const created = w.PlatformCommerce.run('t', 'a', 'op_ad_direct_0000000001', 'ad_create_direct', 'pro_ad',
    { plan_id: 'adplan_t1', amount_cents: 1999, method: 'pix', paid_date: '2026-12-11', start_date: '2026-12-11' });
  const receipt = w.DB.readByKey('PLATFORM_PAYMENTS', 'id', created.payment_id);
  assert.equal(receipt.product_type, 'advertising');

  // 1. generic subscription reversal refuses an advertising receipt
  assert.throws(() => w.PlatformCommerce.run('t', 'a', 'op_rev_generic_00000001', 'reverse', 'pro_ad',
    { payment_id: receipt.id, reason: 'tentativa genérica' }), err => err.code === 'INVALID_STATE');

  // 2. a reason is mandatory
  assert.throws(() => w.PlatformCommerce.run('t', 'a', 'op_ad_rev_noreason_001', 'ad_reverse', 'pro_ad',
    { campaign_id: created.campaign_id, reason: '' }), err => err.code === 'INVALID_INPUT');

  // 3. receipt that does not belong to the campaign is refused (tampered campaign row)
  w.DB.appendRows('PLATFORM_PAYMENTS', [{ id: 'adpay_other', user_id: 'pro_ad', kind: 'receipt', amount_cents: '1999', method: 'pix', paid_date: '2026-12-11',
    product_type: 'advertising', product_id: 'another_campaign', created_at: '2026-12-11T00:00:00' }]);
  w.DB.updateRowByKey('AD_CAMPAIGNS', 'id', created.campaign_id, { payment_id: 'adpay_other' });
  assert.throws(() => w.PlatformCommerce.run('t', 'a', 'op_ad_rev_mismatch_001', 'ad_reverse', 'pro_ad',
    { campaign_id: created.campaign_id, reason: 'pagamento de outra campanha' }), err => err.code === 'INVALID_STATE');
  w.DB.updateRowByKey('AD_CAMPAIGNS', 'id', created.campaign_id, { payment_id: created.payment_id });

  // 4. the dedicated flow records exactly one reversal, cancels the campaign, and a second attempt is refused
  const paymentsBefore = w.DB.readAll('PLATFORM_PAYMENTS').length;
  w.PlatformCommerce.run('t', 'a', 'op_ad_rev_ok_000000001', 'ad_reverse', 'pro_ad', { campaign_id: created.campaign_id, reason: 'estorno solicitado pelo profissional' });
  const payments = w.DB.readAll('PLATFORM_PAYMENTS');
  assert.equal(payments.length, paymentsBefore + 1);
  const reversal = payments.find(p => p.kind === 'reversal');
  assert.equal(reversal.related_payment_id, receipt.id);
  assert.equal(w.DB.readByKey('AD_CAMPAIGNS', 'id', created.campaign_id).status, 'cancelled');
  assert.throws(() => w.PlatformCommerce.run('t', 'a', 'op_ad_rev_again_0000001', 'ad_reverse', 'pro_ad',
    { campaign_id: created.campaign_id, reason: 'segunda tentativa' }), err => err.code === 'INVALID_STATE');
  // exact replay of the committed operation is idempotent
  w.PlatformCommerce.run('t', 'a', 'op_ad_rev_ok_000000001', 'ad_reverse', 'pro_ad', { campaign_id: created.campaign_id, reason: 'estorno solicitado pelo profissional' });
  assert.equal(w.DB.readAll('PLATFORM_PAYMENTS').filter(p => p.kind === 'reversal').length, 1);
});

test('interrupted commercial operation: hold stays, reconciliation is idempotent and releases only when consistent', () => {
  const env = createBackendWorld();
  const { w, addPro, setRegularPrice, pay, hooks } = env;
  setRegularPrice();
  addPro('pro_cut');

  // interruption: the receipt is written, the contract write fails
  hooks.failWrite = name => name === 'PLATFORM_CONTRACTS';
  assert.throws(() => pay('pro_cut', 'op_interrupted_000000001'), /SIMULATED_WRITE_FAILURE/);
  assert.equal(w.Users.findById('pro_cut', true).commercial_hold, 'true');
  assert.equal(statusOf(w, 'pro_cut').published, false);
  assert.equal(statusOf(w, 'pro_cut').reason, 'operation_pending');
  assert.equal(w.DB.readAll('ADMIN_OPERATIONS').find(o => o.id === 'op_interrupted_000000001').status, 'pending');

  // new operations on the same account are refused while it is pending
  assert.throws(() => w.PlatformCommerce.run('t', 'a', 'op_other_00000000000001', 'suspend', 'pro_cut', { reason: 'outra operação' }),
    err => err.code === 'OPERATION_PENDING');

  // reconciliation fails again: the operation stays pending and the reason is recorded
  let report = w.PlatformCommerce.reconcilePending_();
  assert.equal(report.reconciled, 0);
  assert.equal(report.failed, 1);
  assert.equal(report.details[0].outcome, 'failed');
  let diag = w.PlatformDiagnostics.inspect();
  assert.equal(diag.pending_operations, 1);
  assert.equal(diag.pending_operations_items[0].last_error.attempts, 1);
  w.PlatformCommerce.reconcilePending_();
  diag = w.PlatformDiagnostics.inspect();
  assert.equal(diag.pending_operations_items[0].last_error.attempts, 2);
  assert.equal(w.Users.findById('pro_cut', true).commercial_hold, 'true', 'hold is never released while the operation is unresolved');

  // fault cleared: reconciliation completes the very same operation
  hooks.failWrite = null;
  report = w.PlatformCommerce.reconcilePending_();
  assert.equal(report.failed, 0);
  assert.ok(report.reconciled >= 1);
  const operation = w.DB.readAll('ADMIN_OPERATIONS').find(o => o.id === 'op_interrupted_000000001');
  assert.equal(operation.status, 'committed');
  assert.equal(w.Users.findById('pro_cut', true).commercial_hold, 'false');
  assert.equal(statusOf(w, 'pro_cut').published, true);
  const snapshot = () => JSON.stringify([w.DB.readAll('PLATFORM_PAYMENTS').length, w.DB.readAll('PLATFORM_CONTRACTS').length, w.DB.readAll('ADMIN_AUDIT').length]);
  const before = snapshot();
  assert.deepEqual(before, JSON.stringify([1, 1, w.DB.readAll('ADMIN_AUDIT').length]), 'exactly one receipt and one contract');

  // running it again changes nothing, and the original op id replays to the stored result
  const again = w.PlatformCommerce.reconcilePending_();
  assert.equal(again.failed, 0);
  assert.equal(snapshot(), before);
  const replay = pay('pro_cut', 'op_interrupted_000000001');
  assert.equal(replay.contract_id, 'contract_op_interrupted_000000001');
  assert.equal(snapshot(), before);
});

test('reconciliation never auto-releases a hold while a financial divergence remains', () => {
  const env = createBackendWorld();
  const { w, addPro, setRegularPrice } = env;
  setRegularPrice();
  addPro('pro_orphan');
  addPro('pro_clean');
  // pro_orphan: held, no pending operation, and a receipt without any contract
  w.DB.updateRowByKey('USERS', 'user_id', 'pro_orphan', { commercial_hold: 'true' });
  w.DB.appendRows('PLATFORM_PAYMENTS', [{ id: 'platform_pay_lost', user_id: 'pro_orphan', contract_id: 'contract_lost', kind: 'receipt', amount_cents: '4990',
    method: 'pix', paid_date: '2026-12-10', product_type: 'subscription', product_id: 'contract_lost', created_at: '2026-12-10T00:00:00' }]);
  // pro_clean: orphan hold with nothing wrong
  w.DB.updateRowByKey('USERS', 'user_id', 'pro_clean', { commercial_hold: 'true' });

  const report = w.PlatformCommerce.reconcilePending_();
  assert.equal(report.held_for_review, 1);
  assert.equal(w.Users.findById('pro_orphan', true).commercial_hold, 'true');
  assert.equal(w.Users.findById('pro_clean', true).commercial_hold, 'false');
  assert.deepEqual(Array.from(w.OperationalIntegrity.divergentUserIds()), ['pro_orphan']);
});

test('PlatformCommerce.run lock span: fewer flushes/reads than the audited baseline, no audit scan for new operations', () => {
  const env = createBackendWorld();
  const { w, addPro, setRegularPrice, pay, lockSpans } = env;
  setRegularPrice();
  addPro('pro_lock');
  const scans = [];
  const original = w.DB.readColumns;
  w.DB.readColumns = (sheet, cols) => { scans.push(sheet); return original(sheet, cols); };
  env.resetMeasure();
  pay('pro_lock', 'op_lock_measure_00000001');
  w.DB.readColumns = original;
  assert.equal(lockSpans.length, 1);
  // baseline before the change (same world, same operation): 6 flushes, 27 reads, 11 writes inside the lock
  assert.ok(lockSpans[0].flushes <= 4, 'flushes in lock: ' + lockSpans[0].flushes);
  assert.ok(lockSpans[0].reads <= 20, 'sheet reads in lock: ' + lockSpans[0].reads);
  assert.ok(lockSpans[0].writes <= 8, 'sheet writes in lock: ' + lockSpans[0].writes);
  assert.equal(scans.includes('ADMIN_AUDIT'), false, 'a fresh operation never scans ADMIN_AUDIT');
});

test('operation result already carries the post-release commercial state (single write of the result)', () => {
  const env = createBackendWorld();
  const { w, addPro, setRegularPrice, pay } = env;
  setRegularPrice();
  addPro('pro_state');
  const result = pay('pro_state', 'op_state_000000000001');
  assert.equal(result.commercial_state.published, true);
  assert.equal(result.commercial_state.reason, 'published');
  const journal = w.DB.readAll('ADMIN_OPERATIONS').find(o => o.id === 'op_state_000000000001');
  assert.equal(JSON.parse(journal.result_json).commercial_state.published, true);
  assert.equal(w.Users.findById('pro_state', true).commercial_hold, 'false');
});
