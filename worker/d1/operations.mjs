// Only operations with a complete Worker implementation belong here.
const HANDLERS = Object.freeze({
  async apiGetEngagementFeatures(db) {
    const rows = await db.prepare(
      "SELECT key, value FROM settings WHERE key IN ('waitlist.enabled', 'loyalty.enabled')"
    ).all();
    const values = Object.fromEntries(rows.results.map(row => [row.key, row.value]));
    return { waitlist: values['waitlist.enabled'] === 'true', loyalty: values['loyalty.enabled'] === 'true' };
  }
});

export const D1_OPERATIONS = Object.freeze(Object.keys(HANDLERS));

export async function callD1(env, operation) {
  if (!env.DB || typeof env.DB.prepare !== 'function') throw new Error('D1 binding missing');
  const handler = HANDLERS[operation];
  if (!handler) return { ok: false, error: { code: 'NOT_IMPLEMENTED', message: 'Operação indisponível neste backend.' } };
  return { ok: true, data: await handler(env.DB) };
}
