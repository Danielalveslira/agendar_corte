/** Authenticated CEP lookup. Providers are queried sequentially. */
const AddressService = (function () {
  const PROVIDERS = [
    {name:'brasilapi',hosts:['brasilapi.com.br','www.brasilapi.com.br'],
      path:cep=>'/api/cep/v1/'+cep,url:cep=>'https://brasilapi.com.br/api/cep/v1/'+cep},
    {name:'viacep',hosts:['viacep.com.br','www.viacep.com.br'],
      path:cep=>'/ws/'+cep+'/json/',url:cep=>'https://viacep.com.br/ws/'+cep+'/json/'}
  ];
  function redirectUrl(provider,cep,location){
    const match=String(location||'').match(/^https:\/\/([^/?#]+)(\/[^?#]+)$/i);
    if(!match||match[1].includes('@')||/[?#%]/.test(location))return null;
    const host=match[1].toLowerCase().replace(/:443$/,'');
    const expected=provider.path(cep).replace(/\/$/,'');
    if(!provider.hosts.includes(host)||![expected,expected+'/'].includes(match[2]))return null;
    return 'https://'+host+match[2];
  }

  function normalize(data, provider, cep) {
    if(!data||typeof data!=='object'||Array.isArray(data))throw new Error('INVALID_RESPONSE');
    if(data.erro===true||data.erro==='true')return {found:false};
    const returned=String(data.cep||'').replace(/\D/g,'');
    const city=provider==='brasilapi'?data.city:data.localidade;
    const state=provider==='brasilapi'?data.state:data.uf;
    if(returned!==cep||!city||!Validation.isBrazilState(state))throw new Error('INVALID_RESPONSE');
    return {
      found:true,
      street:Validation.profileText(provider==='brasilapi'?data.street||'':data.logradouro||'',120,false,0),
      neighborhood:Validation.profileText(data.neighborhood||data.bairro||'',80,false,0),
      city:Validation.profileText(city,80,false,0),
      state:state
    };
  }

  function request(provider,cep) {
    const started=Date.now();
    let status=0,category='ok',size=0;
    try {
      let url=provider.url(cep);
      for(let hop=0;hop<=2;hop++){
        const response=UrlFetchApp.fetch(url,{muteHttpExceptions:true,followRedirects:false});
        status=response.getResponseCode();
        if([301,302,303,307,308].includes(status)){
          const headers=response.getHeaders?response.getHeaders():{};
          const next=redirectUrl(provider,cep,headers.Location||headers.location);
          if(!next||hop===2||next===url){category='redirect_blocked';return {kind:'unavailable'};}
          url=next;continue;
        }
        if(status===404){category='not_found';return {kind:'not_found'};}
        if(status!==200){category='http_error';return {kind:'unavailable'};}
        const raw=response.getContentText();size=raw.length;
        if(size>10000)throw new Error('INVALID_RESPONSE');
        const result=normalize(JSON.parse(raw),provider.name,cep);
        if(!result.found){category='not_found';return {kind:'not_found'};}
        return {kind:'found',result};
      }
    }catch(err) {
      category=err&&(err.message==='INVALID_RESPONSE'||err.isAppError)?'invalid_response':
        err instanceof SyntaxError?'invalid_json':
        /timed?\s*out|timeout/i.test(String(err&&err.message||''))?'timeout':'unavailable';
      return {kind:category};
    }finally {
      console.info(JSON.stringify({event:'cep_provider',provider:provider.name,http_status:status,
        category,elapsed_ms:Date.now()-started,response_chars:size}));
    }
  }

  function lookup(token,cep) {
    const user=Auth.requireProfessional(token);
    if(typeof cep!=='string'||!/^\d{8}$/.test(cep))Utils.throwError('Informe um CEP de oito dígitos.','INVALID_CEP');
    const key='cep_v2_'+cep,cached=AppCache.get(key);
    if(cached){console.info(JSON.stringify({event:'cep_cache',hit:true}));return cached;}
    console.info(JSON.stringify({event:'cep_cache',hit:false}));
    Security.limit('cep',user.user_id,10,60,1500);
    const results=[];
    for(const provider of PROVIDERS) {
      const result=request(provider,cep);
      if(result.kind==='found'){AppCache.put(key,result.result,21600);return result.result;}
      results.push(result.kind);
    }
    if(results.every(kind=>kind==='not_found')) {
      const missing={found:false};AppCache.put(key,missing,300);return missing;
    }
    if(results.includes('timeout'))Utils.throwError('Consulta de CEP excedeu o tempo. Preencha o endereço manualmente.','CEP_TIMEOUT');
    if(results.includes('invalid_response')||results.includes('invalid_json'))Utils.throwError('Resposta da consulta de CEP inválida. Preencha o endereço manualmente.','CEP_INVALID_RESPONSE');
    Utils.throwError('Consulta de CEP indisponível. Preencha o endereço manualmente.','CEP_UNAVAILABLE');
  }
  return {lookup};
})();
