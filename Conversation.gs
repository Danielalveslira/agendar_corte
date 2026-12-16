/** Conversa com contexto controlado pelo servidor. Nunca delega autorização à IA. */
const Conversation = (function () {
  const TTL=1200;
  const WEEK=['domingo','segunda-feira','terça-feira','quarta-feira','quinta-feira','sexta-feira','sábado'];
  function normalize(s) {return String(s||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().trim();}
  function asksCheapest(message){return /\b(mais barat[oa]s?|menor preco|mais em conta|mais acessivel)\b/.test(normalize(message));}
  function asksBestRating(message){return /melhor avalia|mais bem avalia|maior nota|melhor (?:atendimento|pontualidade|higiene|ambiente|qualidade|corte|custo.beneficio|resultado)/.test(normalize(message));}
  /** One recommendation path for the local fallback and the AI tool: mandatory filters first, ranking last, ads only on neutral requests. */
  function recommendation_(members,message,user,args){
    const a=args||{},limits=Recommendations.fromMessage(message,members);
    const order=asksBestRating(message)?'rating':asksCheapest(message)||a.order==='price'?'price':'';
    const request={...a,...(limits.max_price_cents===undefined?{}:{max_price_cents:limits.max_price_cents}),...(limits.service?{service:limits.service}:{}),
      audience:limits.audience||a.audience||'',preferred_user_id:limits.preferred_user_id,rating_category:limits.rating_category,
      viewer_city:user?.city||'',viewer_state:user?.state||'',order};
    return {limits,order,ranked:Recommendations.rank(members,request)};
  }
  function recommendationScore(candidate,category){
    if(category){const label={technical:'qualidade do corte',expectation:'resultado',service:'atendimento',environment:'ambiente',
      hygiene:'higiene',punctuality:'pontualidade',value:'custo-benefício'}[category];
      return candidate.category_review_count?' — '+candidate.category_rating+' estrelas em '+label+' ('+candidate.category_review_count+' notas)':' — sem notas em '+label;}
    return candidate.review_count?' — '+candidate.rating+' estrelas em '+candidate.review_count+' avaliações verificadas':' — ainda sem avaliações';
  }
  function dayLabel(date,today) {
    const short=date.slice(8,10)+'/'+date.slice(5,7)+(date.slice(0,4)!==today.slice(0,4)?'/'+date.slice(0,4):'');
    return (date===today?'Hoje':date===Utils.addDays(today,1)?'Amanhã':WEEK[Utils.getWeekday(date)])+' ('+short+')';
  }
  function plusMinute_(t) {const m=Math.min(1439,Utils.timeToMinutes(t)+1);return String(Math.floor(m/60)).padStart(2,'0')+':'+String(m%60).padStart(2,'0');}
  function timeLabel(t) {return String(Number(t.slice(0,2)))+'h'+(t.slice(3)==='00'?'':t.slice(3));}
  function label(b) {return dayLabel(b.appointment_date,Utils.todayStr())+', às '+timeLabel(b.start_time)+' — '+b.service_name+' com '+(b.professional?b.professional.name:'o profissional');}
  function greeting(days,today,pro,services) {
    const name=String(pro&&pro.name||'').trim().split(/\s+/)[0], specialty=String(pro&&pro.specialty||'').trim();
    const availability=!(services||[]).length?'No momento, não há serviços disponíveis para reserva.':days.some(d=>d.date===today)?'Temos vagas para hoje.':days.some(d=>d.date>today)?'Temos vagas nos próximos dias.':'Não encontrei vagas nas próximas duas semanas.';
    return 'Olá! Sou a assistente virtual de '+(name||'atendimento')+'.'+(specialty?'\n'+specialty+'.':'')+'\n'+availability;
  }
  function personal(text,user) {return user?text.replace(/^Olá!/, 'Olá, '+String(user.name||'').trim().split(/\s+/)[0]+'!'):text;}
  function freshState(pro,origin) {return {owner:null,session:null,slug:pro.slug,origin,intent:'book',filters:{},pending:null,history:[],sponsoredShown:[],revision:0};}
  function clearProposal(state) {state.pending=null;state.offered=null;}
  function clearPreferences(state) {state.rejected=[];state.lastOffered=[];state.contactOffered=false;}
  function note_(event,detail) {try {if(typeof AiOperations!=='undefined'&&typeof AiOperations.note==='function') AiOperations.note(event,detail);} catch(_) {}}
  function commitNotes_() {try {if(typeof AiOperations!=='undefined'&&typeof AiOperations.commitNotes==='function') AiOperations.commitNotes();} catch(_) {}}
  /** Facts may change between the proposal and the "sim": price, duration, service and eligibility are re-read before any write.
   *  Slot availability is rechecked by the transactional endpoint itself, inside its lock. */
  function staleProposal_(p,members) {
    const target=members.find(x=>x.slug===p.slug);
    if(!target||p.professionalId&&target.user_id!==p.professionalId) return 'O profissional mudou. Escolha um novo horário.';
    const service=Rules.services(target.user_id,false).find(s=>s.id===p.serviceId);
    if(!service) return 'Esse serviço não está mais disponível. Vamos escolher novamente?';
    const price=service.price==null?null:Number(service.price),quoted=p.price==null?null:Number(p.price);
    if(Object.prototype.hasOwnProperty.call(p,'price')&&price!==quoted) return 'O valor do serviço mudou. Consulte os horários novamente para confirmar com o preço atual.';
    if(p.duration!=null&&service.duration!=null&&Number(service.duration)!==Number(p.duration)) return 'A duração do serviço mudou. Consulte os horários novamente.';
    return '';
  }
  function resetSelection(state,pro) {state.slug=pro.slug;state.filters={};state.intent='book';state.awaitingAuthIntent=null;clearProposal(state);clearPreferences(state);state.history=[];}
  function resolveMember(list,name) {
    const n=normalize(name);if(!n) return null;
    const exact=list.filter(p=>normalize(p.name)===n||normalize(p.slug)===n);
    if(exact.length===1) return exact[0];
    const prefix=list.filter(p=>normalize(p.name).split(/\s+/).includes(n)||normalize(p.name).startsWith(n+' '));
    return prefix.length===1?prefix[0]:null;
  }
  // Typo tolerance for the local (degraded) parser: only long, distinctive intent words, never names of people or services.
  const VOCAB=['agendar','agende','marcar','marque','cancelar','cancele','remarcar','remarque','reagendar','horario','horarios','amanha','depois','cortar',
    'reservar','reserve','profissional','profissionais','barbeiro','cabeleireiro','servicos','disponivel','disponibilidade','avaliacao','endereco','segunda','quarta','quinta','sabado','domingo'];
  function editDistance(a,b,max) {
    if(Math.abs(a.length-b.length)>max) return max+1;
    const rows=[];for(let i=0;i<=a.length;i++){rows.push([i]);}for(let j=1;j<=b.length;j++) rows[0][j]=j;
    for(let i=1;i<=a.length;i++) for(let j=1;j<=b.length;j++) {
      rows[i][j]=Math.min(rows[i-1][j]+1,rows[i][j-1]+1,rows[i-1][j-1]+(a[i-1]===b[j-1]?0:1));
      if(i>1&&j>1&&a[i-1]===b[j-2]&&a[i-2]===b[j-1]) rows[i][j]=Math.min(rows[i][j],rows[i-2][j-2]+1);
    }
    return rows[a.length][b.length];
  }
  function fixTypos(t,known) {
    return t.split(/(\s+)/).map(token=>{
      if(token.length<5||!/^[a-z]+$/.test(token)||VOCAB.includes(token)||known&&known.has(token)) return token;
      const max=token.length>=9?2:1;let best=null,tie=false,bestDist=max+1;
      VOCAB.forEach(word=>{const d=editDistance(token,word,max);if(d<bestDist){bestDist=d;best=word;tie=false;}else if(d===bestDist&&d<=max) tie=true;});
      return best&&!tie&&bestDist<=max?best:token;
    }).join('');
  }
  function knownWords(members,services) {
    const set=new Set();
    (members||[]).forEach(p=>normalize(p.name).split(/[^a-z]+/).forEach(w=>w&&set.add(w)));
    (services||[]).forEach(s=>normalize(s.name).split(/[^a-z]+/).forEach(w=>w&&set.add(w)));
    return set;
  }
  // Whole-message matchers only (anchored): "oi quero cortar amanha" is a request, not a greeting.
  const GREET='(?:o+i+|o+l+a+|opa+|e ai|eai|fala+|salve|hey+|hello|bom dia+|boa tarde+|boa noite+)';
  const GREET_TAIL='(?:tudo bem|tudo bom|tudo certo|tudo joia|td bem|como vai|beleza|pessoal|galera|gente|amigo|amiga|mano|parceiro|chefe)';
  const GREETING=new RegExp('^'+GREET+'(?:[,!.?\\s]+'+GREET+')?(?:[,!.?\\s]+'+GREET_TAIL+')?[,!.?\\s]*$');
  const THANKS_CORE='(?:(?:muito |mto )?obrigad[oa]s?|obg|brigad[oa]|valeu|vlw|(?:muito )?agradecid[oa])';
  const THANKS=new RegExp('^'+THANKS_CORE+'(?:[,!.\\s]+(?:'+THANKS_CORE+'|demais|mesmo|viu|pela ajuda|ate (?:mais|logo)))?[,!.\\s]*$');
  /** Verified slots for the client: only Availability.range output, tagged with the professional/service they belong to. */
  function verified_(availability,state) {
    const filters=availability.filters||{};
    return {verifiedSlots:availability.slots.slice(0,20).map(s=>({date:s.date,time:s.time,slug:state.slug,service_id:String(filters.serviceId||''),service_name:String(availability.service||'')})),
      verifiedKind:state.intent==='reschedule'?'reschedule':'book'};
  }
  function local(message,today,known) {
    const t=fixTypos(normalize(message),known), out={};
    if(GREETING.test(t)) return {intent:'greeting'};
    if(/\b(nao entendi|como assim|explique|me explica)\b/.test(t)) return {intent:'clarify'};
    if(/\b(quanto custa|precos?|valor do corte|quanto e)\b/.test(t)) return {intent:'price'};
    if(/\b(horario de funcionamento|horario de atendimento|regras|abre que horas|fecha que horas)\b/.test(t)) return {intent:'rules'};
    if(/\b(quem e|sobre o profissional|especialidade|descricao|experiencia)\b/.test(t)) return {intent:'bio'};
    if(/\b(endereco|localizacao|telefone|contato|onde fica)\b/.test(t)) return {intent:'profile'};
    if(THANKS.test(t)) return {intent:'thanks'};
    if(/\b(cancelar|cancele|cancelamento)\b/.test(t)) out.intent='cancel';
    else if(/\b(remarcar|remarque|reagendar|mudar meu horario|trocar meu horario)\b/.test(t)) out.intent='reschedule';
    else if(/\b(meu agendamento|meu horario|meus agendamentos|meu corte|meus cortes|meu proximo corte|meu proximo horario)\b/.test(t)&&!/\b(quero|agendar|mudar|trocar)\b/.test(t)) out.intent='my_booking';
    else if(/\b(quais|listar|lista)\b.*\b(servicos|cortes)\b/.test(t)) out.intent='list_services';
    else if(/\b(quais|listar|lista)\b.*\b(profissionais|barbeiros|cabeleireiros)\b/.test(t)||/\b(outro|outra) (cabeleireir[oa]|barbeir[oa]|profissional)\b/.test(t)||
      /\b(recomenda|indica|melhor avaliacao|melhor profissional|melhor atendimento|melhor pontualidade|melhor higiene|cobre ate)\b/.test(t)||/\b(ate|maximo)\b.*(?:r\$|\d)/.test(t)) out.intent='list_professionals';
    else if(/\b(tem|ha|quais|qual|existe|mostrar|consultar)\b.*\b(vaga[s]?|horario[s]?)\b/.test(t)) out.intent='query';
    else if(/\b(agendar|agende|marcar|marque|cortar|reservar|reserve)\b/.test(t)) out.intent='book';
    let date=null;
    if(/\bdepois de amanha\b/.test(t)) date=Utils.addDays(today,2);
    else if(/\bamanha\b/.test(t)) date=Utils.addDays(today,1);
    else if(/\bhoje\b/.test(t)) date=today;
    const iso=t.match(/\b\d{4}-\d{2}-\d{2}\b/), br=t.match(/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?\b/);
    if(iso) date=iso[0];
    if(br) date=(br[3]||today.slice(0,4))+'-'+br[2].padStart(2,'0')+'-'+br[1].padStart(2,'0');
    if(!date) {
      const wd=['domingo','segunda','terca','quarta','quinta','sexta','sabado'];
      const found=wd.findIndex(d=>new RegExp('\\b'+d+'(?:-feira)?\\b').test(t));
      if(found>=0) {let delta=(found-Utils.getWeekday(today)+7)%7;if(delta===0&&/\bproxim[oa]\b/.test(t)) delta=7;date=Utils.addDays(today,delta);}
    }
    if(date) out.date_start=out.date_end=date;
    const tm=t.match(/\b([01]?\d|2[0-3])\s*(?:h\s*([0-5]\d)?|:([0-5]\d))\b/);
    if(tm) {const time=tm[1].padStart(2,'0')+':'+(tm[2]||tm[3]||'00');if(/\b(depois|apos|a partir)\s*(?:de|d[aeo]s?)?\s*(?:as\s*)?\d/.test(t)) out.after=time;else if(/\bantes\b/.test(t)) out.before=time;else out.time=time;}
    if(/\b(de manha|pela manha|matutino)\b/.test(t)) out.period='morning';
    if(/\b(a tarde|pela tarde|de tarde)\b/.test(t)) out.period='afternoon';
    if(/\b(a noite|pela noite|de noite)\b/.test(t)) out.period='evening';
    if(/\b(primeiro|mais cedo|proximo horario)\b/.test(t)) out.earliest=true;
    if(/\b(?:mais tarde|um pouco mais tarde|bem mais tarde|algo mais tarde|horario mais tarde)\b/.test(t)) out.later=true;
    return out;
  }
  /**
   * Consultas de horário simples ("tem vaga hoje?", "amanhã à tarde", "depois das 15h") são resolvidas pelo analisador local: zero chamada de IA,
   * mesma verificação de disponibilidade. Só vale quando TODAS as palavras são de vocabulário conhecido (datas, períodos, horários, "tem vaga"):
   * qualquer palavra a mais (nome de pessoa, serviço, pedido composto) segue para a IA como antes.
   */
  const QUERY_WORDS=new Set(['tem','ha','existe','vaga','vagas','horario','horarios','hoje','amanha','depois','de','da','do','das','dos','a','as','o','os','e','ou','para','pra',
    'no','na','em','tarde','noite','manha','pela','mais','cedo','primeiro','proximo','proxima','apos','antes','partir','dia','algum','alguma','algo','qual','quais','quero','queria',
    'gostaria','por','favor','pf','pfv','disponivel','disponiveis','livre','livres','ate','semana','esta','essa','segunda','terca','quarta','quinta','sexta','sabado','domingo','feira',
    'um','uma','que','ver','consultar','mostrar','mostra','me','tarde','h']);
  function simpleQuery_(t,parsed) {
    if(parsed.intent&&parsed.intent!=='query') return false;
    if(parsed.alternative||parsed.option||parsed.service||parsed.professional) return false;
    if(!(parsed.intent==='query'||parsed.date_start||parsed.period||parsed.time||parsed.after||parsed.before||parsed.earliest||parsed.later)) return false;
    if(t.length>70) return false;
    const rest=t.replace(/\b\d{4}-\d{2}-\d{2}\b/g,' ').replace(/\b\d{1,2}\/\d{1,2}(?:\/\d{4})?\b/g,' ').replace(/\b\d{1,2}\s*(?:h\s*\d{0,2}|:\d{2})/g,' ').replace(/\b\d{1,2}\b/g,' ');
    const words=rest.split(/[^a-z]+/).filter(Boolean);
    return words.length>0&&words.length<=10&&words.every(w=>QUERY_WORDS.has(w));
  }
  function unpublishedBooking_(token,user,payload,message,req) {
    if(!user)Utils.throwError('Profissional indisponível.','NOT_FOUND');
    const slug=String(payload.slug||'').trim().toLowerCase();
    const id=String(payload.conversation_id||'')||Utilities.getUuid().replace(/-/g,'');
    const key='restricted_cancel_'+id;
    const saved=AppCache.get(key);
    if(saved&&saved.owner!==user.user_id)Utils.throwError('Conversa encerrada.','FORBIDDEN');
    if(saved&&saved.last_id===req)return saved.last_result;
    const bookings=Appointments.getUpcomingForUser(user);
    const booking=bookings.find(item=>item.professional&&item.professional.slug===slug);
    if(!booking)Utils.throwError('Profissional indisponível.','NOT_FOUND');
    const state=saved||{owner:user.user_id,revision:0,pending:null};
    const normalized=normalize(message),yes=/^(sim|confirmo|confirmar|pode cancelar|ok)[.! ]*$/.test(normalized);
    let response;
    if(yes&&state.pending&&state.pending.expires>Date.now()&&payload.proposal_id===state.pending.id){
      const result=Appointments.cancelMyAppointment(token,booking.appointment_id,
        {request_id:state.pending.id,revision:booking.revision});
      state.pending=null;
      response={reply:'Pronto! Seu agendamento foi cancelado.',changed:true,booking:null,
        bookings:Appointments.getUpcomingForUser(user)};
    }else if(/\b(cancelar|cancele|cancelamento)\b/.test(normalized)||payload.resume&&state.pending){
      if(!state.pending||state.pending.expires<Date.now())state.pending={id:Utilities.getUuid().replace(/-/g,''),expires:Date.now()+300000};
      response={reply:'Seu agendamento com '+booking.professional.name+' em '+booking.appointment_date+' às '+booking.start_time+
        ' continua válido. Deseja cancelá-lo? Confirme com “sim”.',proposal_id:state.pending.id};
    }else{
      response={reply:'Você possui um agendamento em '+booking.appointment_date+' às '+booking.start_time+
        '. A agenda deste profissional não aceita novas reservas. Posso ajudar a cancelar a reserva existente.'};
    }
    state.revision++;
    const result=Object.assign({conversation_id:id,revision:state.revision,slug,needsAuth:false},response);
    state.last_id=req;state.last_result=result;AppCache.put(key,state,1200);
    return result;
  }
  function handle(token,payload) {
    if(!payload||typeof payload!=='object'||typeof payload.prompt!=='string'||payload.prompt.length>500) Utils.throwError('Mensagem inválida.','INVALID_INPUT');
    const message=payload.prompt.trim();if(!message) Utils.throwError('Escreva uma mensagem.','INVALID_INPUT');
    const req=String(payload.message_id||'');if(!/^[a-zA-Z0-9_-]{16,80}$/.test(req)) Utils.throwError('Mensagem inválida.','INVALID_INPUT');
    const supplied=String(payload.conversation_id||'');
    if(supplied&&!/^[a-f0-9]{32}$/i.test(supplied)) Utils.throwError('Conversa inválida.','INVALID_INPUT');
    const quick=String(payload.quick_action||'');
    if(quick&&!['today','prices','book','services','reputation','location','my_booking','reschedule','cancel','review'].includes(quick))
      Utils.throwError('Sugestão inválida.','INVALID_INPUT');
    let initialData;
    try{initialData=DB.withReadMemo(()=>({user:Auth.tryGetAuthUser(token),initial:Availability.resolveProfessional(payload.slug||'')}));}
    catch(err){if(!err.isAppError||err.code!=='NOT_FOUND')throw err;
      return unpublishedBooking_(token,Auth.tryGetAuthUser(token),payload,message,req);}
    const {user,initial}=initialData;
    const requestedOrigin=payload.origin_slug===undefined?initial.slug:String(payload.origin_slug||'').trim().toLowerCase();
    const id=supplied||Utilities.getUuid().replace(/-/g,''), key='conv_v4_'+id;
    const lock=LockService.getScriptLock();if(!lock.tryLock(3000)) Utils.throwError('Sistema ocupado.','BUSY');
    let state;
    try {
      state=ConversationState.recover(AppCache.get(key),ConversationState.load(id),id);
      if(!state&&supplied) Utils.throwError('Conversa expirada. Inicie uma nova conversa.','CONVERSATION_EXPIRED');
      if(!state) state=freshState(initial,requestedOrigin);
      if(state.origin!==requestedOrigin) Utils.throwError('Contexto da conversa mudou. Inicie outro atendimento.','CONVERSATION_EXPIRED');
      if(state.owner&&user&&state.owner!==user.user_id) Utils.throwError('Conversa encerrada. Inicie outra.','CONVERSATION_EXPIRED');
      if(state.owner&&user&&state.session!==ConversationState.session(token,user)) Utils.throwError('Conversa encerrada. Inicie outra.','CONVERSATION_EXPIRED');
      if(state.owner&&!user) return {conversation_id:id,revision:state.revision,slug:state.slug,reply:'Sua sessão expirou. Entre para retomar.',needsAuth:true};
      if(state.lastId===req) return state.lastResult;
      if(state.slug!==initial.slug||(!payload.resume&&Number(payload.revision||0)!==state.revision)) Utils.throwError('A conversa foi atualizada. Retome o atendimento.','STALE_ACTION');
      Security.acquireConversationLease(id,req);
      if(user) {state.owner=user.user_id;state.session=ConversationState.session(token,user);if(state.pending&&!state.pending.owner) state.pending.owner=user.user_id;}
      state.adToken=typeof payload.ad_token==='string'&&payload.ad_token.length<1200?payload.ad_token:'';
      state.visitorKey=typeof payload.visitor_key==='string'&&/^[a-zA-Z0-9_-]{16,64}$/.test(payload.visitor_key)?payload.visitor_key:id;
    } finally {lock.releaseLock();}
    try {
      Security.limit('chat',user?user.user_id:id,25,60,2500);
      // Per-identity daily budget: a logged-in user or one anonymous conversation cannot drain the platform pool alone.
      Security.limit('chat_day',user?user.user_id:id,user?400:60,86400);
      const result = DB.withReadMemo(() => {
        const list=Users.publicProfessionals(state.origin);
        if(!list.some(p=>p.slug===state.slug)) Utils.throwError('Profissional não pertence mais ao catálogo atual.','CONVERSATION_EXPIRED');
        const before=state.slug;
        let out;
        if(payload.switch_slug) {
          const target=list.find(p=>p.slug===payload.switch_slug);
          if(!target) Utils.throwError('Profissional indisponível neste catálogo.','FORBIDDEN');
          if(target.slug!==state.slug) resetSelection(state,target);
          out={reply:'Agora você está consultando a agenda de '+target.name+'. Quando gostaria de agendar?'};
        } else {
          const today=Utils.todayStr();
          const quickIntents={today:{intent:'query',date_start:today,date_end:today},prices:{intent:'price'},book:{intent:'book'},
            services:{intent:'list_services'},reputation:{intent:'reputation'},location:{intent:'profile'},my_booking:{intent:'my_booking'},
            reschedule:{intent:'reschedule'},cancel:{intent:'cancel'},review:{intent:'review'}};
          if(quick) note_('deterministic');
          out=process_(token,user,state,message,payload.resume===true,payload.proposal_id,id,list,quick?quickIntents[quick]:null);
        }
        if(before!==state.slug||payload.switch_slug) {
          out.schedule=Availability.getPublicScheduleBoot(state.slug,null,null,payload.include_calendar===true,state.origin,user,state.visitorKey||id);
          if(payload.switch_slug) out.reply=personal(out.schedule.summary,user);
        }
        if(!payload.resume&&!payload.switch_slug) state.history=(state.history||[]).concat([{role:'user',text:AiAssistant.redact(message)},{role:'assistant',text:AiAssistant.redact(out.reply)}]).slice(-12);
        if(out.changed&&user) {out.bookings=Appointments.getUpcomingForUser(user);out.booking=out.bookings[0]||null;}
        // The deterministic path carries its slots inside `availability`; expose them in the same verifiedSlots contract as the AI path.
        if(out.availability&&Array.isArray(out.availability.slots)&&!out.verifiedSlots) Object.assign(out,verified_(out.availability,state));
        return out;
      });
      state.revision++;
      const response=Object.assign({conversation_id:id,revision:state.revision,slug:state.slug,proposal_id:state.pending?state.pending.id:null,reply:'',needsAuth:false},result);
      state.lastId=req;state.lastResult=response;
      ConversationState.save(id,state,response);
      AppCache.put(key,state,TTL);
      return response;
    } finally {Security.releaseConversationLease(id,req);commitNotes_();}
  }
  function process_(token,user,state,message,resume,proposalId,conversationId,members,override) {
    let pro=members.find(p=>p.slug===state.slug), today=Utils.todayStr(), t=normalize(message);
    const pending=state.pending;
    const yes=/^(sim(?: pode| por favor)?|confirmo|confirmar|pode(?: sim| ser| (?:confirmar|agendar|marcar|reservar|cancelar|remarcar))?|autorizo|isso(?: mesmo)?|esse mesmo|essa mesma|fechado|beleza|certo|ta bom|bora|combinado|ok|confirmo (?:o agendamento|o cancelamento|a remarcacao))[.! ]*$/.test(t);
    const no=/^(nao|nao quero(?: (?:cancelar|remarcar|agendar))?|desistir|voltar|nao obrigad[oa])[.! ]*$/.test(t);
    if(pending&&pending.expires<=Date.now()) state.pending=null;
    if(resume) {
      if(!user && state.pending && state.pending.owner) return {reply:'Entre para retomar o atendimento.',needsAuth:true};
      if(state.pending) return {reply:state.pending.question,needsAuth:!user,restoredHistory:state.history||[]};
      if(user&&state.awaitingAuthIntent) {const next=state.awaitingAuthIntent;state.awaitingAuthIntent=null;return process_(token,user,state,next,false,null,conversationId,members);}
      return {reply:'',restoredHistory:state.history||[]};
    }
    if(!override&&no&&state.pending) {clearProposal(state);return {reply:'Tudo bem, não fiz nenhuma alteração. O que você prefere?'};}
    if(!override&&yes&&state.pending) {
      const p=state.pending;
      if(p.status!=='awaiting_confirmation'||proposalId!==p.id) return {reply:'Confirme esta proposta para continuar: '+p.question};
      const named=t.match(/^pode (agendar|marcar|reservar|cancelar|remarcar)/)||t.match(/^confirmo (?:o|a) (agendamento|cancelamento|remarcacao)/);
      if(named) {const desired=['cancelar','cancelamento'].includes(named[1])?'cancel':['remarcar','remarcacao'].includes(named[1])?'reschedule':'book';if(desired!==p.kind){clearProposal(state);return {reply:'Essa ação é diferente da proposta anterior. O que deseja fazer?'};}}
      if(!user) return {reply:'Para concluir com segurança, entre na sua conta. Depois você poderá confirmar o horário.',needsAuth:true};
      if(p.owner&&p.owner!==user.user_id) {clearProposal(state);return {reply:'A conta mudou. Faça um novo pedido.'};}
      if(p.contextSlug!==state.slug||!members.some(x=>x.slug===state.slug)||(p.kind==='book'&&p.slug!==state.slug)) {clearProposal(state);return {reply:'O profissional mudou. Escolha um novo horário.'};}
      // The proposal is bound to this conversation and to the exact professional/service it was made for.
      if(p.conversationId&&p.conversationId!==conversationId) {clearProposal(state);return {reply:'Essa proposta pertence a outro atendimento. Faça um novo pedido.'};}
      const stale=p.kind==='cancel'?'':staleProposal_(p,members);
      if(stale) {clearProposal(state);return {reply:stale};}
      try {
        p.status='processing';
        const data={request_id:p.id,revision:p.revision,origin_slug:state.origin,context_slug:state.slug,slug:p.slug,date:p.date,start_time:p.time,service_id:p.serviceId};
        if(p.kind==='book')data.ad_token=state.adToken||'';
        if(Object.prototype.hasOwnProperty.call(p,'price'))data.expected_price=p.price;
        const res=p.kind==='cancel'?Appointments.cancelMyAppointment(token,p.appointmentId,data):p.kind==='reschedule'?Appointments.reschedule(token,p.appointmentId,data):Appointments.createAppointment(token,data);
        if(p.kind==='cancel'&&!res.cancelled) Utils.throwError('O agendamento não foi cancelado. Consulte novamente.','STALE_ACTION');
        clearProposal(state);clearPreferences(state);state.filters={};state.intent='book';
        return p.kind==='cancel'?{reply:'Pronto! Seu agendamento foi cancelado.',booking:null,changed:true}:{reply:(p.kind==='reschedule'?'Pronto! Seu horário foi remarcado.':'Pronto! Seu corte está agendado.')+'\n\n'+label(res.booking)+'.',booking:res.booking,changed:true};
      } catch(err) {
        if(!err.isAppError) throw err;
        if(err.code==='UNAUTHORIZED') {clearProposal(state);return {reply:'Sua sessão expirou. Entre para fazer um novo pedido.',needsAuth:true};}
        if(err.code!=='BUSY') clearProposal(state);else p.status='awaiting_confirmation';
        return {reply:err.message};
      }
    }
    if(!override&&yes&&pending&&!state.pending) return {reply:'A proposta expirou. Vamos consultar o horário novamente?'};
    if(!override&&state.pending&&/^(?:nao entendi|como assim|me explica|explique)[.!? ]*$/.test(t)) return {reply:'Estou aguardando sua autorização para esta operação: '+state.pending.question+' Responda sim para confirmar ou não para desistir.'};
    if(!override&&/\b(?:editar|alterar|corrigir|mudar|refazer)\b.*\bavaliac|\bavaliac\w*\b.*\b(?:editar|alterar|corrigir|mudar|refazer)\b/.test(t))
      {clearProposal(state);return {reply:'As avaliações são definitivas e não podem ser alteradas após o envio.'};}
    if(!override&&/^(?:quero avaliar (?:meu atendimento|meu corte)|tenho avaliacoes pendentes|quais avaliacoes (?:fiz|tenho)|minhas avaliacoes)[?!. ]*$/.test(t))
      return process_(token,user,state,message,false,proposalId,conversationId,members,{intent:'review'});
    let services=Rules.services(pro.user_id,false), parsed=override||local(message,today,knownWords(members,services)), aiAvailable=override?undefined:false;
    const direct=/^(?:quais (?:sao )?os precos|ver precos|quanto custa (?:o |um )?(?:corte|servico|barba)|quais servicos (?:voce oferece)?|onde fica (?:a barbearia|o salao)|tem horario (?:hoje|amanha)|quando e meu proximo corte)[?!. ]*$/;
    const queryOnly=!override&&simpleQuery_(t,parsed);
    if(queryOnly&&!parsed.intent) parsed.intent='query';
    if(queryOnly&&!parsed.date_start&&!parsed.period&&!parsed.time&&!parsed.after&&!parsed.before&&!parsed.later) parsed.earliest=true;
    const simple=!override&&(['greeting','thanks'].includes(parsed.intent)||direct.test(t)||queryOnly);
    if(simple){if(queryOnly&&state.pending) clearProposal(state);note_('deterministic');return process_(token,user,state,message,false,proposalId,conversationId,members,parsed);}
    if(!override&&parsed.intent==='list_professionals'){
      clearProposal(state); // a recommendation request is a new topic: a pending proposal must not survive a later 'sim'
      note_('deterministic');
      const {limits:filters,order,ranked:{candidates:ranked}}=recommendation_(members,message,user);
      const sponsored=order?null:Advertising.pick(ranked,conversationId,state.sponsoredShown,user,'assistant',state.visitorKey||conversationId);
      if(sponsored)state.sponsoredShown=(state.sponsoredShown||[]).concat([sponsored.campaign_id]).slice(-30);
      return {reply:ranked.length?'Profissionais compatíveis:\n'+ranked.slice(0,4).map(p=>'• '+p.name+
        recommendationScore(p,filters.rating_category)).join('\n')+
        '\n\nCom quem prefere cortar?':'Não encontrei profissional compatível com esses critérios.',sponsored,aiAvailable:true};
    }
    if(!override) {
      const draft=JSON.parse(JSON.stringify(state));
      // A proposal is never silently carried into a different topic.
      draft.pending=null;
      const effects={contact:null,terminal:null,availability:null,fallback:null,selected:null,sponsored:null,organic:[],previousProposal:pending&&pending.expires>Date.now()?JSON.parse(JSON.stringify(pending)):null};
      try {
        const publicFilters=Object.assign({},draft.filters);delete publicFilters.serviceId;
        const context={today,now:Utils.nowTimeStr(),contactOffered:!!draft.contactOffered,professional:pro.name,professional_profile:{name:pro.name,specialty:pro.specialty||'',bio:String(pro.bio||'').slice(0,300)},professionals:members.slice(0,15).map(p=>p.name),professionals_total:members.length,services:services.map(s=>({name:s.name,duration:s.duration,price:s.price})),authenticated:!!user,intent:draft.intent,filters:publicFilters,selected_service:(services.find(s=>s.id===draft.filters.serviceId)||{}).name||null,offered:(draft.offered||draft.lastOffered||[]).slice(0,20),rejected:(draft.rejected||[]).slice(-40),pending:pending?pending.question:null};
        const history=draft.history||[];
        Object.defineProperty(context,'history',{value:history,enumerable:false});
        note_('ai_turn');
        const reply=AiAssistant.converse(message,context,(name,args)=>dispatch_(name,args,token,user,draft,message,conversationId,members,effects),
          ()=>{Security.limit('ai',user?user.user_id:conversationId,24,60,3000);Security.limit('ai_day',user?user.user_id:conversationId,user?200:40,86400);},{operation:'attendance',professional_id:pro.user_id});
        if(effects.terminal) {Object.assign(state,draft);return Object.assign({aiAvailable:true},effects.terminal);}
        // If a proposal was pending, only an unchanged, clearly affirmative message can commit it.
        // Any unrelated turn invalidates the old proposal to avoid ambiguous later consent.
        draft.pending=null;
        // converse() already rejected any claim of a successful mutation: only the transactional endpoint may report one.
        Object.assign(state,draft);
        const alternatives=effects.sponsored&&effects.organic.length?'\n\nOutras opções compatíveis: '+effects.organic.map(p=>p.name+
          (p.review_count?' ('+p.rating+' estrelas, '+p.review_count+' avaliações)':' (ainda sem avaliações)')).join(', ')+'.':'';
        return Object.assign({reply:reply+alternatives,aiAvailable:true,contact:effects.contact,verifiedSlots:[],sponsored:effects.sponsored},effects.availability?verified_(effects.availability,state):{});
      } catch(err) {
        const code=String(err.code||err.message||'AI_ERROR');
        const safeCode=/^(AI_[A-Z0-9_]+|RATE_LIMIT|BUSY)$/.test(code)?code:'AI_ERROR';
        console.warn(JSON.stringify({event:'ai_fallback',code:safeCode}));
        // A divergent or unverifiable answer is replaced; the AI itself is still available. Anything else is an outage.
        const unverified=/^AI_UNVERIFIED_/.test(safeCode);
        note_(unverified?'substituted':'fallback',safeCode);
        // A failed or rejected wording request must not discard a verified tool result.
        if(effects.fallback||effects.contact||effects.selected||unverified&&err.composed) {
          draft.pending=null;Object.assign(state,draft);
          const base=effects.fallback|| (effects.contact?contactReply_(effects.contact):effects.selected?{reply:'Agora você está consultando a agenda de '+effects.selected+'. Quando gostaria de agendar?'}:{reply:err.composed});
          return Object.assign({},base,{aiAvailable:unverified,contact:effects.contact});
        }
        if(unverified) {
          clearProposal(state);
          return {reply:'Não consegui confirmar essa informação com segurança. Posso consultar horários, serviços ou preços diretamente: o que prefere?',aiAvailable:true};
        }
      }
      // Degraded mode: only local, bounded operations. No speculative confirmation.
      if(state.pending&&!Object.keys(parsed).length&&!/\b(contato|whatsapp|telefone|falar com|dono|outro|outra)\b/.test(t)) return {reply:'Não consegui identificar se deseja confirmar ou alterar. '+state.pending.question+' Responda sim ou não.',aiAvailable:false};
      state.pending=null;
      if(/\b(outro[s]? horario[s]?|outra[s]? opcao|nenhum desses|nao consigo esses)\b/.test(t)) parsed={intent:'query',alternative:true};
      if(/\b(contato|whatsapp|telefone|falar com|dono)\b/.test(t)) {
        const contact=Users.commercialContact(pro,members,/\b(dono|proprietario)\b/.test(t));
        return contactReply_(contact);
      }
      if(yes&&!state.pending&&state.contactOffered) {state.contactOffered=false;return contactReply_(Users.commercialContact(pro,members,false));}
      if(yes&&!state.pending&&state.offered&&state.offered.length===1) parsed={intent:'continue',option:1};
      const serviceMatch=services.find(s=>normalize(s.name)===t);
      if(serviceMatch) parsed={intent:'continue',service:serviceMatch.name};
      const directName=t.match(/(?:quero (?:cortar|agendar|marcar)|prefiro|trocar (?:para|de profissional para))\s+(?:com\s+)?(.+)$/);
      const directPro=directName&&resolveMember(members,directName[1].replace(/[.!?]+$/,''));
      if(directPro) parsed={intent:'change_professional',professional:directPro.name};
    }
    const intent=parsed.intent;
    if(intent==='greeting') {clearProposal(state);return {reply:'Olá! Como posso ajudar com seu atendimento?',aiAvailable};}
    if(intent==='thanks') {clearProposal(state);return {reply:'Por nada! Se precisar de outro horário, é só me chamar.',aiAvailable};}
    if(intent==='clarify') return {reply:state.pending?'Sem problemas! Estou aguardando sua confirmação. '+state.pending.question:state.offered&&state.offered.length?'Sem problemas! Os horários acima foram encontrados na última consulta. Diga qual dia e horário prefere e eu verifico novamente.':'Sem problemas! Diga quando gostaria de cortar o cabelo e eu consulto os horários para você.',aiAvailable};
    if(intent==='other'||!Object.keys(parsed).length) {clearProposal(state);return {...(aiAvailable?{}:{notice:'ai_unavailable'}),reply:aiAvailable?'Posso ajudar com a agenda, serviços e informações do profissional. O que gostaria de saber?':'O atendimento por IA está indisponível no momento, mas o calendário continua funcionando: escolha um dia nele ou diga quando prefere, por exemplo, amanhã de manhã.',aiAvailable};}
    if(['list_services','profile','rules','price','my_booking','reputation','review'].includes(intent)) state.pending=null;
    if(intent==='reputation'){const rating=Reputation.summary(pro.user_id);
      return {reply:rating.count?pro.name+' tem '+rating.average+' de 5 estrelas em '+rating.count+' avaliações verificadas.':'Este profissional ainda não possui avaliações.',aiAvailable};}
    if(intent==='review'){if(!user||user.role!=='client')return {reply:'Entre como cliente para consultar suas avaliações.',needsAuth:!user,aiAvailable};
      const counts=Reviews.overview(token);
      return {reply:counts.pending?'Você tem '+counts.pending+' atendimento'+(counts.pending===1?'':'s')+' para avaliar. Abra “Minhas avaliações” para enviar sua avaliação.':
        'Você não tem avaliações pendentes.'+(counts.history?' Consulte o histórico em “Minhas avaliações”.':''),aiAvailable};}
    if(intent==='change_professional'||parsed.professional) {
      const target=resolveMember(members,parsed.professional);
      if(!target) return {reply:'Não encontrei esse profissional no catálogo atual. Opções: '+members.map(p=>p.name).join(', ')+'.',aiAvailable};
      if(target.slug!==state.slug) {resetSelection(state,target);pro=target;services=Rules.services(pro.user_id,false);}
      else if(intent==='change_professional') clearProposal(state);
      if(intent==='change_professional'&&!parsed.date_start&&!parsed.time&&!parsed.period&&!parsed.earliest) return {reply:'Agora você está consultando a agenda de '+pro.name+'. Quando gostaria de agendar?',aiAvailable};
    }
    if(intent==='list_services') return {reply:services.length?'Serviços de '+pro.name+':\n'+services.map(s=>'• '+s.name+(s.duration?' — '+s.duration+' min':'')+(s.price!=null?' — R$ '+Number(s.price).toFixed(2).replace('.',','):'')).join('\n'):'Não há serviços disponíveis agora.',aiAvailable};
    if(intent==='bio') return {reply:pro.name+(pro.specialty?' — '+pro.specialty:'')+(pro.bio?'\n'+pro.bio:'')+'.',aiAvailable};
    if(intent==='profile') {const address=ProfileService.address(pro),maps=ProfileService.maps(pro);return {reply:(address?'O endereço de '+pro.name+' é '+address+'.':'O endereço não está cadastrado.')+(maps?'\n\n[Ver localização no Google Maps]('+maps+')':''),aiAvailable};}
    if(intent==='price') return {reply:services.length?services.map(s=>s.name+': '+(s.price==null?'valor não informado':'R$ '+Number(s.price).toFixed(2).replace('.',','))).join('\n'):'Não há serviços cadastrados.',aiAvailable};
    if(intent==='rules') {
      const cfg=Rules.config(pro.user_id,false), hours=Schedule.getBusinessHours(pro.user_id,true).filter(h=>String(h.enabled)==='true');
      const days=hours.map(h=>WEEK[Number(h.weekday)]+': '+timeLabel(h.start_time)+' às '+timeLabel(h.end_time)+(h.break_start?' (pausa '+timeLabel(h.break_start)+'–'+timeLabel(h.break_end)+')':''));
      return {reply:'Horários habituais de atendimento de '+pro.name+':\n'+(days.length?days.join('\n'):'Não há expediente semanal cadastrado.')+'\n\nVocê pode agendar com até '+cfg.max_advance_days+' dias de antecedência. '+(cfg.min_advance_minutes?'Antecedência mínima: '+cfg.min_advance_minutes+' min. ':'')+'Cancelamento e remarcação precisam acontecer antes do atendimento'+(cfg.cancel_min_minutes||cfg.reschedule_min_minutes?' (cancelamento: '+cfg.cancel_min_minutes+' min; remarcação: '+cfg.reschedule_min_minutes+' min)':'')+'. Folgas e bloqueios podem alterar a disponibilidade.',aiAvailable};
    }
    if(['cancel','my_booking','reschedule'].includes(intent)&&!user) {clearProposal(state);state.awaitingAuthIntent=message;return {reply:'Entre na sua conta para consultar ou alterar seus agendamentos.',needsAuth:true,aiAvailable};}
    const active=user?Appointments.getActiveForUser(user):null;
    if(intent==='my_booking') {const bookings=active?Appointments.getUpcomingForUser(user):[];return {reply:bookings.length>1?'Seus próximos cortes:\n'+bookings.map(b=>'• '+label(b)).join('\n'):active?'Seu horário está marcado para '+label(active)+'.':'Você não tem agendamento ativo no momento.',aiAvailable};}
    if(intent==='cancel') {
      clearProposal(state);
      if(!active) return {reply:'Você não tem agendamento ativo para cancelar.',aiAvailable};
      state.pending={id:Utilities.getUuid().replace(/-/g,''),kind:'cancel',status:'awaiting_confirmation',conversationId,contextSlug:state.slug,slug:active.professional?active.professional.slug:null,date:active.appointment_date,time:active.start_time,serviceId:active.service_id,owner:user.user_id,appointmentId:active.appointment_id,revision:active.revision,expires:Date.now()+300000,question:'Você confirma o cancelamento do seu corte de '+label(active)+'?'};
      return {reply:state.pending.question,aiAvailable};
    }
    if(intent==='reschedule') {if(state.intent!=='reschedule') state.filters={};state.intent='reschedule';}
    else if(intent==='book') {if(state.intent==='reschedule') state.filters={};state.intent='book';}
    const kind=state.intent==='reschedule'?'reschedule':'book';
    if(kind==='reschedule') {
      if(!active) {state.intent='book';return {reply:'Você não tem um horário ativo para remarcar.'};}
      if(!active.professional||active.professional.slug!==pro.slug) {state.intent='book';clearProposal(state);return {reply:'Seu agendamento atual é com '+(active.professional?active.professional.name:'outro profissional')+'. Selecione esse profissional para remarcar sem alterar o responsável pelo atendimento.'};}
    } else if(active&&intent!=='query'&&intent!=='change_professional') return {reply:'Você já tem um horário marcado: '+label(active)+'. Posso ajudar a remarcar ou cancelar.'};
    const offered=state.offered||state.lastOffered||[];
    if(parsed.alternative) state.rejected=Array.from(new Set((state.rejected||[]).concat(offered.map(s=>s.date+' '+s.time)))).slice(-80);
    else if(parsed.date_start||parsed.time||parsed.period||parsed.after||parsed.before) state.rejected=[];
    if(parsed.option&&offered[parsed.option-1]) {const slot=offered[parsed.option-1];parsed.date_start=parsed.date_end=slot.date;parsed.time=slot.time;}
    if(parsed.later&&!parsed.after&&!parsed.time) {
      // "mais tarde" is relative to what was last shown (or to now, for today); the backend still verifies every slot.
      const last=offered.reduce((a,b)=>!a||(b.date+b.time>a.date+a.time)?b:a,null);
      const ref=last||(state.filters.start&&state.filters.time?{date:state.filters.start,time:state.filters.time}:null);
      delete state.filters.period;delete state.filters.earliest;
      if(ref) {parsed.after=plusMinute_(ref.time);if(!parsed.date_start) parsed.date_start=parsed.date_end=ref.date;}
      else if(!parsed.date_start||parsed.date_start===today) {parsed.after=Utils.nowTimeStr();parsed.date_start=parsed.date_end=today;}
      else {return {reply:'Depois de que horário você prefere nesse dia?'};}
    }
    if(parsed.time&&!parsed.date_start&&offered.length) {
      const matches=offered.filter(s=>s.time===parsed.time), dates=[...new Set(matches.map(s=>s.date))];
      if(dates.length===1) parsed.date_start=parsed.date_end=dates[0];
      else if(dates.length>1) return {reply:'Esse horário está disponível em mais de um dia. Qual dia você prefere?'};
    }
    clearProposal(state);
    const filters=state.filters;
    if(parsed.earliest===true&&!parsed.date_start&&!parsed.time&&!parsed.period&&!parsed.after&&!parsed.before) {['time','after','before','period','start','end'].forEach(k=>delete filters[k]);state.rejected=[];}
    if(parsed.service) {const match=services.find(s=>normalize(s.name)===normalize(parsed.service));if(!match) return {reply:'Qual serviço você prefere? '+services.map(s=>s.name).join(', ')+'.'};filters.serviceId=match.id;}
    if(kind==='reschedule'&&!filters.serviceId&&services.some(s=>s.id===active.service_id)) filters.serviceId=active.service_id;
    if(filters.serviceId&&!services.some(s=>s.id===filters.serviceId))delete filters.serviceId;
    if(!filters.serviceId&&services.length===1) filters.serviceId=services[0].id;
    try {
      if(parsed.date_start) {if(intent==='query'){delete filters.after;delete filters.before;delete filters.period;}filters.start=Validation.validateDateStr(parsed.date_start,'Data');filters.end=Validation.validateDateStr(parsed.date_end||parsed.date_start,'Data');if(!parsed.time) delete filters.time;}
      if(parsed.time) {filters.time=Validation.validateTimeStr(parsed.time,'Horário');delete filters.period;delete filters.after;delete filters.before;}
      if(parsed.after) {filters.after=Validation.validateTimeStr(parsed.after,'Horário');delete filters.time;}
      if(parsed.before) {filters.before=Validation.validateTimeStr(parsed.before,'Horário');delete filters.time;}
      if(['morning','afternoon','evening'].includes(parsed.period)) {filters.period=parsed.period;if(!parsed.time) delete filters.time;}
    } catch(err) {if(err.isAppError)return {reply:err.message};throw err;}
    if(parsed.earliest===true) filters.earliest=true;else if(parsed.date_start||parsed.time||parsed.period||parsed.after||parsed.before) delete filters.earliest;
    if(!filters.serviceId) return {reply:services.length?'Qual serviço você gostaria de agendar?\n'+services.map(s=>'• '+s.name).join('\n'):'Não há serviços disponíveis.'};
    if(!filters.start&&!filters.earliest&&!filters.time&&!filters.period&&!filters.after&&!filters.before) return {reply:'Qual dia ou período funciona melhor para você?'};
    if(filters.start&&(filters.start<today||filters.end<filters.start)) {delete filters.start;delete filters.end;return {reply:'Essa data já passou ou está inválida. Qual outro dia você prefere?'};}
    const range=Availability.range(pro.user_id,filters.serviceId,filters.start||today,filters.end||Utils.addDays(today,Rules.config(pro.user_id,false).max_advance_days),kind==='reschedule'?active.appointment_id:undefined);
    const candidates=[];
    range.days.forEach(d=>d.slots.forEach(s=>{const min=Utils.timeToMinutes(s.time);if(filters.time&&s.time!==filters.time||filters.after&&s.time<filters.after||filters.before&&s.time>=filters.before||filters.period==='morning'&&min>=720||filters.period==='afternoon'&&(min<720||min>=1080)||filters.period==='evening'&&min<1080)return;candidates.push({date:d.date,time:s.time});}));
    const matchingCount=candidates.length;
    const rejected=new Set(state.rejected||[]);
    if(parsed.alternative) {for(let i=candidates.length-1;i>=0;i--) if(rejected.has(candidates[i].date+' '+candidates[i].time)) candidates.splice(i,1);}
    if(!candidates.length) {
      delete filters.time;delete filters.earliest;
      state.contactOffered=!!pro.phone;
      return {reply:matchingCount?'Esses são os únicos horários que encontrei para essas preferências. Posso verificar outro dia.':'Não temos disponibilidade nesse horário. Posso verificar outra data'+(pro.phone?' ou passar o contato comercial para você verificar um possível encaixe.':'.'),aiAvailable,availability:{slots:[],matchingCount,alternative:!!parsed.alternative,professional:pro.name,filters:Object.assign({},filters)}};
    }
    if(intent==='query'||(candidates.length>1&&!filters.earliest)) {
      const shown=candidates.slice(0,20);state.offered=shown;state.lastOffered=shown;state.contactOffered=false;
      const groups={};shown.forEach(s=>{(groups[s.date]||(groups[s.date]=[])).push(timeLabel(s.time));});
      return {reply:'Encontrei estes horários disponíveis com '+pro.name+':\n\n'+Object.keys(groups).map(d=>dayLabel(d,today)+'\n'+groups[d].join(' · ')).join('\n\n')+(candidates.length>shown.length?'\n\nHá outras opções.':'')+'\n\nQual funciona melhor para você?',aiAvailable,availability:{slots:shown,matchingCount,remaining:candidates.length-shown.length,professional:pro.name,service:range.service.name,filters:Object.assign({},filters)}};
    }
    const chosen=candidates[0], price=kind==='reschedule'&&active.service_id===range.service.id?active.service_price:range.service.price;
    const priceText=price==null?'':' (R$ '+Number(price).toFixed(2).replace('.',',')+')';
    const question=(kind==='reschedule'?'Posso remarcar seu corte para ':'Posso confirmar '+range.service.name.toLowerCase()+' para ')+dayLabel(chosen.date,today).toLowerCase()+', às '+timeLabel(chosen.time)+', com '+pro.name+priceText+'?';
    state.pending={id:Utilities.getUuid().replace(/-/g,''),kind,status:'awaiting_confirmation',conversationId,contextSlug:state.slug,slug:pro.slug,professionalId:pro.user_id,date:chosen.date,time:chosen.time,serviceId:range.service.id,duration:range.service.duration==null?null:Number(range.service.duration),price:price==null?null:price,owner:user?user.user_id:null,appointmentId:active?active.appointment_id:null,revision:active?active.revision:undefined,expires:Date.now()+300000,question};
    return {reply:question,aiAvailable};
  }
  function contactReply_(contact) {
    if(!contact||!contact.phone) return {reply:'Não há um contato comercial cadastrado para este profissional.',aiAvailable:false};
    return {reply:(contact.ownerUnknown?'Não tenho a identificação do proprietário. ':'')+'Você pode falar com '+contact.name+' pelo contato comercial: '+contact.phone+'.',contact,aiAvailable:false};
  }
  function dispatch_(name,args,token,user,state,message,id,members,effects) {
    const pro=members.find(p=>p.slug===state.slug);
    if(!pro) throw new Error('AI_TOOL_INVALID');
    if(name==='esclarecer_proposta') {
      const p=effects.previousProposal;
      if(!p||p.contextSlug!==state.slug||p.expires<=Date.now()||p.status!=='awaiting_confirmation') return {available:false};
      state.pending=p;effects.terminal={reply:'Para evitar enganos, confirme esta operação: '+p.question+' Responda sim para confirmar ou não para desistir.'};return {stop:true};
    }
    if(name==='consultar_contato') {
      const contact=Users.commercialContact(pro,members,!!args.owner);effects.contact=contact;
      return contact||{available:false};
    }
    if(name==='consultar_localizacao') return {professional:pro.name,address:ProfileService.address(pro)||null,maps_url:ProfileService.maps(pro)||null};
    if(name==='consultar_profissionais') {
      const {order,ranked}=recommendation_(members,message,user,args);
      if(!order){
        const sponsored=Advertising.pick(ranked.candidates,id,state.sponsoredShown,user,'assistant',state.visitorKey||id);
        if(sponsored){effects.sponsored=sponsored;effects.organic=ranked.candidates.filter(candidate=>candidate.slug!==sponsored.slug).slice(0,2);
          state.sponsoredShown=(state.sponsoredShown||[]).concat([sponsored.campaign_id]).slice(-30);}
      }
      return Recommendations.forModel(ranked);
    }
    if(name==='consultar_perfil') return {name:pro.name,specialty:pro.specialty||null,bio:pro.bio||null};
    if(name==='consultar_servicos') return {professional:pro.name,services:Rules.services(pro.user_id,false).map(s=>({name:s.name,duration:s.duration,price:s.price,audience:ServiceAudience.label(s.audience||s.audience_suggested)||null}))};
    if(name==='consultar_regras') return {professional:pro.name,rules:Rules.config(pro.user_id,false),hours:Schedule.getBusinessHours(pro.user_id,true).map(h=>({weekday:Number(h.weekday),enabled:h.enabled==='true',start:h.start_time,end:h.end_time,break_start:h.break_start,break_end:h.break_end}))};
    if(name==='consultar_reserva') {
      if(!user) {effects.terminal={reply:'Entre na sua conta para consultar seu agendamento.',needsAuth:true};state.awaitingAuthIntent='meu agendamento';return {stop:true};}
      const bookings=Appointments.getUpcomingForUser(user).map(b=>({date:b.appointment_date,time:b.start_time,service:b.service_name,professional:b.professional?b.professional.name:null,status:b.status}));
      return {booking:bookings[0]||null,bookings};
    }
    if(name==='consultar_avaliacoes_cliente'){
      if(!user||user.role!=='client')return {available:false,authentication_required:true};
      const data=Reviews.mine(token,'history',1);
      return {pending:data.summary.pending,history_count:data.summary.history,recent:data.items.map(item=>({date:item.date,
        professional:item.professional?.name||'',service:item.service_name,average:item.average}))};
    }
    if(name==='selecionar_profissional') {
      const target=resolveMember(members,args.professional);
      if(!target) return {available:false,professionals:members.map(p=>p.name)};
      if(target.slug!==state.slug) resetSelection(state,target);
      effects.contact=null;effects.availability=null;effects.fallback=null;effects.selected=target.name;
      return {professional:target.name,selected:true,services:Rules.services(target.user_id,false).map(s=>s.name)};
    }
    const map={consultar_disponibilidade:'query',preparar_agendamento:'book',preparar_remarcacao:'reschedule',preparar_cancelamento:'cancel'};
    if(!Object.prototype.hasOwnProperty.call(map,name)) throw new Error('AI_TOOL_INVALID');
    const parsed=Object.assign({},args,{intent:map[name]});
    if(name==='consultar_disponibilidade'&&/\b(outro[s]? horario[s]?|outra[s]? opcao|nenhum desses)\b/.test(normalize(message))&&(!parsed.date_start||parsed.date_start===state.filters.start)&&!parsed.time&&!parsed.period&&!parsed.after&&!parsed.before) parsed.alternative=true;
    const result=DB.withReadMemo(()=>process_(token,user,state,message,false,null,id,members,parsed));
    if(state.pending||result.needsAuth) {effects.terminal=result;return {stop:true};}
    if(result.availability) {effects.availability=result.availability;effects.fallback=result;const data=Object.assign({},result.availability,{filters:Object.assign({},result.availability.filters)});delete data.filters.serviceId;return data;}
    return {information:result.reply,requiresMoreInformation:true};
  }
  function selectProfessional(token,payload) {
    if(!payload||typeof payload.switch_slug!=='string'||!payload.switch_slug.trim()) Utils.throwError('Selecione um profissional.','INVALID_INPUT');
    // Same lease and revision checks as chat; this route never invokes the model.
    return handle(token,Object.assign({},payload,{prompt:'Trocar profissional',resume:false}));
  }
  return {handle,greeting,selectProfessional};
})();
