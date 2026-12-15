const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');

test('appointment trigger installation is idempotent and does not change bookings',()=>{
  const triggers=[];let writes=0;
  const lock={tryLock:()=>true,releaseLock(){}};
  const context={console,Date,DB:{ensureInitialized(){},getSpreadsheet:()=>({getId:()=> 'sheet'}),
    updateRowsWhere:()=>{writes++;return [];},readAll:()=>[]},
    LockService:{getScriptLock:()=>lock},Utils:{getTimezone:()=> 'America/Sao_Paulo'},
    ScriptApp:{getProjectTriggers:()=>triggers,newTrigger:name=>({timeBased:()=>({everyDays:()=>({atHour:()=>({
      inTimezone:()=>({create:()=>triggers.push({getHandlerFunction:()=>name})})})})})})}};
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname,'..','AppointmentLifecycle.gs'),'utf8'),context);
  assert.equal(context.instalarRotinaAgendamentos_().installed,true);
  assert.equal(context.instalarRotinaAgendamentos_().installed,false);
  assert.equal(triggers.length,1);
  assert.equal(writes,0);
});

test('AI and commercial trigger installers do not duplicate maintenance triggers',()=>{
  const triggers=[],lock={tryLock:()=>true,releaseLock(){}};
  const context={LockService:{getScriptLock:()=>lock},Utils:{getTimezone:()=> 'America/Sao_Paulo'},
    CommercialPolicy:{active:()=>true},ScriptApp:{getProjectTriggers:()=>triggers,
      newTrigger:name=>({timeBased:()=>({everyDays:()=>({atHour:()=>({
        inTimezone:()=>({create:()=>triggers.push({getHandlerFunction:()=>name})})})})})})}};
  vm.createContext(context);
  for(const file of ['AiOperations.gs','PlatformMaintenance.gs'])
    vm.runInContext(fs.readFileSync(path.join(__dirname,'..',file),'utf8'),context);
  assert.equal(context.instalarGatilhoMetricasIa_().installed,true);
  assert.equal(context.instalarGatilhoMetricasIa_().installed,false);
  assert.equal(context.instalarGatilhoComercial_().installed,true);
  assert.equal(context.instalarGatilhoComercial_().installed,false);
  assert.equal(triggers.length,2);
});
