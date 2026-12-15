const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');

test('a valid password cannot create a session for an account with no role',()=>{
  const user={user_id:'usr_test',role:'',status:'active',password_hash:'pbkdf2-sha256$test'};
  const context={console,Validation:{validateEmail:value=>value},
    Users:{findByEmail:()=>user},Password:{verify:()=>true},
    Security:{loginIdentityBlocked:()=>false,limit(){}},
    Utils:{throwError:(message,code)=>{const error=new Error(message);error.code=code;throw error;}}};
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname,'..','Auth.gs'),'utf8')+'\nthis.auth=Auth;',context);
  assert.throws(()=>context.auth.login({email:'test@example.com',password:'valid'}),
    error=>error.code==='ACCOUNT_INVALID');
});

function authWith(overrides){
  const calls={verify:[],limit:[],failures:0};
  const context={console,Validation:{validateEmail:value=>value},
    Users:{findByEmail:()=>null},
    Password:{verify:(password,stored)=>{calls.verify.push(stored);return false;}},
    Security:{loginIdentityBlocked:()=>false,loginFlooded:()=>false,limit:(...args)=>calls.limit.push(args),noteLoginFailure:()=>{calls.failures++;}},
    Utils:{throwError:(message,code)=>{const error=new Error(message);error.code=code;throw error;}},...overrides};
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname,'..','Auth.gs'),'utf8')+'\nthis.auth=Auth;',context);
  return {auth:context.auth,calls};
}

test('an unknown e-mail runs the same password derivation as a known one and answers identically',()=>{
  const unknown=authWith({});
  assert.throws(()=>unknown.auth.login({email:'nobody@example.com',password:'x'}),error=>error.code==='INVALID_CREDENTIALS');
  assert.equal(unknown.calls.verify.length,1,'password verification is not skipped for unknown accounts');
  assert.match(unknown.calls.verify[0],/^pbkdf2-sha256\$600000\$[0-9a-f]{32}\$[0-9a-f]{64}$/);

  const known=authWith({Users:{findByEmail:()=>({user_id:'u1',role:'client',status:'active',password_hash:'pbkdf2-sha256$600000$'+'a'.repeat(32)+'$'+'b'.repeat(64)})}});
  assert.throws(()=>known.auth.login({email:'ana@example.com',password:'x'}),error=>error.code==='INVALID_CREDENTIALS');
  assert.equal(known.calls.verify.length,1);
  assert.equal(known.calls.failures,1);
});

test('successful logins are rate limited per account',()=>{
  const hash='pbkdf2-sha256$600000$'+'a'.repeat(32)+'$'+'b'.repeat(64);
  const run=authWith({Users:{findByEmail:()=>({user_id:'u1',role:'',status:'active',password_hash:hash})},
    Password:{verify:()=>true}});
  assert.throws(()=>run.auth.login({email:'ana@example.com',password:'x'}),error=>error.code==='ACCOUNT_INVALID');
  assert.deepEqual(JSON.stringify(run.calls.limit.find(call=>call[0]==='login_ok')),JSON.stringify(['login_ok','u1',30,3600]));
});
