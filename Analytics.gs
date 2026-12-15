/** Read-only business metrics. All money is calculated in integer BRL cents from confirmed receipts.
 *  Definições (as mesmas exibidas na tela, em Analytic.html):
 *   - Valor recebido = soma dos recebimentos confirmados com data de recebimento dentro do período (nunca agendamentos futuros);
 *   - Atendimentos concluídos = atendimentos com status concluído e data dentro do período;
 *   - Ticket médio = valor recebido ÷ número de recebimentos (nulo sem recebimentos);
 *   - Avaliação média = média das avaliações dos atendimentos concluídos no período (nula, nunca zero, sem avaliações).
 *  Períodos aceitos: hoje, 7 dias, este mês, mês anterior e personalizado (até 366 dias). */
const Analytics = (() => {
  const DAY=86400000;
  const utc=d=>Date.parse(d+'T00:00:00Z');
  const iso=d=>d.toISOString().slice(0,10);
  const add=(d,n)=>iso(new Date(utc(d)+n*DAY));
  const days=(a,b)=>Math.round((utc(b)-utc(a))/DAY)+1;
  const month=(d,n)=>{const x=new Date(utc(d));return iso(new Date(Date.UTC(x.getUTCFullYear(),x.getUTCMonth()+n,1)));};
  const cents=v=>v!==''&&v!=null&&/^\d+(\.\d{1,2})?$/.test(String(v))&&Number.isSafeInteger(Math.round(Number(v)*100))?Math.round(Number(v)*100):null;
  const inRange=(d,r)=>d>=r.start&&d<=r.end;
  const sum=(a,f)=>a.reduce((s,v)=>s+f(v),0);

  function filters(input,today) {
    input=input||{};
    if(typeof input!=='object'||Array.isArray(input))Utils.throwError('Filtro inválido.','INVALID_INPUT');
    const period=input.period||'month';
    let start,end;
    switch(period){
      case 'today':start=end=today;break;
      case '7d':start=add(today,-6);end=today;break;
      case 'month':start=month(today,0);end=add(month(today,1),-1);break;
      case 'last_month':start=month(today,-1);end=add(month(today,0),-1);break;
      case 'custom':start=Validation.validateDateStr(input.start,'Início');end=Validation.validateDateStr(input.end,'Fim');break;
      default:Utils.throwError('Período inválido.','INVALID_INPUT');
    }
    if(start>end||days(start,end)>366)Utils.throwError('Selecione um período de até 366 dias.','INVALID_INPUT');
    return {period,start,end};
  }

  function comparison(f,today) {
    const end=f.end<today?f.end:today;
    if(end<f.start)return null;
    const n=days(f.start,end);
    if(f.period==='month'||f.period==='last_month'){
      const start=month(f.start,-1), last=add(f.start,-1);
      return {start,end:f.period==='last_month'?last:[add(start,n-1),last].sort()[0]};
    }
    return {start:add(f.start,-n),end:add(f.start,-1)};
  }

  function group(rows,key){
    const out=new Map();
    rows.forEach(r=>{const k=key(r);if(!out.has(k))out.set(k,[]);out.get(k).push(r);});
    return out;
  }

  function calculate(rows,payments,r,today){
    const completed=rows.filter(a=>inRange(a.appointment_date,r)&&a.status==='completed'&&a.appointment_date<=today);
    const receivedRows=payments.filter(p=>inRange(p.date,r)&&p.date<=today);
    const receivedByDate=new Map();
    let receivedValue=0, receivedCount=0;
    for(const p of receivedRows){
      const c=cents(p.amount);
      if(c===null)continue;
      receivedValue+=c;
      receivedCount++;
      receivedByDate.set(p.date,(receivedByDate.get(p.date)||0)+c);
    }
    const weekday=Array.from({length:7},(_,i)=>({day:i,count:0}));
    for(const a of completed){
      const wd=(new Date(utc(a.appointment_date)).getUTCDay()+6)%7;
      if(weekday[wd])weekday[wd].count++;
    }
    return {
      completed:completed.length,
      received:{value:receivedValue,count:receivedCount},
      ticket:receivedCount>0?Math.round(receivedValue/receivedCount):null,
      weekday,
      receivedByDate,
      completedRows:completed
    };
  }

  function series(data,r,today,long){
    const groups=new Map();
    for(let date=r.start;date<=r.end;date=add(date,1)){
      const k=long?date.slice(0,7):date;
      if(!groups.has(k))groups.set(k,{label:k,received:0,future:date>today});
      const v=groups.get(k);
      if(date<=today){
        v.future=false;
        v.received+=(data.receivedByDate.get(date)||0);
      }
    }
    return [...groups.values()];
  }

  /** Serviços concluídos no período, do mais ao menos realizado (máx. 8, o que o gráfico exibe). Sem serviços zerados do catálogo. */
  function breakdownServices(rows){
    return [...group(rows,a=>a.service_id||'legacy')].map(([id,items])=>({
      id,
      name:items[items.length-1].service_name||'Serviço não registrado',
      count:items.length
    })).sort((a,b)=>b.count-a.count||a.name.localeCompare(b.name,'pt-BR')).slice(0,8);
  }

  function core(userId,f,today){
    const apptCols=['appointment_id','user_id','appointment_date','status','service_id','service_name'];
    const rawAppts=typeof DB.readColumns==='function'?DB.readColumns('APPOINTMENTS',apptCols):DB.readAll('APPOINTMENTS');
    const rows=rawAppts.filter(a=>a.user_id===userId&&/^\d{4}-\d{2}-\d{2}$/.test(a.appointment_date));
    const completedIds=new Set(rows.filter(a=>a.status==='completed').map(a=>a.appointment_id));
    const payCols=['user_id','appointment_id','amount','date'];
    const rawPays=typeof DB.readColumns==='function'?DB.readColumns('PAYMENTS',payCols):DB.readAll('PAYMENTS');
    const payments=rawPays.filter(p=>p.user_id===userId&&completedIds.has(p.appointment_id)&&/^\d{4}-\d{2}-\d{2}$/.test(p.date));

    const current=calculate(rows,payments,f,today);
    const prev=comparison(f,today);
    const prior=prev?calculate(rows,payments,prev,today):null;
    const services=breakdownServices(current.completedRows);

    const long=days(f.start,f.end)>62;
    const trend=series(current,f,today,long);
    const hasPriorHistory=!!(prior&&(prior.received.count>0||prior.completed>0));
    const previousTrend=hasPriorHistory?series(prior,prev,today,long):[];

    const pct=(value,base)=>value!=null&&base!=null&&base>0?(value-base)/base*100:null;
    const deltas=hasPriorHistory?{
      received:pct(current.received.value,prior.received.value),
      completed:pct(current.completed,prior.completed),
      ticket:pct(current.ticket,prior.ticket)
    }:{};

    return {
      filters:f,
      today,
      comparison:hasPriorHistory?prev:null,
      deltas,
      metrics:{completed:current.completed,received:current.received,ticket:current.ticket,weekday:current.weekday},
      series:trend,
      servicesTotal:current.completed,
      previousSeries:previousTrend,
      services
    };
  }

  function getForUser(user,input){
    const today=Utils.todayStr(), f=filters(input,today), ver=AppCache.analyticsVersion(user.user_id);
    const key='analytics_v10_'+Security.digest(user.user_id+'|'+ver+'|'+today+'|'+JSON.stringify(f)).slice(0,48);
    const cached=AppCache.get(key);if(cached)return cached;
    const started=Date.now();
    const result=DB.withReadMemo(()=>{
      const base=core(user.user_id,f,today);
      // Só nota e quantidade chegam ao navegador (sem comentários, categorias ou distribuição).
      const rep=Reputation.period(user.user_id,f.start,f.end)||{};
      const count=Number(rep.count)||0;
      base.reputation={count,average:count>0&&Number.isFinite(Number(rep.average))?Number(rep.average):null};
      return base;
    });
    result.version=ver;
    AppCache.put(key,result,60);
    console.info(JSON.stringify({event:'analytics_calculated',elapsed_ms:Date.now()-started}));
    return result;
  }

  function get(token,input){return getForUser(Auth.requireProfessional(token),input);}
  return {get,getForUser};
})();
