const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function advertisingFixture() {
  const tables = {
    AD_PLANS: [{id:'weekly',name:'Impulso 7 dias',enabled:true,duration_days:'7',
      price_cents:'1999',max_active:'1',spaces:'assistant,catalog'}],
    AD_CAMPAIGNS: []
  };
  const user = {user_id:'pro',name:'Carlos Barbeiro',email:'privado@secret.com',role:'professional',status:'active'};
  let published = true;
  let active = 'true';
  const controls = {ad_sales_enabled:true,ad_serving_enabled:true,platform_whatsapp:'+5584999998888'};
  const reads = [];
  const context = {
    DB: {
      readAll: name => {reads.push(name);return (tables[name]||[]).map(row => ({...row}));},
      readColumns: name => {reads.push(name);return (tables[name]||[]).map(row => ({...row}));},
      readByKey: (name,key,value) => (tables[name]||[]).find(row=>row[key]===value)||null,
      appendRows: (name,rows) => tables[name].push(...rows)
    },
    PropertiesService:{getScriptProperties:()=>({getProperty:key=>key==='ADS_ACTIVE'?active:''})},
    Auth:{requireProfessional:()=>user},
    Users:{findById:()=>user},
    Security:{limit(){},digest:value=>value},
    CommercialPolicy:{active:()=>true,context:()=>({}),status:()=>({published,reason:published?'published':'approval_pending'}),
      eligible:()=>published},
    PlatformCommerce:{settings:()=>({instructions:'',pix_key:'',ad_frequency_per_day:2,...controls})},
    AdEvents:{stats:()=>({})},
    LockService:{getScriptLock:()=>({tryLock:()=>true,releaseLock(){}})},
    SpreadsheetApp:{flush(){}},
    Utils:{todayStr:()=> '2026-12-11',getTimezone:()=> 'America/Sao_Paulo',
      generateId:()=> 'ad_1',nowIso:()=> '2026-12-11T12:00:00Z',
      throwError(message,code){throw Object.assign(new Error(message),{code});}},
    Date,Number,String,Math,encodeURIComponent,console
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname,'..','Advertising.gs'),'utf8')+
    '\nthis.advertising = Advertising;',context);
  return {advertising:context.advertising,tables,user,setPublished:value=>{published=value;},
    setActive:value=>{active=value;},controls,reads};
}

test('simplified professional advertising returns safe commercial WhatsApp URL and compact active campaign summary', () => {
  const fixture = advertisingFixture();
  assert.equal(typeof fixture.advertising.request, 'undefined');

  let result = fixture.advertising.mine('token');
  assert.equal(result.whatsapp_configured, true);
  assert.match(result.whatsapp_url, /^https:\/\/wa\.me\/5584999998888\?text=/);
  assert.ok(decodeURIComponent(result.whatsapp_url).includes('Carlos Barbeiro'));
  assert.equal(result.whatsapp_url.includes('privado@secret.com'), false);
  assert.equal(result.whatsapp_url.includes('token'), false);
  assert.equal(result.active_campaign, null);

  // Unconfigured platform WhatsApp gracefully disables link
  fixture.controls.platform_whatsapp = '';
  result = fixture.advertising.mine('token');
  assert.equal(result.whatsapp_configured, false);
  assert.equal(result.whatsapp_url, '');

  // Active paid & approved campaign shows compact summary with end_date and days_remaining
  fixture.tables.AD_CAMPAIGNS.push({
    id:'camp_1',user_id:'pro',plan_id:'weekly',plan_name:'Impulso 7 dias',
    status:'active',payment_status:'confirmed',approval_status:'approved',
    start_date:'2026-12-11',end_date:'2026-12-17',created_at:'2026-12-11T10:00:00Z'
  });
  result = fixture.advertising.mine('token');
  assert.ok(result.active_campaign);
  assert.equal(result.active_campaign.end_date, '2026-12-17');
  assert.equal(result.active_campaign.days_remaining, 7);

  // Plan validation and boolean checks remain strict for Superadmin
  fixture.tables.AD_PLANS[0].enabled = false;
  assert.equal(fixture.advertising.plans().length, 0);
  fixture.tables.AD_PLANS[0].enabled = '';
  assert.equal(fixture.advertising.adminList({subtab:'plans'}).plans[0].configuration_error, true);
});

test('only paid, approved, dated and eligible campaigns can be served', () => {
  const fixture = advertisingFixture();
  const row = {id:'one',user_id:'pro',plan_id:'weekly',status:'active',payment_status:'confirmed',
    approval_status:'approved',start_date:'2026-12-10',end_date:'2026-12-17'};
  assert.equal(fixture.advertising.eligible(row,fixture.user,{}),true);
  for(const dates of [['',''],['2026-12-12','2026-12-11'],['2026-02-30','2026-03-02'],
    ['2026-12-01','2026-12-10'],['2026-12-11','2026-12-11']]){
    const invalid={...row,start_date:dates[0],end_date:dates[1]};
    assert.equal(fixture.advertising.eligible(invalid,fixture.user,{}),false);
  }
  assert.equal(fixture.advertising.eligible({...row,payment_status:'pending'},fixture.user,{}),false);
  assert.equal(fixture.advertising.eligible({...row,approval_status:'pending'},fixture.user,{}),false);
  fixture.setPublished(false);
  assert.equal(fixture.advertising.eligible(row,fixture.user,{}),false);
});

test('serving switch controls sponsored delivery and plan listing avoids campaign history', () => {
  const fixture = advertisingFixture();
  const row = {status:'active',payment_status:'confirmed',approval_status:'approved',
    start_date:'2026-12-10',end_date:'2026-12-17'};
  fixture.controls.ad_sales_enabled = false;
  assert.equal(fixture.advertising.eligible(row,fixture.user,{}), true);
  fixture.controls.ad_serving_enabled = false;
  assert.equal(fixture.advertising.eligible(row,fixture.user,{}), false);

  fixture.reads.length = 0;
  const result = fixture.advertising.adminList({subtab:'plans'});
  assert.equal(result.plans.length, 1);
  assert.deepEqual(fixture.reads, ['AD_PLANS']);
});
