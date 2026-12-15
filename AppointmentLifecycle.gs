/** Owner-installed daily maintenance; never callable from a public HTML client. */
function encerrarAgendamentosPassados_() {
  DB.ensureInitialized();
  const lock=LockService.getScriptLock();
  const lockStarted=Date.now();
  if(!lock.tryLock(10000)){
    console.warn(JSON.stringify({event:'lock_contention',operation:'appointment_expiry',wait_ms:Date.now()-lockStarted,code:'BUSY'}));
    throw new Error('BUSY');
  }
  const waitMs=Date.now()-lockStarted,criticalStarted=Date.now();
  try {
    const today=Utils.todayStr(), now=Utils.nowIso();
    const changed=DB.updateRowsWhere('APPOINTMENTS',r=>
      ['scheduled','confirmed'].includes(r.status)&&/^\d{4}-\d{2}-\d{2}$/.test(r.appointment_date)&&r.appointment_date<today,
      r=>({expired_at:now,expired_from_status:r.status,status:'expired',updated_at:now,status_changed_at:now,status_changed_by:'system',status_reason:'past_day_without_outcome',last_request_id:Utils.generateId('expiry'),last_operation:'expired'}));
    SpreadsheetApp.flush();
    [...new Set(changed.map(r=>r.user_id))].forEach(id=>AppCache.invalidateUserSchedule(id));
    if(changed.length)AppCache.bumpPlatformVersion(['catalog','campaigns','analytics']);
    PropertiesService.getScriptProperties().setProperty('LAST_APPOINTMENT_MAINTENANCE_AT',Utils.nowIso());
    console.info(JSON.stringify({event:'appointment_expiry',count:changed.length}));
    return changed.length;
  } finally {lock.releaseLock();
    console.info(JSON.stringify({event:'lock_duration',operation:'appointment_expiry',wait_ms:waitMs,critical_ms:Date.now()-criticalStarted}));}
}

/** Run once in the Apps Script editor as the deployment owner. */
function instalarRotinaAgendamentos_() {
  const handler='encerrarAgendamentosPassados_';
  const lock=LockService.getScriptLock();
  if(!lock.tryLock(10000)) throw new Error('BUSY');
  try {
    const existing=ScriptApp.getProjectTriggers().filter(t=>t.getHandlerFunction()===handler);
    if(!existing.length) ScriptApp.newTrigger(handler).timeBased().everyDays(1).atHour(1).inTimezone(Utils.getTimezone()).create();
    return {installed:existing.length===0,existing:existing.length};
  } finally {lock.releaseLock();}
}
