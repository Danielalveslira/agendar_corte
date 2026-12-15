const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');

test('pausing sponsored serving requires an audited reason and preserves sales choice',()=>{
  const tables={SETTINGS:[],ADMIN_OPERATIONS:[],ADMIN_AUDIT:[]};
  const db={readAll:name=>(tables[name]||[]).map(row=>({...row})),
    readByKey:(name,key,value)=>(tables[name]||[]).find(row=>row[key]===value)||null,
    appendRows:(name,rows)=>tables[name].push(...rows.map(row=>({...row}))),
    updateRowByKey(name,key,value,patch){const row=this.readByKey(name,key,value);
      if(!row)return null;Object.assign(row,patch);return row;},
    getSettings:()=>({commercial_settings_v1:tables.SETTINGS[0]?.value||''})};
  const context={DB:db,AdminAuth:{requireAdmin:()=>({user_id:'admin'})},
    AdminAudit:{record:(action,actor,target,before,after,reason,result,id)=>
      tables.ADMIN_AUDIT.push({operation_id:id,reason})},
    AppCache:{bumpPlatformVersion(){}},Security:{limit(){}},
    LockService:{getScriptLock:()=>({tryLock:()=>true,releaseLock(){}})},
    SpreadsheetApp:{flush(){}},Users:{findById:()=>null},
    Validation:{sanitizeText:value=>String(value).slice(0,500),requireString:value=>String(value)},
    Utils:{todayStr:()=> '2026-12-11',getTimezone:()=> 'America/Sao_Paulo',
      nowIso:()=> '2026-12-11T12:00:00Z',
      throwError(message,code){throw Object.assign(new Error(message),{code});}},console};
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname,'..','PlatformCommerce.gs'),'utf8')+
    '\nthis.commerce = PlatformCommerce;',context);
  const base={default_amount_cents:0,default_duration_days:0,grace_days:0,warning_days:7,
    ad_attribution_days:7,ad_frequency_per_day:2,recommend_prior_weight:8,
    trial_days:7,promo_price_cents:3999,promo_months:3,promo_limit:10,
    promo_enabled:false,regular_amount_cents:null,modality:'period',
    ad_sales_enabled:false,ad_serving_enabled:true};
  context.commerce.run('token','admin','settings_00000000001','settings','',base);
  assert.equal(context.commerce.settings().ad_sales_enabled,false);
  assert.equal(context.commerce.settings().ad_serving_enabled,true);
  assert.throws(()=>context.commerce.run('token','admin','settings_00000000002','settings','',
    {...base,ad_serving_enabled:false}),error=>error.code==='INVALID_INPUT');
  context.commerce.run('token','admin','settings_00000000003','settings','',
    {...base,ad_serving_enabled:false,ad_serving_reason:'Suspensão operacional confirmada'});
  assert.equal(context.commerce.settings().ad_serving_enabled,false);
  assert.equal(tables.ADMIN_AUDIT.at(-1).reason,'Suspensão operacional confirmada');
});
