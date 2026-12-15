const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');

test('commercial change updates only selected domain revisions',()=>{
  const values=new Map();
  let serial=0;
  const cache={get:key=>values.get(key)||null,put:(key,value)=>values.set(key,value),
    remove:key=>values.delete(key),removeAll:keys=>keys.forEach(key=>values.delete(key))};
  const context={CacheService:{getScriptCache:()=>cache},
    Utilities:{getUuid:()=>`revision_${++serial}`},console};
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname,'..','Cache.gs'),'utf8')+
    '\nthis.cache = AppCache;',context);
  const before=context.cache.domainVersions();
  const globalBefore=context.cache.platformVersion();
  context.cache.bumpPlatformVersion(['ad_plans','commerce']);
  const after=context.cache.domainVersions();
  assert.notEqual(after.ad_plans,before.ad_plans);
  assert.notEqual(after.commerce,before.commerce);
  assert.equal(after.catalog,before.catalog);
  assert.equal(after.campaigns,before.campaigns);
  assert.notEqual(context.cache.platformVersion(),globalBefore);
});
