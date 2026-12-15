const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');

test('AI usage flush survives a failed write and never appends the same batch twice',()=>{
  const values={AI_USAGE_batch:JSON.stringify({id:'batch_1',calls:2})};
  const stored=[];let fail=true;
  const properties={getProperty:key=>values[key]||null,getProperties:()=>({...values}),
    setProperty:(key,value)=>{values[key]=value;},deleteProperty:key=>{delete values[key];}};
  const lock={tryLock:()=>true,releaseLock(){}};
  const context={console,Date,PropertiesService:{getScriptProperties:()=>properties},
    LockService:{getScriptLock:()=>lock},Utils:{nowIso:()=> '2026-12-11T12:00:00Z',throwError:()=>{throw Error('BUSY');}},
    Security:{digest:()=> 'a'.repeat(64)},SpreadsheetApp:{flush:()=>{if(fail){fail=false;throw Error('flush failed');}}},
    DB:{readColumns:()=>stored.map(row=>({id:row.id})),appendRows:(_name,rows)=>stored.push(...rows)}};
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname,'..','AiOperations.gs'),'utf8')+
    '\nthis.ops=AiOperations;',context);
  assert.throws(()=>context.ops.flush_(),/flush failed/);
  assert.ok(values.AI_USAGE_batch);
  assert.equal(stored.length,1);
  assert.equal(context.ops.flush_().flushed,0);
  assert.equal(stored.length,1);
  assert.equal(values.AI_USAGE_batch,undefined);
});
