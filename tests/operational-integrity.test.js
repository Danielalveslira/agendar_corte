const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');

test('historical integrity inspection reports issues without writing data',()=>{
  const rows={USERS:[{user_id:'u1',role:'',status:'active',slug:'legacy'}],
    APPOINTMENTS:[{appointment_id:'a1',appointment_date:'2026-11-01',end_time:'10:00',status:'scheduled'}],
    AD_CAMPAIGNS:[{id:'c1',status:'active',start_date:'',end_date:''}],
    PLATFORM_CONTRACTS:[],ADMIN_OPERATIONS:[{id:'op1',status:'pending',stage:'written'}]};
  const context={Utils:{todayStr:()=> '2026-12-11',nowIso:()=> '2026-12-11T12:00:00Z'},
    DB:{readColumns:name=>rows[name],ensureInitialized(){}},
    Advertising:{validVigency:()=>false},
    PropertiesService:{getScriptProperties:()=>({getProperties:()=>({AI_USAGE_pending:'{}'})})}};
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname,'..','OperationalIntegrity.gs'),'utf8'),context);
  const result=context.diagnosticarIntegridadeOperacional_();
  assert.equal(result.mode,'read_only');
  assert.equal(result.counts.invalid_role,1);
  assert.equal(result.counts.past_open_appointment,1);
  assert.equal(result.counts.invalid_campaign_vigency,1);
  assert.equal(result.counts.pending_operation,1);
  assert.equal(result.pending_ai_batches,1);
});
