const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');

test('reading a late spreadsheet column does not fetch preceding columns',()=>{
  const calls=[];
  const sheet={getLastRow:()=>2,getRange:(row,column,count,width)=>{
    calls.push({row,column,count,width});
    return {getValues:()=>[['campaign_1']]};
  }};
  const context={SpreadsheetApp:{getActiveSpreadsheet:()=>({getSheetByName:()=>sheet})},
    Utils:{getTimezone:()=> 'America/Sao_Paulo'},console};
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname,'..','Database.gs'),'utf8')+
    '\nthis.db = DB;',context);
  const result=context.db.readColumns('APPOINTMENTS',['ad_campaign_id']);
  assert.equal(result[0].ad_campaign_id,'campaign_1');
  assert.equal(calls.length,1);
  assert.equal(calls[0].width,1);
  assert.ok(calls[0].column>1);
});

test('an empty account role is preserved and never promoted during reads',()=>{
  const columns=new Array(14).fill('');columns[0]='usr_legacy';
  const sheet={getLastRow:()=>2,getDataRange:()=>({getValues:()=>[
    ['user_id','role'],['usr_legacy','']]}),
    getRange:(_row,column,_count,width)=>({getValues:()=>[columns.slice(column-1,column-1+width)]})};
  const context={SpreadsheetApp:{getActiveSpreadsheet:()=>({getSheetByName:()=>sheet})},
    Utils:{getTimezone:()=> 'America/Sao_Paulo'},console};
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname,'..','Database.gs'),'utf8')+
    '\nthis.db = DB;',context);
  assert.equal(context.db.readAll('USERS')[0].role,'');
  assert.equal(context.db.readByKey('USERS','user_id','usr_legacy').role,'');
  assert.equal(context.db.readColumns('USERS',['role'])[0].role,'');
});

test('a missing spreadsheet configuration never creates a new database',()=>{
  let created=false;
  const context={SpreadsheetApp:{getActiveSpreadsheet:()=>null,create:()=>{created=true;}},
    PropertiesService:{getScriptProperties:()=>({getProperty:()=>null})},
    Utils:{throwError:(message,code)=>{const error=new Error(message);error.code=code;throw error;}},console};
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname,'..','Database.gs'),'utf8')+'\nthis.db=DB;',context);
  assert.throws(()=>context.db.getSpreadsheet(),error=>error.code==='DATABASE_NOT_CONFIGURED');
  assert.equal(created,false);
});

test('repeated column reads inside one read memo hit the sheet once and are dropped by any write',()=>{
  let reads=0,writes=0,rows=[['u1','Ana'],['u2','Bia']];
  const sheet={getLastRow:()=>rows.length+1,getMaxRows:()=>100,getMaxColumns:()=>60,insertRowsAfter(){},insertColumnsAfter(){},
    getRange:(row,column,count,width)=>({getValues:()=>{reads++;return rows.map(r=>r.slice(column-1,column-1+width));},
      setNumberFormat(){},setValues:values=>{writes++;rows=rows.concat(values.map(v=>v.slice(0,2)));}})};
  const context={SpreadsheetApp:{getActiveSpreadsheet:()=>({getSheetByName:()=>sheet}),flush(){}},
    AppCache:{remove(){},keys:{settings:()=>'s'}},Utils:{getTimezone:()=> 'America/Sao_Paulo'},console};
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname,'..','Database.gs'),'utf8')+'\nthis.db = DB;',context);
  const db=context.db;
  // Outside a memo every call reads the sheet (behavior unchanged).
  db.readColumns('USERS',['user_id']);db.readColumns('USERS',['user_id']);
  assert.equal(reads,2);
  reads=0;
  db.withReadMemo(()=>{
    for(let i=0;i<5;i++)db.readColumns('USERS',['user_id']);
    assert.equal(reads,1,'five identical column reads cost one sheet read');
    db.readColumns('USERS',['user_id','name']);
    assert.equal(reads,2,'a different column set is a different memo entry');
    // Callers may mutate their copy without corrupting the memo.
    const mutated=db.readColumns('USERS',['user_id']);mutated[0].user_id='changed';
    assert.equal(db.readColumns('USERS',['user_id'])[0].user_id,'u1');
    assert.equal(reads,2);
  });
  reads=0;
  db.withReadMemo(()=>{
    db.readColumns('USERS',['user_id']);
    assert.equal(reads,1);
    db.appendRows('USERS',[{user_id:'u3',name:'Caio'}]);
    const after=db.readColumns('USERS',['user_id']);
    assert.equal(after.length,3,'a write invalidates the memoized columns');
  });
});
