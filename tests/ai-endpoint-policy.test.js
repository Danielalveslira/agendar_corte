const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');

test('authorized OpenAI-compatible subpaths work without accepting arbitrary destinations',()=>{
  const context={console};vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname,'..','AiAssistent.gs'),'utf8')+
    '\nthis.ai = AiAssistant;',context);
  const validate=context.ai.validateEndpoint;
  assert.equal(validate('https://generativelanguage.googleapis.com/v1beta/openai/chat/completions','').host,
    'generativelanguage.googleapis.com');
  assert.equal(validate('https://gateway.example.org/team/v1/chat/completions','gateway.example.org').host,
    'gateway.example.org');
  for(const url of ['http://api.openai.com/v1/chat/completions',
    'https://localhost/v1/chat/completions','https://192.168.0.1/v1/chat/completions',
    'https://attacker.example.org/v1/chat/completions',
    'https://key@api.openai.com/v1/chat/completions',
    'https://api.openai.com:8443/v1/chat/completions',
    'https://api.openai.com/v1/chat/completions?forward=1',
    'https://api.openai.com/v1/../chat/completions']){
    assert.throws(()=>validate(url,''),/AI_CONFIG/,url);
  }
});
