/** Verified reputation; equal weight per completed, reviewed appointment. */
const Reputation = (()=>{
  const fields=['technical','expectation','service','environment','hygiene','punctuality','value'];
  // v2: o resumo em cache deixou de carregar texto de comentários; entradas v1 (com comentários) nunca são servidas.
  const key=id=>'reputation_v2_'+id;
  function reviewAverage(review){const values=fields.map(field=>review[field]).filter(value=>value!==''&&value!==null&&value!==undefined)
    .map(Number).filter(value=>Number.isInteger(value)&&value>=1&&value<=5);
    return values.length?values.reduce((sum,value)=>sum+value,0)/values.length:null;}
  const empty=()=>({count:0,completed_count:0,average:null,average_exact:null,categories:Object.fromEntries(fields.map(f=>[f,{average:null,average_exact:null,count:0}])),
    distribution:{1:0,2:0,3:0,4:0,5:0},positive_percent:null,participation:null,services:[],trend:[]});
  /** The one rule for which reviews count: active, one per appointment, on a completed appointment of the same client, with at least one valid score. */
  function eligible(userId,reviews,byId){
    const seen=new Set(),out=[];
    for(const review of reviews){
      if(review.user_id!==userId||review.review_status!=='active'||seen.has(review.appointment_id))continue;
      const appointment=byId.get(review.appointment_id);
      if(!appointment||appointment.status!=='completed'||appointment.client_user_id!==review.client_user_id)continue;
      const valid=fields.map(field=>({field,value:Number(review[field])})).filter(x=>review[x.field]!==''&&Number.isInteger(x.value)&&x.value>=1&&x.value<=5);
      if(!valid.length)continue;
      seen.add(review.appointment_id);
      out.push({review,appointment,valid,mean:reviewAverage(review)});
    }
    return out;
  }
  function compute(userId,reviews,appointments,trendBasis){
    const result=empty(),byId=new Map(appointments.filter(a=>a.user_id===userId).map(a=>[a.appointment_id,a]));
    const sums=Object.fromEntries(fields.map(f=>[f,0])),counts=Object.fromEntries(fields.map(f=>[f,0]));
    const services=new Map(),months=new Map();let total=0,positive=0;
    const completed=appointments.filter(a=>a.user_id===userId&&a.status==='completed').length;
    result.completed_count=completed;
    for(const {review,appointment,valid,mean} of eligible(userId,reviews,byId)){
      total+=mean;result.count++;if(mean>=4)positive++;
      result.distribution[Math.min(5,Math.max(1,Math.round(mean)))]++;
      for(const item of valid){sums[item.field]+=item.value;counts[item.field]++;}
      const serviceId=appointment.service_id||'legacy',group=services.get(serviceId)||{id:serviceId,name:appointment.service_name||'Serviço',count:0,sum:0};
      group.count++;group.sum+=mean;services.set(serviceId,group);
      const month=String(trendBasis==='completion'?appointment.completed_at:review.created_at||'').slice(0,7);
      if(/^\d{4}-(0[1-9]|1[0-2])$/.test(month)){
        const trend=months.get(month)||{month,count:0,sum:0};
        trend.count++;trend.sum+=mean;months.set(month,trend);
      }
    }
    result.average_exact=result.count?total/result.count:null;
    result.average=result.count?Math.round(result.average_exact*10)/10:null;
    result.positive_percent=result.count?Math.round(positive/result.count*1000)/10:null;
    result.participation=completed?Math.round(result.count/completed*1000)/10:null;
    fields.forEach(f=>result.categories[f]={average:counts[f]?Math.round(sums[f]/counts[f]*10)/10:null,
      average_exact:counts[f]?sums[f]/counts[f]:null,count:counts[f]});
    result.services=[...services.values()].map(s=>({id:s.id,name:s.name,count:s.count,average:Math.round(s.sum/s.count*10)/10}));
    result.trend=[...months.values()].sort((a,b)=>a.month.localeCompare(b.month)).map(x=>({month:x.month,count:x.count,
      average_exact:x.sum/x.count,average:Math.round(x.sum/x.count*10)/10}));
    return result;
  }
  function summaries(ids){
    const unique=[...new Set(ids.filter(Boolean))],out={},missing=[];
    for(const id of unique){const cached=AppCache.get(key(id));if(cached)out[id]=cached;else missing.push(id);}
    if(missing.length){
      const wanted=new Set(missing),reviews=DB.readAll('REVIEWS').filter(r=>wanted.has(r.user_id));
      const appointments=DB.readColumns('APPOINTMENTS',['appointment_id','user_id','client_user_id','status','service_id','service_name']);
      for(const id of missing){out[id]=compute(id,reviews,appointments);AppCache.put(key(id),out[id],300);}
    }
    return out;
  }
  function summary(id){return summaries([id])[id]||empty();}
  function period(id,start,end){
    return periodSummaries([id],start,end)[id];
  }
  function periodSummaries(ids,start,end){
    const wanted=new Set(ids),reviews=DB.readAll('REVIEWS').filter(r=>wanted.has(r.user_id));
    const appointments=DB.readColumns('APPOINTMENTS',['appointment_id','user_id','client_user_id','status','service_id','service_name','completed_at'])
      .filter(a=>wanted.has(a.user_id)&&a.completed_at.slice(0,10)>=start&&a.completed_at.slice(0,10)<=end);
    return Object.fromEntries([...wanted].map(id=>[id,compute(id,reviews,appointments,'completion')]));
  }
  /**
   * What the public may see about a professional's reputation: aggregates only. Comment text never travels inside the
   * (cached, widely shared) summary — public comments come exclusively from Reviews.publicPage, which re-checks consent on every read.
   */
  function publicView(s){const base=s||empty();return {count:base.count,average:base.average,
    categories:Object.fromEntries(fields.map(f=>[f,{average:base.categories[f].average,count:base.categories[f].count}])),
    distribution:{...base.distribution}};}
  function invalidate(id){AppCache.remove(key(id));AppCache.bumpAnalyticsVersion(id);
    AppCache.bumpPlatformVersion(['reputation','catalog','analytics']);}
  return {summary,summaries,period,periodSummaries,invalidate,compute,eligible,empty,reviewAverage,publicView,fields};
})();
