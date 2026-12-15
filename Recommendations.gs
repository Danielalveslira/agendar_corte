/** Eligible candidates and documented Bayesian ordering for the assistant. */
const Recommendations = (()=>{
  function settings(){
    let saved={};try{saved=JSON.parse(DB.getSettings().commercial_settings_v1||'{}');}catch(_){}
    const prior=Number(saved.recommend_prior_weight);
    return {prior_weight:Number.isInteger(prior)&&prior>=1&&prior<=100?prior:8};
  }
  const norm=v=>String(v||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
  const GENERIC_WORDS=new Set(['corte','cortes','cabelo','cabelos','servico','servicos','tratamento','tratamentos','estilo','para','quero','fazer','marcar','agendar',
    'feminino','feminina','femininos','masculino','masculina','masculinos','infantil','mulher','homem','crianca','unissex']);
  function specificTerms(text){return norm(text).split(/[^a-z0-9]+/).filter(word=>word.length>=4&&!GENERIC_WORDS.has(word));}
  const readCols_=(sheet,cols)=>typeof DB.readColumns==='function'?DB.readColumns(sheet,cols):DB.readAll(sheet);
  function rank(members,request){
    const f=request||{},ctx=CommercialPolicy.context(members),eligible=members.filter(u=>CommercialPolicy.eligible(u,ctx)&&
      (!f.preferred_user_id||u.user_id===f.preferred_user_id));
    const names=new Set(eligible.map(u=>u.user_id)),allServices=readCols_('SERVICES',['id','user_id','name','enabled','price','archived','category_id','audience']).filter(s=>names.has(s.user_id)&&s.enabled==='true'&&s.archived!=='true');
    const reputation=Reputation.summaries(eligible.map(u=>u.user_id));
    const reviewed=eligible.map(u=>reputation[u.user_id]).filter(r=>r&&r.count);
    const total=reviewed.reduce((sum,r)=>sum+r.average_exact*r.count,0),count=reviewed.reduce((sum,r)=>sum+r.count,0);
    const global=count?total/count:null,prior=settings().prior_weight;
    const audience=f.audience||ServiceAudience.requested(f.service);
    const categoryNames=audience?new Map(readCols_('SERVICE_CATEGORIES',['id','name']).map(c=>[c.id,c.name])):new Map();
    const serviceTerms=specificTerms(f.service),specialty=String(f.specialty||'').trim().toLowerCase();
    const maxCents=f.max_price_cents===undefined||f.max_price_cents===null?null:Number(f.max_price_cents);
    if(maxCents!==null&&(!Number.isSafeInteger(maxCents)||maxCents<0))Utils.throwError('Preço inválido.','INVALID_INPUT');
    const date=f.date?Validation.validateDateStr(f.date,'Data'):'';
    const time=f.time?Validation.validateTimeStr(f.time,'Horário',false):'';
    const normLoc=v=>String(v||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().trim();
    const viewerState=String(f.viewer_state||'').trim().toUpperCase();
    const viewerCity=normLoc(f.viewer_city);
    const candidates=[];
    for(const user of eligible){
      const services=allServices.filter(s=>s.user_id===user.user_id);
      const byName=services.filter(s=>serviceTerms.every(term=>norm(s.name).includes(term)));
      const withAudience=byName.map(s=>({s,aud:audience?ServiceAudience.effective(s,categoryNames.get(s.category_id)).value:''}));
      // A different explicit audience is incompatible; unspecified audience stays possible but unconfirmed.
      const matched=withAudience.filter(item=>!audience||!item.aud||ServiceAudience.matches(item.aud,audience)).map(item=>item.s);
      const audienceConfirmed=!audience||withAudience.some(item=>item.aud&&ServiceAudience.matches(item.aud,audience));
      if(!matched.length||specialty&&!String(user.specialty||'').toLowerCase().includes(specialty))continue;
      const priced=matched.filter(s=>maxCents===null||s.price!==''&&s.price!=null&&Math.round(Number(s.price)*100)<=maxCents);
      if(!priced.length)continue;
      let available=null;
      if(date){available=false;for(const service of priced){const day=Availability.computeDayTimeline(user.user_id,date,false,service.id);
        if(day.slots.some(slot=>slot.status==='available'&&(!time||slot.time===time))){available=true;break;}}
        if(!available)continue;}
      const rep=reputation[user.user_id]||Reputation.empty();
      const estimate=global===null?null:(rep.count*rep.average_exact+prior*global)/(rep.count+prior);
      const serviceRatings=rep.services.filter(s=>priced.some(p=>p.id===s.id));
      const proState=String(user.state||'').trim().toUpperCase(),proCity=normLoc(user.city);
      const locBoost=viewerState&&proState===viewerState?(viewerCity&&proCity===viewerCity?2:1):0;
      candidates.push({user_id:user.user_id,slug:user.slug,name:user.name,specialty:user.specialty||'',
        services:priced.map(s=>({id:s.id,name:s.name,price:s.price===''?null:Number(s.price)})),
        rating:rep.average,review_count:rep.count,service_ratings:serviceRatings,
        category_rating:f.rating_category?rep.categories[f.rating_category]?.average??null:null,
        category_review_count:f.rating_category?rep.categories[f.rating_category]?.count||0:0,
        bayesian_score:estimate,available,date:date||null,audience_confirmed:audienceConfirmed,_locBoost:locBoost});
    }
    const compareName=(a,b)=>(b._locBoost-a._locBoost)||a.name.localeCompare(b.name,'pt-BR');
    if(f.order==='rating'&&f.rating_category)candidates.sort((a,b)=>(b.category_rating??-1)-(a.category_rating??-1)||
      b.category_review_count-a.category_review_count||compareName(a,b));
    else if(f.order==='rating')candidates.sort((a,b)=>(b.rating??-1)-(a.rating??-1)||b.review_count-a.review_count||compareName(a,b));
    else if(f.order==='price'){const cheapest=c=>{const prices=c.services.map(x=>x.price).filter(p=>p!==null);return prices.length?Math.min(...prices):Infinity;};
      candidates.sort((a,b)=>cheapest(a)-cheapest(b)||(b.bayesian_score??-1)-(a.bayesian_score??-1)||compareName(a,b));}
    else candidates.sort((a,b)=>(b.bayesian_score??-1)-(a.bayesian_score??-1)||b.review_count-a.review_count||compareName(a,b));
    if(!f.order&&candidates.length>2){
      const fresh=candidates.findIndex((candidate,index)=>index>=3&&candidate.review_count===0);
      if(fresh>=0){const newcomer=candidates.splice(fresh,1)[0];candidates.splice(2,0,newcomer);}
    }
    if(audience)candidates.sort((a,b)=>Number(b.audience_confirmed)-Number(a.audience_confirmed));
    const cleanCandidates=candidates.slice(0,10).map(({_locBoost,...rest})=>rest);
    return {candidates:cleanCandidates,global_reference:global,prior_weight:prior,
      note:'A estimativa bayesiana serve apenas para ordenação; rating é a média real. Disponibilidade só é afirmada quando date foi verificada.'};
  }
  function fromMessage(message,members){
    const text=String(message||'').toLowerCase(),price=text.match(/(?:até|ate|no máximo|no maximo)\s*(?:r\$\s*)?(\d{1,6})(?:[,.](\d{1,2}))?/);
    const max_price_cents=price?Number(price[1])*100+Number((price[2]||'').padEnd(2,'0')):undefined;
    const memberIds=new Set(members.map(u=>u.user_id));
    const services=readCols_('SERVICES',['user_id','name','enabled','archived']).filter(s=>memberIds.has(s.user_id)&&s.enabled==='true'&&s.archived!=='true');
    const match=services.filter(s=>s.name&&text.includes(String(s.name).toLowerCase()))
      .sort((a,b)=>String(b.name).length-String(a.name).length)[0];
    const textTerms=new Set(specificTerms(text));
    const keyword=match?'':services.flatMap(s=>specificTerms(s.name))
      .filter(word=>textTerms.has(word)).sort((a,b)=>b.length-a.length)[0];
    const normalized=value=>String(value||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
    const prompt=normalized(message);
    const mentioned=members.filter(user=>{const name=normalized(user.name).trim();return name.length>=5&&prompt.includes(name);});
    const categories=[[/atendimento/,'service'],[/pontualidade/,'punctuality'],[/higiene|limpeza/,'hygiene'],
      [/ambiente/,'environment'],[/qualidade|corte/,'technical'],[/custo.beneficio/,'value'],[/expectativa|resultado/,'expectation']];
    const category=/melhor|maior nota|mais bem avalia/.test(prompt)?categories.find(([pattern])=>pattern.test(prompt))?.[1]||'':'';
    return {max_price_cents,audience:ServiceAudience.requested(message),service:match?match.name:keyword||'',preferred_user_id:mentioned.length===1?mentioned[0].user_id:'',
      rating_category:category};
  }
  /** What the model needs to speak about candidates; internal ids, raw scores and long notes stay on the server. */
  function forModel(result){
    const trimmed=candidate=>{
      const item={name:candidate.name,rating:candidate.rating,review_count:candidate.review_count,
        services:candidate.services.map(s=>({name:s.name,price:s.price})),audience_confirmed:candidate.audience_confirmed};
      if(candidate.specialty)item.specialty=candidate.specialty;
      if(candidate.available!==null&&candidate.available!==undefined)item.available=candidate.available;
      if(candidate.category_rating!==null&&candidate.category_rating!==undefined)item.category_rating=candidate.category_rating;
      return item;
    };
    return {candidates:result.candidates.map(trimmed)};
  }
  return {rank,settings,fromMessage,forModel};
})();
