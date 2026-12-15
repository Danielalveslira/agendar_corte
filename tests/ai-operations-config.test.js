const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const crypto=require('node:crypto');

test('saved AI failure threshold is read and applied per provider circuit',()=>{
  const values=new Map();
  const revisions=[];
  const props={getProperty:key=>values.get(key)||null,
    setProperty:(key,value)=>values.set(key,value),deleteProperty:key=>values.delete(key),
    getProperties:()=>Object.fromEntries(values)};
  const context={PropertiesService:{getScriptProperties:()=>props},
    LockService:{getScriptLock:()=>({tryLock:()=>true,releaseLock(){}})},
    AdminAuth:{requireAdmin:()=>({user_id:'admin'})},
    AdminAudit:{record(){}},AppCache:{bumpPlatformVersion:domains=>revisions.push(domains)},
    Security:{digest:value=>crypto.createHash('sha256').update(String(value)).digest('hex')},
    Utils:{throwError(message,code){throw Object.assign(new Error(message),{code});}},
    Date,Number,console};
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname,'..','AiOperations.gs'),'utf8')+
    '\nthis.ai = AiOperations;',context);
  const saved=context.ai.saveConfig('account','admin',{
    failure_threshold:2,cooldown_seconds:60,permanent_seconds:900,prices:{}});
  assert.equal(saved.failure_threshold,2);
  assert.equal(context.ai.config().failure_threshold,2);
  assert.deepEqual(Array.from(revisions[0]),['ai']);
  context.ai.after('','AI_NETWORK');
  const breakerKey=()=>[...values.keys()].find(key=>key.startsWith('AI_BREAKER_V2_'));
  assert.equal(JSON.parse(values.get(breakerKey())).state,'closed');
  context.ai.after('','AI_NETWORK');
  assert.equal(JSON.parse(values.get(breakerKey())).state,'open');
  props.setProperty('PROXY_IA_MODEL','new-model');
  assert.equal(context.ai.health().state,'closed');
});
