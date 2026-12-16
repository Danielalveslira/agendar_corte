/**
 * Availability.gs — Cálculo de disponibilidade diária e mensal para o mini calendário.
 */

const Availability = (function () {
  function resolveProfessional_(slug) {
    const professional=Users.resolvePublicProfessional(slug);
    if(!professional) Utils.throwError(slug?'Profissional não encontrado ou indisponível.':'Nenhum profissional público está disponível.','NOT_FOUND');
    return professional;
  }

  function buildSlotsForDate_(dateStr, todayStr, nowMin, maxDateStr, bhList, dayExceptions, dayAppointments, service, minAdvance) {
    if (dateStr < todayStr) {
      return { isClosed: true, closedReason: 'Data passada indisponível.', slots: [], freeCount: 0 };
    }
    if (dateStr > maxDateStr) {
      return { isClosed: true, closedReason: 'Fora da janela de agendamento.', slots: [], freeCount: 0 };
    }

    const closedDay = dayExceptions.find(function (e) { return e.type === 'closed_day'; });
    if (closedDay) {
      return {
        isClosed: true,
        closedReason: closedDay.description || 'Agenda fechada nesta data.',
        slots: [],
        freeCount: 0
      };
    }

    const weekday = String(Utils.getWeekday(dateStr));
    let dayConfig = bhList.find(function (b) { return String(b.weekday) === weekday; });

    const customHours = dayExceptions.find(function (e) { return e.type === 'custom_hours'; });
    if (customHours) {
      dayConfig = {
        enabled: 'true',
        start_time: customHours.start_time,
        end_time: customHours.end_time,
        break_start: dayConfig ? dayConfig.break_start : '',
        break_end: dayConfig ? dayConfig.break_end : '',
        appointment_duration: dayConfig ? dayConfig.appointment_duration : '30',
        buffer_minutes: dayConfig ? dayConfig.buffer_minutes : '0'
      };
    }

    if (!dayConfig || String(dayConfig.enabled) !== 'true') {
      return {
        isClosed: true,
        closedReason: 'Não há atendimento neste dia da semana.',
        slots: [],
        freeCount: 0
      };
    }

    const duration = (service && service.duration) || parseInt(dayConfig.appointment_duration, 10) || 30;
    const buffer = parseInt(dayConfig.buffer_minutes, 10) || 0;
    const step = duration + buffer;

    const startM = Utils.timeToMinutes(dayConfig.start_time);
    const endM = Utils.timeToMinutes(dayConfig.end_time);
    if (startM === null || endM === null || endM - startM < duration) {
      return { isClosed: true, closedReason: 'Sem horários disponíveis nesta data.', slots: [], freeCount: 0 };
    }

    const breakStartM = dayConfig.break_start ? Utils.timeToMinutes(dayConfig.break_start) : null;
    const breakEndM = dayConfig.break_end ? Utils.timeToMinutes(dayConfig.break_end) : null;
    const blockedPeriods = dayExceptions.filter(function (e) { return e.type === 'blocked_period'; });

    const breakOk = breakStartM !== null && breakEndM !== null && breakEndM > breakStartM;
    const slots = [];
    let freeCount = 0;

    for (let m = startM; m + duration <= endM; m += step) {
      const slotStart = m;
      const slotEnd = m + duration;
      const slotTime = Utils.minutesToTime(slotStart);
      const slotEndTime = Utils.minutesToTime(slotEnd);
      const period = slotStart < 720 ? 'Manhã' : (slotStart < 1080 ? 'Tarde' : 'Noite');

      let status = 'available';
      let label = 'Livre';

      if (((Date.parse(dateStr+'T00:00:00Z')-Date.parse(todayStr+'T00:00:00Z'))/86400000)*1440 + slotStart - nowMin <= (minAdvance || 0)) {
        status = 'blocked';
        label = 'Encerrado';
      } else if (
        breakStartM !== null &&
        breakEndM !== null &&
        slotStart < breakEndM &&
        slotEnd > breakStartM
      ) {
        status = 'lunch';
        label = 'Pausa';
      } else if (
        blockedPeriods.some(function (bp) {
          const bS = Utils.timeToMinutes(bp.start_time);
          const bE = Utils.timeToMinutes(bp.end_time);
          return bS !== null && bE !== null && slotStart < bE && slotEnd > bS;
        })
      ) {
        status = 'blocked';
        label = 'Bloqueado';
      } else {
        const isOccupied = dayAppointments.some(function (a) {
          if (['cancelled','expired','no_show'].includes(a.status)) return false;
          const aS = Utils.timeToMinutes(a.start_time);
          const aE = Utils.timeToMinutes(a.end_time) || (aS + duration);
          return aS !== null && slotStart < aE + buffer && slotEnd + buffer > aS;
        });
        if (isOccupied) {
          status = 'occupied';
          label = 'Reservado';
        }
      }

      if (status === 'available') freeCount++;

      slots.push({
        time: slotTime,
        endTime: slotEndTime,
        status: status,
        label: label,
        period: period
      });
    }

    return {
      isClosed: freeCount === 0 && slots.length === 0,
      closedReason: slots.length === 0 ? 'Sem horários disponíveis nesta data.' : '',
      slots: slots,
      freeCount: freeCount,
      dateStr: dateStr,
      breakStart: breakOk ? Utils.minutesToTime(breakStartM) : '',
      breakEnd: breakOk ? Utils.minutesToTime(breakEndM) : ''
    };
  }

  function loadContext_(userId, fresh, serviceId, excludeId) {
    const tz=Utils.getTimezone(), today=Utils.todayStr(tz), cfg=Rules.config(userId,fresh);
    const service=Rules.service(userId,serviceId,fresh);
    const hours=Schedule.getBusinessHours(userId,!fresh);
    const exceptions=Schedule.getExceptionsForUser(userId,!fresh);
    const appointments=DB.readColumns('APPOINTMENTS',[
      'appointment_id','user_id','appointment_date','start_time','end_time','status'
    ]).filter(a=>a.user_id===userId && a.appointment_date>=today && !['cancelled','expired','no_show'].includes(a.status) && a.appointment_id!==excludeId);
    const group=(list,key)=>list.reduce((map,r)=>{(map[r[key]]||(map[r[key]]=[])).push(r);return map;},Object.create(null));
    const exc=group(exceptions,'date'), booked=group(appointments,'appointment_date');
    const maxDate=Utils.addDays(today,cfg.max_advance_days), now=Utils.nowMinutes(tz);
    return {today,maxDate,service,day:function(date){return buildSlotsForDate_(date,today,now,maxDate,hours,exc[date]||[],booked[date]||[],service,cfg.min_advance_minutes);}};
  }
  function computeDayTimeline(userId,dateStr,skipCache,serviceId,excludeId) {
    const date=Validation.validateDateStr(dateStr,'Data');
    const key=AppCache.keys.daySlots(userId,AppCache.getScheduleVersion(userId),date)+'_'+(serviceId||'default');
    const cacheable=!skipCache && !excludeId && date>Utils.todayStr() && Rules.config(userId,false).min_advance_minutes===0;
    const cached=cacheable && AppCache.get(key);if(cached) return cached;
    const result=loadContext_(userId,!!skipCache,serviceId,excludeId).day(date);
    if(cacheable) AppCache.put(key,result,120);
    return result;
  }
  function range(userId,serviceId,start,end,excludeId) {
    const ctx=loadContext_(userId,false,serviceId,excludeId), result=[];
    let date=start>ctx.today?start:ctx.today;
    const last=end<ctx.maxDate?end:ctx.maxDate;
    for(let i=0;i<=180 && date<=last;i++,date=Utils.addDays(date,1)) {
      const times=ctx.day(date).slots.filter(s=>s.status==='available');
      if(times.length) result.push({date,slots:times});
    }
    return {today:ctx.today,maxDate:ctx.maxDate,service:ctx.service,days:result};
  }

  // excludeId (owner-scoped rescheduling only, never forwarded from public RPCs): the appointment being moved does not occupy its own slot.
  function getMonthAvailability(slug, monthKey, serviceId, excludeId) {
    const user = resolveProfessional_(slug);
    return {...monthFromContext_(loadContext_(user.user_id,false,serviceId,excludeId),monthKey),scheduleVersion:AppCache.getScheduleVersion(user.user_id)};
  }
  /**
   * Janela compacta da Início: até 7 dias a partir da primeira vaga, só com horários livres (HH:mm em ordem).
   * O período (Manhã/Tarde/Noite) não viaja: a tela o deriva do horário, com a mesma regra de buildSlotsForDate_.
   * Calcula apenas sobre o contexto já carregado: não lê a planilha de novo.
   */
  const QUICK_DAYS=7;
  function quickWeek_(ctx,startDate) {
    const days=[];
    for(let i=0;i<QUICK_DAYS;i++) {
      const date=Utils.addDays(startDate,i);
      if(date>ctx.maxDate)break;
      const day=ctx.day(date);
      days.push({date,slots:day.slots.filter(item=>item.status==='available').map(item=>item.time)});
    }
    return {start:startDate,days};
  }
  function nextAvailable(slug,serviceId){
    const user=resolveProfessional_(slug),ctx=loadContext_(user.user_id,false,serviceId);
    for(let date=ctx.today;date<=ctx.maxDate;date=Utils.addDays(date,1)){
      const slot=ctx.day(date).slots.find(item=>item.status==='available');
      if(slot)return {date,time:slot.time,quick:quickWeek_(ctx,date)};
    }
    return null;
  }
  function monthFromContext_(ctx,monthKey) {
    const validMonth = Validation.validateMonthKey(monthKey);
    const parts = validMonth.split('-').map(function (n) { return parseInt(n, 10); });
    const year = parts[0];
    const month = parts[1];

    const todayStr=ctx.today,maxDateStr=ctx.maxDate;

    const totalDays = Utils.daysInMonth(year, month);
    const days = [];
    let firstAvailableDate = null;

    for (let d = 1; d <= totalDays; d++) {
      const dateStr = validMonth + '-' + String(d).padStart(2, '0');
      const built=ctx.day(dateStr);

      const available = !built.isClosed && built.freeCount > 0;
      if (available && !firstAvailableDate) {
        firstAvailableDate = dateStr;
      }

      days.push({
        date: dateStr,
        day: d,
        weekday: Utils.getWeekday(dateStr),
        available: available,
        closed:!!built.isClosed,
        freeCount: built.freeCount,
        isPast: dateStr < todayStr,
        isBeyondLimit: dateStr > maxDateStr
      });
    }

    return {
      monthKey: validMonth,
      year: year,
      month: month,
      today: todayStr,
      maxDate: maxDateStr,
      firstAvailableDate: firstAvailableDate,
      days: days
    };
  }

  function getPublicScheduleBoot(slug,requestedDateStr,serviceId,includeCalendar,originSlug,viewer,visitorKey) {
    const origin=originSlug===undefined?String(slug||''):String(originSlug||'');
    const members=Users.publicProfessionals(origin);
    const selected=String(slug||origin||'').trim().toLowerCase();
    const user=selected?members.find(p=>p.slug===selected):members[0];
    if(!user) Utils.throwError('Profissional indisponível no catálogo atual.','NOT_FOUND');
    const reputations=Reputation.summaries(members.map(member=>member.user_id));
    const professional=Users.toPublicView(user,reputations[user.user_id]);
    const professionals=Advertising.decorateCatalog(members,reputations,viewer||null,visitorKey||'');
    const serviceList=Rules.services(user.user_id,false);
    if(!serviceList.length) {
      const today=Utils.todayStr();
      return {professional,professionals,services:[],serviceId:'',today,maxDate:today,selectedDate:today,summary:Conversation.greeting([],today,user,[]),nextAvailable:null};
    }
    serviceId=serviceList.some(s=>s.id===serviceId)?serviceId:serviceList[0].id;
    const today=Utils.todayStr(), ver=AppCache.getScheduleVersion(user.user_id);
    const key='boot_v7_'+user.user_id+'_'+ver+'_'+serviceId+'_'+today;
    let ctx;
    function getContext(){return ctx||(ctx=loadContext_(user.user_id,false,serviceId));}
    let summary=AppCache.get(key);
    // A cached summary must not advertise the last slot after it has passed.
    if(summary&&summary.firstDate===today&&summary.firstTime<=Utils.nowTimeStr()) summary=null;
    if(!summary) {
      const current=getContext(), days=[];
      for(let i=0;i<14;i++) {
        const date=Utils.addDays(today,i), day=current.day(date);
        if(day.freeCount) days.push({date,time:day.slots.find(x=>x.status==='available').time});
      }
      const first=days[0];
      summary={maxDate:current.maxDate,firstDate:first?first.date:today,firstTime:first?first.time:null,quick:first?quickWeek_(current,first.date):null,text:Conversation.greeting(days,today,user,serviceList)};
      AppCache.put(key,summary,15);
    }
    const result={professional,professionals,services:serviceList,serviceId,today,maxDate:summary.maxDate,summary:summary.text,selectedDate:summary.firstDate,nextAvailable:summary.firstTime?{date:summary.firstDate,time:summary.firstTime,serviceId:serviceId,slug:user.slug}:null,quick:summary.quick?{start:summary.quick.start,days:summary.quick.days,serviceId:serviceId,slug:user.slug}:null,scheduleVersion:ver};
    if(includeCalendar) {
      const current=getContext();
      const requested=requestedDateStr?Validation.validateDateStr(requestedDateStr,'Data'):'';
      const target=requested>=today&&requested<=current.maxDate?requested:summary.firstDate;
      result.monthCalendar=monthFromContext_(current,target.slice(0,7));
      result.selectedDate=target;result.timeline=current.day(target);
    }
    return result;
  }

  /**
   * Real intervals of the professional's own day, independent of any service duration (no synthetic slot grid).
   * `appointments` are the day's rows ({start_time,end_time,status}); only non-terminal statuses occupy time.
   * Free time is what a client could still book: it starts at now + min advance (today) and ignores gaps
   * shorter than the shortest legal service (10 min). Past periods are never reported as free.
   */
  function professionalDay(userId,dateStr,appointments) {
    const MIN_USABLE=10, date=Validation.validateDateStr(dateStr,'Data');
    const tz=Utils.getTimezone(), today=Utils.todayStr(tz), nowM=Utils.nowMinutes(tz);
    const exceptions=Schedule.getExceptionsForUser(userId,false).filter(e=>e.date===date);
    const result={date,state:'open',closedReason:'',open:'',close:'',breakStart:'',breakEnd:'',blocks:[],freeRanges:[],freeMinutes:0};
    const closedDay=exceptions.find(e=>e.type==='closed_day');
    if(closedDay){result.state='closed';result.closedReason=closedDay.description||'Dia de folga';return result;}
    let config=Schedule.getBusinessHours(userId,false).find(b=>String(b.weekday)===String(Utils.getWeekday(date)));
    const custom=exceptions.find(e=>e.type==='custom_hours');
    if(custom)config=Object.assign({},config||{},{enabled:'true',start_time:custom.start_time,end_time:custom.end_time});
    if(!config||String(config.enabled)!=='true'){result.state='closed';result.closedReason='Sem atendimento neste dia da semana';return result;}
    const startM=Utils.timeToMinutes(config.start_time), endM=Utils.timeToMinutes(config.end_time);
    if(startM===null||endM===null||endM<=startM){result.state='closed';result.closedReason='Expediente não configurado';return result;}
    result.open=Utils.minutesToTime(startM);result.close=Utils.minutesToTime(endM);
    const buffer=parseInt(config.buffer_minutes,10)||0, busy=[];
    const bs=config.break_start?Utils.timeToMinutes(config.break_start):null, be=config.break_end?Utils.timeToMinutes(config.break_end):null;
    if(bs!==null&&be!==null&&be>bs){result.breakStart=Utils.minutesToTime(bs);result.breakEnd=Utils.minutesToTime(be);busy.push([bs,be]);}
    exceptions.filter(e=>e.type==='blocked_period').forEach(e=>{
      const s=Utils.timeToMinutes(e.start_time), f=Utils.timeToMinutes(e.end_time);
      if(s!==null&&f!==null&&f>s){busy.push([s,f]);result.blocks.push({start_time:Utils.minutesToTime(s),end_time:Utils.minutesToTime(f),reason:e.description||''});}
    });
    (appointments||[]).forEach(a=>{
      if(['cancelled','expired','no_show'].includes(a.status))return;
      const s=Utils.timeToMinutes(a.start_time), f=Utils.timeToMinutes(a.end_time);
      if(s!==null&&f!==null&&f>s)busy.push([s,f+buffer]);
    });
    let cursor=startM;
    if(date<today)cursor=endM;
    else if(date===today)cursor=Math.max(cursor,nowM+Rules.config(userId,false).min_advance_minutes);
    busy.sort((a,b)=>a[0]-b[0]);
    const free=[];
    busy.forEach(([s,f])=>{if(s>cursor&&Math.min(s,endM)-cursor>=MIN_USABLE)free.push([cursor,Math.min(s,endM)]);cursor=Math.max(cursor,f);});
    if(endM-cursor>=MIN_USABLE)free.push([cursor,endM]);
    free.forEach(([s,f])=>{result.freeRanges.push({start_time:Utils.minutesToTime(s),end_time:Utils.minutesToTime(f),minutes:f-s});result.freeMinutes+=f-s;});
    return result;
  }

  function getPublicDaySlots(slug, dateStr, serviceId, excludeId) {
    const user = resolveProfessional_(slug);
    return {...computeDayTimeline(user.user_id, dateStr, false, serviceId, excludeId),scheduleVersion:AppCache.getScheduleVersion(user.user_id)};
  }

  return {
    resolveProfessional: resolveProfessional_,
    computeDayTimeline: computeDayTimeline,
    professionalDay: professionalDay,
    range: range,
    getMonthAvailability: getMonthAvailability,
    nextAvailable:nextAvailable,
    getPublicScheduleBoot: getPublicScheduleBoot,
    getPublicDaySlots: getPublicDaySlots
  };
})();
