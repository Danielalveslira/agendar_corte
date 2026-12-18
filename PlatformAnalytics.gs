/** Global deterministic metrics. Platform receipts never include haircut payments. */
const PlatformAnalytics = (()=>{
  const cents=value=>{const number=Number(value);return Number.isSafeInteger(number)&&number>=0?number:0;};
  function period(input){
    const today=Utils.todayStr(),f=input&&typeof input==='object'?input:{};
    const start=Validation.validateDateStr(f.start||today.slice(0,7)+'-01','Início');
    const end=Validation.validateDateStr(f.end||today,'Fim');
    if(end<start||Date.parse(end+'T00:00:00Z')-Date.parse(start+'T00:00:00Z')>366*86400000)
      Utils.throwError('Período inválido ou maior que um ano.','INVALID_INPUT');
    return {start,end};
  }
  /** Conta de cliente para MÉTRICAS de base de contas: exclui a conta exclusivamente administrativa (superadmin que não é profissional). Agendamentos feitos como cliente continuam contando (vêm da tabela de atendimentos). */
  const isCustomerAccount=user=>!!user&&user.role==='client'&&user.platform_role!=='superadmin';
  function calculate(range){
    const users=DB.readAll('USERS'),professionals=users.filter(u=>u.role==='professional'),context=CommercialPolicy.context(users,true);
    const contracts=DB.readAll('PLATFORM_CONTRACTS'),payments=DB.readAll('PLATFORM_PAYMENTS');
    const appointments=DB.readColumns('APPOINTMENTS',['user_id','client_user_id','appointment_date','status','created_at','ad_campaign_id']);
    const inPeriod=date=>date>=range.start&&date<=range.end;
    const customerNew=users.filter(u=>isCustomerAccount(u)&&inPeriod(u.created_at.slice(0,10))).length;
    const professionalNew=professionals.filter(u=>inPeriod(u.created_at.slice(0,10))).length;
    const received=payments.filter(p=>p.kind==='receipt'&&inPeriod(p.paid_date));
    const reversed=payments.filter(p=>p.kind==='reversal'&&inPeriod(p.paid_date));
    const receivedCents=received.reduce((sum,p)=>sum+cents(p.amount_cents),0);
    const reversedCents=reversed.reduce((sum,p)=>sum+cents(p.amount_cents),0);
    const receiptIds=new Set(payments.filter(p=>p.kind==='receipt').map(p=>p.id));
    const reversedReceiptIds=new Set(payments.filter(p=>p.kind==='reversal').map(p=>p.related_payment_id));
    // A suspended contract preserves historical conversion; a reversed receipt does not.
    const validPaid=contracts.filter(c=>c.kind==='paid'&&c.payment_id&&receiptIds.has(c.payment_id)&&
      !reversedReceiptIds.has(c.payment_id)&&c.status!=='reversed');
    const paidIds=new Set(validPaid.map(c=>c.user_id));
    const renewedIds=new Set();
    const paidCounts=new Map();validPaid.forEach(c=>paidCounts.set(c.user_id,(paidCounts.get(c.user_id)||0)+1));
    paidCounts.forEach((count,id)=>{if(count>=2)renewedIds.add(id);});
    const approvals=professionals.filter(u=>u.approval_status==='approved');
    const approvalDays=approvals.map(u=>(Date.parse(u.approval_at)-Date.parse(u.created_at))/86400000).filter(Number.isFinite);
    const inAppointments=appointments.filter(a=>inPeriod(a.appointment_date));
    const activity=new Map();inAppointments.forEach(a=>activity.set(a.user_id,(activity.get(a.user_id)||0)+1));
    const byName=new Map(professionals.map(u=>[u.user_id,u.name]));
    const top=[...activity].sort((a,b)=>b[1]-a[1]).slice(0,10).map(([id,count])=>({name:byName.get(id)||'Conta removida',count}));
    const low=professionals.filter(u=>u.status==='active'&&u.approval_status==='approved'&&(activity.get(u.user_id)||0)<=1)
      .slice(0,20).map(u=>({name:u.name,count:activity.get(u.user_id)||0}));
    const geography=new Map();professionals.forEach(u=>{const key=[u.city,u.state].filter(Boolean).join(' / ')||'Não informado';geography.set(key,(geography.get(key)||0)+1);});
    const clientUsers=users.filter(u=>isCustomerAccount(u));
    const clientGeo=new Map();clientUsers.forEach(u=>{const key=[u.city,u.state].filter(Boolean).join(' / ')||'Não informado';clientGeo.set(key,(clientGeo.get(key)||0)+1);});
    const ageDefs=[
      {key:'under_18',label:'Até 17 anos',match:a=>a!==null&&a<18},
      {key:'18_24',label:'18 a 24 anos',match:a=>a!==null&&a>=18&&a<=24},
      {key:'25_34',label:'25 a 34 anos',match:a=>a!==null&&a>=25&&a<=34},
      {key:'35_44',label:'35 a 44 anos',match:a=>a!==null&&a>=35&&a<=44},
      {key:'45_59',label:'45 a 59 anos',match:a=>a!==null&&a>=45&&a<=59},
      {key:'60_plus',label:'60+ anos',match:a=>a!==null&&a>=60},
      {key:'uninformed',label:'Não informado',match:a=>a===null}
    ];
    const ageBrackets=ageDefs.map(d=>({key:d.key,label:d.label,clients:0,professionals:0,total:0}));
    users.forEach(u=>{
      if(!isCustomerAccount(u)&&u.role!=='professional')return;
      const age=typeof Utils.calculateAge==='function'?Utils.calculateAge(u.birth_date,range.end):null;
      const idx=ageDefs.findIndex(d=>d.match(age));
      const bucket=ageBrackets[idx>=0?idx:ageBrackets.length-1];
      if(u.role==='professional')bucket.professionals++;else bucket.clients++;
      bucket.total++;
    });
    const monthly=new Map();
    function month(key){if(!monthly.has(key))monthly.set(key,{month:key,clients:0,professionals:0,received_cents:0,
      reversed_cents:0,subscription_cents:0,advertising_cents:0,bookings:0});return monthly.get(key);}
    users.filter(u=>inPeriod(u.created_at.slice(0,10))).forEach(u=>{const item=month(u.created_at.slice(0,7));if(isCustomerAccount(u))item.clients++;if(u.role==='professional')item.professionals++;});
    received.forEach(p=>{const m=month(p.paid_date.slice(0,7));m.received_cents+=cents(p.amount_cents);
      m[p.product_type==='advertising'?'advertising_cents':'subscription_cents']+=cents(p.amount_cents);});
    reversed.forEach(p=>{const m=month(p.paid_date.slice(0,7));m.reversed_cents+=cents(p.amount_cents);
      m[p.product_type==='advertising'?'advertising_cents':'subscription_cents']-=cents(p.amount_cents);});
    appointments.filter(a=>inPeriod(a.created_at.slice(0,10))).forEach(a=>month(a.created_at.slice(0,7)).bookings++);
    const snapshots=DB.readAll('PLATFORM_SNAPSHOTS').filter(row=>inPeriod(row.date)).sort((a,b)=>a.date.localeCompare(b.date));
    const reputations=Reputation.periodSummaries(professionals.map(user=>user.user_id),range.start,range.end);
    const reviewCount=professionals.reduce((sum,user)=>sum+(reputations[user.user_id]?.count||0),0);
    const reviewEligible=professionals.reduce((sum,user)=>sum+(reputations[user.user_id]?.completed_count||0),0);
    const reviewSum=professionals.reduce((sum,user)=>sum+(reputations[user.user_id]?.average_exact||0)*(reputations[user.user_id]?.count||0),0);
    const categoryNames=['technical','expectation','service','environment','hygiene','punctuality','value'];
    const reviewCategories=categoryNames.map(name=>{const count=professionals.reduce((sum,user)=>sum+(reputations[user.user_id]?.categories[name]?.count||0),0);
      const total=professionals.reduce((sum,user)=>sum+(reputations[user.user_id]?.categories[name]?.average_exact||0)*(reputations[user.user_id]?.categories[name]?.count||0),0);
      return {name,count,average:count?Math.round(total/count*10)/10:null};});
    const campaigns=DB.readAll('AD_CAMPAIGNS'),adReceipts=received.filter(p=>p.product_type==='advertising');
    const adReversals=reversed.filter(p=>p.product_type==='advertising');
    const adCampaignIds=new Set(campaigns.map(c=>c.id)),attributed=appointments.filter(a=>adCampaignIds.has(a.ad_campaign_id));
    const adById=new Map(campaigns.map(c=>[c.id,c])),adByPlan=new Map();
    adReceipts.concat(adReversals).forEach(payment=>{const campaign=adById.get(payment.product_id);if(!campaign)return;
      const group=adByPlan.get(campaign.plan_id)||{plan:campaign.plan_name,received_cents:0,net_cents:0,count:0};
      const amount=cents(payment.amount_cents);if(payment.kind==='receipt'){group.received_cents+=amount;group.net_cents+=amount;group.count++;}
      else group.net_cents-=amount;adByPlan.set(campaign.plan_id,group);});
    const exposureCounts=AdEvents.periodCounts(range.start,range.end),totalExposure=Object.values(exposureCounts).reduce((sum,n)=>sum+n,0);
    const campaignCounts=new Map();campaigns.forEach(c=>campaignCounts.set(c.user_id,(campaignCounts.get(c.user_id)||0)+1));
    const currentMonthKey=context.today.slice(0,7);
    const currentMonthPayments=payments.filter(p=>String(p.paid_date||'').slice(0,7)===currentMonthKey);
    const currentMonthNetCents=currentMonthPayments.reduce((sum,p)=>sum+(p.kind==='reversal'?-1:p.kind==='receipt'?1:0)*cents(p.amount_cents),0);
    const warningDays=typeof PlatformCommerce!=='undefined'&&typeof PlatformCommerce.settings==='function'?PlatformCommerce.settings().warning_days:7;
    const expiringCutoff=Utils.addDays(context.today,warningDays);
    const expiringSoonCount=contracts.filter(c=>['confirmed','exempt','trial'].includes(c.status)&&c.end_date&&c.end_date>=context.today&&c.end_date<=expiringCutoff).length;
    const pendingApprovalsCount=professionals.filter(u=>['pending','resubmitted'].includes(u.approval_status)).length;
    const publishedCount=professionals.filter(u=>CommercialPolicy.eligible(u,context)).length;
    const payingCount=professionals.filter(u=>CommercialPolicy.financial(u,context)==='confirmed').length;
    const adNetCents=adReceipts.reduce((sum,p)=>sum+cents(p.amount_cents),0)-adReversals.reduce((sum,p)=>sum+cents(p.amount_cents),0);
    let aiTotals={calls:0,tokens:0,estimated_cost_cents:0,unpriced_calls:0};
    try{
      if(typeof AiOperations!=='undefined'&&typeof AiOperations.summary==='function'){
        const aiSum=AiOperations.summary(range.start,range.end);
        const t=aiSum&&aiSum.totals?aiSum.totals:{};
        aiTotals={
          calls:Number(t.calls||0),
          tokens:Number(t.input_tokens||0)+Number(t.output_tokens||0),
          estimated_cost_cents:Math.round(Number(t.cost_microcents||0)/1000000),
          unpriced_calls:Number(t.unknown_cost||0)
        };
      }
    }catch(_){}
    return {period:range,generated_at:Utils.nowIso(),
      executive:{
        monthly_revenue_cents:currentMonthNetCents,
        period_revenue_cents:receivedCents-reversedCents,
        paying_professionals:payingCount,
        published_professionals:publishedCount,
        pending_approvals:pendingApprovalsCount,
        expiring_soon:expiringSoonCount,
        advertising_revenue_cents:adNetCents,
        ai_calls:aiTotals.calls,
        ai_tokens:aiTotals.tokens,
        ai_estimated_cost_cents:aiTotals.estimated_cost_cents,
        ai_unpriced_calls:aiTotals.unpriced_calls
      },
      coverage:{published_history_from:snapshots[0]?.date||null,
      activity_basis:'agendamentos, não logins'},
      growth:{new_clients:customerNew,new_professionals:professionalNew,total_clients:users.filter(u=>isCustomerAccount(u)).length,
        total_professionals:professionals.length,published:professionals.filter(u=>CommercialPolicy.eligible(u,context)).length,
        conversion_rate:professionals.length?paidIds.size/professionals.length:null,
        conversion_basis:'Primeiro pagamento confirmado sem estorno; suspensão posterior preserva a conversão histórica.',
        average_approval_days:approvalDays.length?approvalDays.reduce((sum,n)=>sum+n,0)/approvalDays.length:null,
        renewal_rate:paidIds.size?renewedIds.size/paidIds.size:null,
        active_trials:professionals.filter(u=>CommercialPolicy.financial(u,context)==='trial').length,
        exempt_professionals:professionals.filter(u=>CommercialPolicy.financial(u,context)==='exempt').length,
        suspended_contracts:contracts.filter(c=>c.status==='suspended').length,
        reversed_contracts:contracts.filter(c=>c.status==='reversed').length,
        expired_contracts:contracts.filter(c=>c.end_date&&c.end_date<context.today&&['confirmed','trial','exempt'].includes(c.status)).length},
      finance:{received_cents:receivedCents,reversed_cents:reversedCents,net_cents:receivedCents-reversedCents,
        subscription_net_cents:received.filter(p=>p.product_type!=='advertising').reduce((sum,p)=>sum+cents(p.amount_cents),0)-
          reversed.filter(p=>p.product_type!=='advertising').reduce((sum,p)=>sum+cents(p.amount_cents),0),
        receipt_count:received.length,reversal_count:reversed.length,
        paying_professionals:professionals.filter(u=>CommercialPolicy.financial(u,context)==='confirmed').length,
        average_ticket_cents:received.length?Math.round(receivedCents/received.length):null,
        recurring_received_cents:received.filter(p=>contracts.some(c=>c.payment_id===p.id&&c.modality==='recurring'))
          .reduce((sum,p)=>sum+cents(p.amount_cents),0)},
      operations:{bookings:appointments.filter(a=>inPeriod(a.created_at.slice(0,10))).length,
        completed:inAppointments.filter(a=>a.status==='completed').length,
        cancelled:inAppointments.filter(a=>a.status==='cancelled').length,
        no_show:inAppointments.filter(a=>a.status==='no_show').length,
        top_professionals:top,low_activity:low,geography:[...geography].sort((a,b)=>b[1]-a[1]).map(([place,count])=>({place,count}))},
      demographics:{
        age_brackets:ageBrackets,
        client_geography:[...clientGeo].sort((a,b)=>b[1]-a[1]).slice(0,15).map(([place,count])=>({place,count})),
        professional_geography:[...geography].sort((a,b)=>b[1]-a[1]).slice(0,15).map(([place,count])=>({place,count}))
      },
      reputation:{average:reviewCount?Math.round(reviewSum/reviewCount*10)/10:null,count:reviewCount,
        participation_percent:reviewEligible?Math.round(reviewCount/reviewEligible*1000)/10:null,
        reported_comments:DB.readAll('REVIEWS').filter(row=>row.comment_status==='reported').length,
        categories:reviewCategories,
        top:professionals.map(user=>({name:user.name,count:reputations[user.user_id]?.count||0,average:reputations[user.user_id]?.average??null}))
          .filter(row=>row.count>=5).sort((a,b)=>b.average-a.average||b.count-a.count).slice(0,10)},
      advertising:{active:campaigns.filter(c=>Advertising.eligible(c,professionals.find(p=>p.user_id===c.user_id),context)).length,
        pending:campaigns.filter(c=>['payment_pending','approval_pending'].includes(c.status)).length,
        advertisers:new Set(campaigns.map(c=>c.user_id)).size,
        received_cents:adReceipts.reduce((sum,p)=>sum+cents(p.amount_cents),0),
        net_cents:adReceipts.reduce((sum,p)=>sum+cents(p.amount_cents),0)-adReversals.reduce((sum,p)=>sum+cents(p.amount_cents),0),
        attributed_bookings:attributed.filter(a=>inPeriod(a.created_at.slice(0,10))).length,
        impressions:totalExposure,by_plan:[...adByPlan.values()],
        largest_exposure_share:totalExposure?Math.max(...Object.values(exposureCounts))/totalExposure:null,
        renewal_rate:campaignCounts.size?[...campaignCounts.values()].filter(n=>n>=2).length/campaignCounts.size:null},
      monthly:[...monthly.values()].sort((a,b)=>a.month.localeCompare(b.month)),
      published_history:snapshots.map(row=>({date:row.date,published:Number(row.published)||0,paying:Number(row.paying)||0}))};
  }
  function get(input){
    const range=period(input),key='platform_analytics_'+Security.digest(JSON.stringify(range)+'|'+Utils.todayStr()+'|'+AppCache.domainVersion('analytics')).slice(0,40);
    const cached=AppCache.get(key);if(cached)return cached;
    const result=DB.withReadMemo(()=>calculate(range));AppCache.put(key,result,120);return result;
  }
  function captureDaily_(){
    DB.ensureInitialized();const date=Utils.todayStr(),id='platform_'+date;
    const summary=PlatformAdmin.overview(true);
    const lock=LockService.getScriptLock();if(!lock.tryLock(10000))return;
    try {
      const row={id,date,clients:String(summary.clients),professionals:String(summary.professionals),published:String(summary.published),
        paying:String(summary.paying),pending:String(summary.pending_approvals),expired:String(summary.expired),created_at:Utils.nowIso()};
      if(!DB.updateRowByKey('PLATFORM_SNAPSHOTS','id',id,row))DB.appendRows('PLATFORM_SNAPSHOTS',[row]);
      SpreadsheetApp.flush();
    }finally{lock.releaseLock();}
  }
  return {get,captureDaily_};
})();
