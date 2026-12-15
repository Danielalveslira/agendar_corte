const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');

function run(responses){
  const calls=[];
  const context={console:{info(){}},Date,Auth:{requireProfessional:()=>({user_id:'pro_test'})},
    AppCache:{get:()=>null,put(){}},Security:{limit(){}},
    Validation:{isBrazilState:state=>state==='SP',profileText:value=>value},
    Utils:{throwError:(message,code)=>{const error=new Error(message);error.code=code;throw error;}},
    UrlFetchApp:{fetch:(url,options)=>{calls.push({url,options});const entry=responses.shift();
      if(!entry)throw new Error('unexpected request');return {getResponseCode:()=>entry.status,
        getHeaders:()=>({Location:entry.location}),getContentText:()=>JSON.stringify(entry.body)};}}};
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname,'..','AddressService.gs'),'utf8')+
    '\nthis.address=AddressService;',context);
  return {address:context.address,calls};
}

test('follows only the canonical HTTPS CEP endpoint on an allowed host',()=>{
  const fixture=run([{status:301,location:'https://www.brasilapi.com.br/api/cep/v1/01001000'},
    {status:200,body:{cep:'01001000',city:'São Paulo',state:'SP',street:'Praça da Sé'}}]);
  assert.equal(fixture.address.lookup('token','01001000').city,'São Paulo');
  assert.equal(fixture.calls.length,2);
  assert.equal(fixture.calls[1].url,'https://www.brasilapi.com.br/api/cep/v1/01001000');
  assert.ok(fixture.calls.every(call=>call.options.followRedirects===false));
});

test('blocks external redirects and tries the next provider',()=>{
  const fixture=run([{status:302,location:'https://attacker.example/ws/01001000/json/'},
    {status:200,body:{cep:'01001-000',localidade:'São Paulo',uf:'SP'}}]);
  assert.equal(fixture.address.lookup('token','01001000').found,true);
  assert.equal(fixture.calls.length,2);
  assert.match(fixture.calls[1].url,/^https:\/\/viacep\.com\.br\//);
});
