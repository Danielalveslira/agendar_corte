/** Read-only administration, professional notices and controlled activation. */
const PlatformAdmin = (()=>{
  const publicBefore=user=>user.role==='professional'&&user.status==='active'&&!!user.slug&&String(user.booking_visible||'').toLowerCase()!=='false';
  function commercialSettings(context){
    const settings=PlatformCommerce.settings(),beneficiaries=new Set();
    const map=context?.contracts;
    if(map&&typeof map.values==='function'){
      for(const rows of map.values())for(const row of rows)if(row.kind==='promotion')beneficiaries.add(row.user_id);
    }
    settings.promotion_slots_available=beneficiaries.size<settings.promo_limit;
    return settings;
  }
  const safeUser=(user,status,context,settings)=>{
    const contracts=(context?.contracts&&typeof context.contracts.get==='function'?context.contracts.get(user.user_id):null)||[];
    const offer=contracts.find(row=>row.kind==='promotion'&&row.status==='reserved');
    const promoMonths=offer?Number(String(offer.plan||'').split(':')[1]):0;
    const paidPromoMonths=offer?contracts.filter(row=>row.kind==='paid'&&String(row.plan||'').startsWith('promo:'+offer.id+':')&&row.status!=='reversed').length:0;
    const expectedAmount=offer&&paidPromoMonths<promoMonths?Number(offer.amount_cents):(settings?.regular_amount_cents??null);
    const hasPaidContract=contracts.some(row=>row.kind==='paid'&&['confirmed','ended','suspended'].includes(row.status));
    const missing=user.role==='professional'&&typeof CommercialPolicy.missingProfileItems==='function'
      ?CommercialPolicy.missingProfileItems(user,context):[];
    const isSuper=user.platform_role==='superadmin',isPro=user.role==='professional';
    /* Só profissional tem cadastro/contratação/pagamento a aprovar: cliente e conta administrativa mostram "não aplicável" (nunca "pendente"). */
    return {user_id:user.user_id,name:user.name,email:user.email,phone:user.phone||'',role:user.role,
    photo_url:user.photo_url||'',specialty:user.specialty||'',city:user.city||'',state:user.state||'',created_at:user.created_at||'',
    platform_role:user.platform_role||'',
    is_superadmin:isSuper,
    two_factor_enabled:isSuper?AdminAuth.twoFactorEnabled(user.user_id):null,
    account_status:user.status||'active',
    approval_status:isPro?(user.approval_status||'pending'):'not_applicable',
    approval_note:user.approval_note||'',
    approval_at:user.approval_at||'',
    payment_status:isPro?(status.payment_state||(status.financial==='confirmed'?'confirmed':'pending')):'not_applicable',
    financial_status:isPro?status.financial:'not_applicable',
    commercial_cohort:user.commercial_cohort||'legacy',
    booking_visible:String(user.booking_visible||'').toLowerCase()!=='false',
    published:status.published,
    publication_reason:status.reason,
    profile_ready:user.role==='professional'?(status.profile_ready??CommercialPolicy.profileReady(user,context)):false,
    missing_requirements:missing,
    has_paid_contract:hasPaidContract,
    has_trial:contracts.some(row=>row.kind==='trial'),has_promotion:contracts.some(row=>row.kind==='promotion'),
    can_confirm_payment:expectedAmount!=null,
    expected_amount_cents:expectedAmount,
    suggested_end_date:context?.today&&typeof Utils?.addDays==='function'?Utils.addDays(context.today,29):'',
    promotion_enabled:settings?.promo_enabled===true&&settings.promotion_slots_available===true};
  };
  /** Current contract ends inside the warning window and no continuous renewal is already scheduled. */
  function expiringSoon_(userId,context,warningEnd){
    const exp=CommercialPolicy.expiry((context.contracts&&context.contracts.get(userId))||[],context);
    return !!exp.current&&!exp.renewed&&exp.end>=context.today&&exp.end<=warningEnd;
  }
  /** Conta de cliente para MÉTRICAS de base de contas: exclui a conta exclusivamente administrativa (superadmin que não é profissional). Agendamentos feitos como cliente continuam contando (vêm da tabela de atendimentos). */
  const isCustomerAccount=user=>!!user&&user.role==='client'&&user.platform_role!=='superadmin';
  function page(items,number,size){
    const limit=Math.min(50,Math.max(1,Number(size)||20)),current=Math.max(1,Number(number)||1);
    return {items:items.slice((current-1)*limit,current*limit),page:current,total:items.length,pages:Math.max(1,Math.ceil(items.length/limit))};
  }
  /* ---------- Central de Usuários: diretório paginado no servidor ----------
   * Filtros baratos (texto, papel, UF, cidade, conta, aprovação, datas) rodam sobre as linhas cruas de USERS; a situação comercial
   * (contratos/pagamentos) só é calculada quando um filtro a exige e, no resto, apenas para os itens da página devolvida. O navegador
   * recebe 20 ou 50 itens, o total e os contadores; nunca a base inteira. USERS continua sendo lida inteira (limite do Sheets). */
  const normText_=v=>String(v||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().trim();
  const isBlockedOrSuspended_=user=>(user.status||'active')==='blocked'||(user.role==='professional'&&user.approval_status==='suspended');
  const USER_SORTS={
    newest:(a,b)=>String(b.created_at||'').localeCompare(String(a.created_at||''))||String(a.user_id).localeCompare(String(b.user_id)),
    oldest:(a,b)=>String(a.created_at||'').localeCompare(String(b.created_at||''))||String(a.user_id).localeCompare(String(b.user_id)),
    name:(a,b)=>String(a.name||'').localeCompare(String(b.name||''),'pt-BR')||String(a.user_id).localeCompare(String(b.user_id)),
    name_desc:(a,b)=>String(b.name||'').localeCompare(String(a.name||''),'pt-BR')||String(a.user_id).localeCompare(String(b.user_id))};
  function people(filters){
    const f=filters&&typeof filters==='object'&&!Array.isArray(filters)?filters:{};
    const users=DB.readAll('USERS');
    const query=normText_(f.query).slice(0,100),stateFilter=String(f.state||'').trim().toUpperCase().slice(0,2),cityFilter=normText_(f.city).slice(0,80);
    const queue=String(f.queue||'').trim(),segment=String(f.segment||'').trim();
    const limit=Math.min(50,Math.max(1,Math.floor(Number(f.limit))||20));
    const sortKey=Object.prototype.hasOwnProperty.call(USER_SORTS,f.sort)?f.sort:(f.order==='oldest'?'oldest':'newest');
    if(f.start)Validation.validateDateStr(f.start,'Início');if(f.end)Validation.validateDateStr(f.end,'Fim');
    const isPro=u=>u.role==='professional',acct=u=>u.status||'active',approval=u=>isPro(u)?(u.approval_status||'pending'):'not_applicable';
    const counts={total:0,clients:0,professionals:0,blocked:0};
    users.forEach(u=>{if(isCustomerAccount(u))counts.clients++;if(isPro(u))counts.professionals++;if(isBlockedOrSuspended_(u))counts.blocked++;
      if(isCustomerAccount(u)||isPro(u))counts.total++;});
    let context=null,settings=null;
    const need=()=>{if(!context){context=CommercialPolicy.context(users,true);settings=commercialSettings(context);}return context;};
    const decorate=u=>{need();return safeUser(u,CommercialPolicy.status(u,context),context,settings);};
    const needsFinancial=!!f.financial_status||queue==='payment_pending';
    let list=users.filter(user=>{
      if(query&&![user.name,user.email,user.phone,user.city].some(value=>normText_(value).includes(query)))return false;
      if(segment==='clients'&&!isCustomerAccount(user))return false;
      if(segment==='professionals'&&!isPro(user))return false;
      if(segment==='blocked'&&!isBlockedOrSuspended_(user))return false;
      if(f.role&&!(f.role==='superadmin'?user.platform_role==='superadmin':(user.role===f.role&&!(user.platform_role==='superadmin'&&user.role!=='professional'))))return false;
      if(stateFilter&&String(user.state||'').toUpperCase()!==stateFilter)return false;
      if(cityFilter&&!normText_(user.city).includes(cityFilter))return false;
      if(f.account_status&&acct(user)!==f.account_status)return false;
      if(queue==='pending')return isPro(user)&&acct(user)!=='archived'&&approval(user)==='pending';
      if(queue==='correction_requested')return isPro(user)&&acct(user)!=='archived'&&approval(user)==='correction_requested';
      if(queue==='resubmitted')return isPro(user)&&acct(user)!=='archived'&&approval(user)==='resubmitted';
      if(queue==='payment_pending'){if(!isPro(user)||acct(user)!=='active'||approval(user)==='rejected')return false;}
      else if(f.approval_status&&approval(user)!==f.approval_status)return false;
      if(f.start&&String(user.created_at||'').slice(0,10)<f.start)return false;
      if(f.end&&String(user.created_at||'').slice(0,10)>f.end)return false;
      return true;});
    if(needsFinancial){
      const ctx=need(),warningEnd=f.financial_status==='expiring'?Utils.addDays(ctx.today,PlatformCommerce.settings().warning_days):'';
      list=list.filter(user=>{
        if(!isPro(user))return false;
        const st=CommercialPolicy.status(user,ctx).financial;
        if(queue==='payment_pending'&&['confirmed','trial','exempt'].includes(st))return false;
        if(f.financial_status==='expiring')return expiringSoon_(user.user_id,ctx,warningEnd);
        return !f.financial_status||st===f.financial_status;});
    }
    list.sort(USER_SORTS[sortKey]);
    const current=Math.max(1,Math.min(100000,Math.floor(Number(f.page)||1)));
    const slice=list.slice((current-1)*limit,current*limit);
    const result={items:slice.map(decorate),page:current,total:list.length,pages:Math.max(1,Math.ceil(list.length/limit)),limit,sort:sortKey,counts};
    if(f.queue_counts!==false){
      const ctx=need(),pros=users.filter(u=>isPro(u)&&acct(u)!=='archived');
      result.queue_counts={
        pending:pros.filter(u=>approval(u)==='pending').length,
        payment_pending:pros.filter(u=>acct(u)==='active'&&approval(u)!=='rejected'&&!['confirmed','trial','exempt'].includes(CommercialPolicy.status(u,ctx).financial)).length,
        correction_requested:pros.filter(u=>approval(u)==='correction_requested').length,
        resubmitted:pros.filter(u=>approval(u)==='resubmitted').length};
    }
    return result;
  }
  /* ---------- Central Individual de Usuário ----------
   * userSummary: uma consulta com o essencial (cabeçalho, contadores, indicadores). As seções são independentes e só carregam quando abertas
   * (userSection). Nenhuma delas devolve senha, hash, token, segredo, chave ou código; contato e dados pessoais só onde a gestão os exige. */
  const todayOf_=()=>Utils.todayStr();
  const apptCounts_=(rows,today)=>({total:rows.length,
    future:rows.filter(a=>a.appointment_date>=today&&['scheduled','confirmed'].includes(a.status)).length,
    completed:rows.filter(a=>a.status==='completed').length,
    cancelled:rows.filter(a=>a.status==='cancelled').length,
    no_show:rows.filter(a=>a.status==='no_show').length});
  function userFlags_(user,base,ctx,summary,pro){
    const flags=[];
    if(pro){
      if(base.missing_requirements&&base.missing_requirements.length)flags.push({code:'profile_incomplete',label:'Perfil incompleto',detail:base.missing_requirements.length+' item(ns) faltando para publicar'});
      const warningEnd=Utils.addDays(ctx.today,PlatformCommerce.settings().warning_days);
      if(expiringSoon_(user.user_id,ctx,warningEnd))flags.push({code:'expiring',label:'Assinatura perto do vencimento',detail:'Vence em até '+PlatformCommerce.settings().warning_days+' dias'});
      const hasService=DB.readColumns('SERVICES',['user_id','enabled','archived']).some(s=>s.user_id===user.user_id&&String(s.enabled)!=='false'&&String(s.archived)!=='true');
      if(!hasService)flags.push({code:'no_services',label:'Sem serviço ativo',detail:'Nenhum serviço habilitado'});
      if(summary.reputation&&summary.reputation.count>=3&&summary.reputation.average!=null&&summary.reputation.average<3)
        flags.push({code:'negative_reviews',label:'Avaliações negativas recorrentes',detail:'Média '+summary.reputation.average+' em '+summary.reputation.count+' avaliações válidas'});
      if(base.published&&summary.appointments.professional.completed_30d===0)flags.push({code:'low_activity',label:'Baixa atividade',detail:'Publicado, sem atendimento concluído nos últimos 30 dias'});
    }
    if(String(user.email_verified||'').toLowerCase()==='false')flags.push({code:'email_unverified',label:'E-mail não verificado',detail:'A verificação ainda não foi concluída'});
    return flags;   // sinalizações para investigação: nunca punição automática
  }
  function userSummary(id){
    if(typeof id!=='string'||!id||id.length>100)Utils.throwError('Conta não encontrada.','NOT_FOUND');
    const user=Users.findById(id,true);if(!user)Utils.throwError('Conta não encontrada.','NOT_FOUND');
    const ctx=CommercialPolicy.context([user],true),settings=commercialSettings(ctx),status=CommercialPolicy.status(user,ctx);
    const base=safeUser(user,status,ctx,settings),pro=user.role==='professional',today=ctx.today;
    const cols=DB.readColumns('APPOINTMENTS',['user_id','client_user_id','appointment_date','status']);
    const since=Utils.addDays(today,-30);
    const asPro=cols.filter(a=>a.user_id===id),asClient=cols.filter(a=>a.client_user_id===id);
    const appointments={professional:Object.assign(apptCounts_(asPro,today),{completed_30d:asPro.filter(a=>a.status==='completed'&&a.appointment_date>=since).length}),client:apptCounts_(asClient,today)};
    const made=DB.readColumns('REVIEWS',['client_user_id']).filter(r=>r.client_user_id===id).length;
    let reputation=null;if(pro){try{const s=Reputation.summary(id);reputation={count:s.count,average:s.average};}catch(_){reputation=null;}}
    const contracts=(ctx.contracts&&ctx.contracts.get(id))||[],exp=pro?CommercialPolicy.expiry(contracts,ctx):null;
    const summary={appointments,reviews_made:made,reputation,
      subscription:pro?{financial:base.financial_status,published:base.published,publication_reason:base.publication_reason,next_expiry:exp&&exp.end||'',renewed:!!(exp&&exp.renewed)}:null,
      email_verified:String(user.email_verified||'').toLowerCase()==='true'?true:String(user.email_verified||'').toLowerCase()==='false'?false:null};
    const sections=['summary','registration','appointments','reviews','engagement'].concat(pro?['finance','advertising']:[],['security','history']);
    return {user:base,summary,flags:userFlags_(user,base,ctx,summary,pro),sections,protected:user.platform_role==='superadmin',
      public_link:pro&&base.published&&user.slug?'?p='+encodeURIComponent(user.slug):''};
  }
  const pageOf_=(list,f,size)=>{const limit=Number(f&&f.limit)===50?50:(size||20),current=Math.max(1,Math.min(100000,Math.floor(Number(f&&f.page)||1)));
    return {items:list.slice((current-1)*limit,current*limit),page:current,limit,total:list.length,pages:Math.max(1,Math.ceil(list.length/limit))};};
  const dayOnly_=v=>String(v||'').slice(0,10);
  function userSection(id,section,filters){
    const f=filters&&typeof filters==='object'&&!Array.isArray(filters)?filters:{};
    if(typeof id!=='string'||!id||id.length>100)Utils.throwError('Conta não encontrada.','NOT_FOUND');
    const user=Users.findById(id,true);if(!user)Utils.throwError('Conta não encontrada.','NOT_FOUND');
    const pro=user.role==='professional';
    switch(String(section||'')){
      case 'registration':{
        const services=pro?DB.readAll('SERVICES').filter(s=>s.user_id===id&&String(s.archived)!=='true').map(s=>({name:s.name,duration:Number(s.duration)||0,price:s.price===''?null:Number(s.price),enabled:String(s.enabled)!=='false'})):[];
        return {registration:{name:user.name,email:user.email,phone:user.phone||'',birth_date:user.birth_date||'',role:user.role,platform_role:user.platform_role||'',
          city:user.city||'',state:user.state||'',created_at:user.created_at||'',
          address:{cep:user.cep||'',street:user.street||'',number:user.address_number||'',complement:user.address_complement||'',neighborhood:user.neighborhood||'',legacy:user.legacy_address||user.address||''},
          specialty:user.specialty||'',bio:pro?String(user.bio||'').slice(0,600):'',slug:user.slug||'',photo_url:user.photo_url||'',establishment_id:user.establishment_id||'',
          establishment_owner:String(user.establishment_owner)==='true',booking_visible:String(user.booking_visible||'').toLowerCase()!=='false'},services};}
      case 'appointments':{
        const as=f.as==='client'?'client':(pro&&f.as!=='client'?'professional':'client'),today=todayOf_();
        const tab=['future','completed','cancelled','no_show','all'].includes(f.tab)?f.tab:'future';
        if(f.start)Validation.validateDateStr(f.start,'Início');if(f.end)Validation.validateDateStr(f.end,'Fim');
        const names=new Map(DB.readColumns('USERS',['user_id','name']).map(u=>[u.user_id,u.name]));
        const rows=DB.readColumns('APPOINTMENTS',['appointment_id','user_id','client_user_id','customer_name','appointment_date','start_time','end_time','status','service_name','service_price'])
          .filter(a=>(as==='professional'?a.user_id===id:a.client_user_id===id)&&
            (tab==='all'||(tab==='future'?(a.appointment_date>=today&&['scheduled','confirmed'].includes(a.status)):a.status===tab))&&
            (!f.start||a.appointment_date>=f.start)&&(!f.end||a.appointment_date<=f.end))
          .sort((a,b)=>(tab==='future'?1:-1)*(String(a.appointment_date).localeCompare(b.appointment_date)||String(a.start_time).localeCompare(b.start_time))||String(a.appointment_id).localeCompare(b.appointment_id));
        const out=pageOf_(rows,f,20);
        out.items=out.items.map(a=>({appointment_id:a.appointment_id,date:a.appointment_date,start_time:a.start_time,end_time:a.end_time,status:a.status,service_name:a.service_name||'Serviço',
          price:a.service_price===''?null:Number(a.service_price),
          counterpart:as==='professional'?String(a.customer_name||names.get(a.client_user_id)||'Cliente').split(' ')[0]:(names.get(a.user_id)||'Profissional')}));
        return Object.assign(out,{as,tab});}
      case 'reviews':{
        const kind=f.kind==='made'||!pro?'made':'received',F=Reviews.FIELDS;
        const names=new Map(DB.readColumns('USERS',['user_id','name']).map(u=>[u.user_id,u.name]));
        const rows=DB.readColumns('REVIEWS',['id','appointment_id','user_id','client_user_id',...F,'comment','comment_status','comment_public_opt_in','review_status','created_at'])
          .filter(r=>kind==='made'?r.client_user_id===id:r.user_id===id).sort((a,b)=>String(b.created_at).localeCompare(String(a.created_at))||String(b.id).localeCompare(String(a.id)));
        const out=pageOf_(rows,f,10);
        out.items=out.items.map(r=>({id:r.id,date:dayOnly_(r.created_at),average:Reputation.reviewAverage(r),visibility:Reviews.visibility(r),review_status:r.review_status,
          excerpt:String(r.comment||'').slice(0,140),professional_name:kind==='made'?(names.get(r.user_id)||'Conta removida'):''}));
        const result=Object.assign(out,{kind});
        if(kind==='received'){try{const s=Reputation.summary(id);result.reputation={count:s.count,average:s.average,distribution:s.distribution||null};}catch(_){result.reputation=null;}}
        return result;}
      case 'finance':{
        if(!pro)return {not_applicable:true};
        const list=f.list==='payments'?'payments':'contracts',table=list==='payments'?'PLATFORM_PAYMENTS':'PLATFORM_CONTRACTS';
        const rows=DB.readAll(table).filter(r=>r.user_id===id).sort((a,b)=>String(b.created_at).localeCompare(String(a.created_at))||String(b.id).localeCompare(String(a.id)));
        const out=pageOf_(rows,f,10);
        out.items=out.items.map(r=>list==='payments'?{id:r.id,kind:r.kind,amount_cents:Number(r.amount_cents)||0,method:r.method||'',paid_date:r.paid_date||'',product_type:r.product_type||'subscription',created_at:r.created_at}
          :{id:r.id,kind:r.kind,status:r.status,plan:r.plan||'',modality:r.modality||'',start_date:r.start_date||'',end_date:r.end_date||'',amount_cents:Number(r.amount_cents)||0,created_at:r.created_at});
        return Object.assign(out,{list});}
      case 'advertising':{
        if(!pro)return {not_applicable:true};
        const rows=DB.readAll('AD_CAMPAIGNS').filter(r=>r.user_id===id).sort((a,b)=>String(b.created_at).localeCompare(String(a.created_at))||String(b.id).localeCompare(String(a.id)));
        const out=pageOf_(rows,f,10);
        out.items=out.items.map(r=>({id:r.id,plan_name:r.plan_name,status:r.status,payment_status:r.payment_status,approval_status:r.approval_status,start_date:r.start_date||'',end_date:r.end_date||'',price_cents:Number(r.price_cents)||0}));
        return out;}
      case 'security':{
        const events=AdminAudit.forTarget(id,{page:1,limit:10,type:'account'}).items;
        return {email_verified:String(user.email_verified||'').toLowerCase()==='true'?true:String(user.email_verified||'').toLowerCase()==='false'?false:null,
          account_status:user.status||'active',protected:user.platform_role==='superadmin',events};}
      case 'engagement':return {features:Engagement.features(),waitlist:Waitlist.forUser(id),loyalty:Loyalty.forUser(id)};   // contagens e estados; sem e-mail/telefone de terceiros
      case 'history':return timeline_(user,f);
      default:Utils.throwError('Seção inválida.','INVALID_INPUT');
    }
  }
  /** Linha do tempo unificada do usuário: auditoria administrativa (alvo = conta) + registros de avaliações do cliente (denúncia, retirada
   * de consentimento, reconciliação) + criação da conta. Eventos que existem nas duas tabelas (moderação) aparecem uma vez: a auditoria
   * leva o operation_id e o registro de avaliação tem id 'rvc_<operation_id>'. Ordem estável por data e id; página e total confiáveis. */
  function timeline_(user,f){
    const id=user.user_id,audit=AdminAudit.forTarget(id,Object.assign({},f,{page:1,limit:100000,raw:true})).items;
    const known=new Set(audit.map(a=>a.operation_id).filter(Boolean));
    const mine=new Set(DB.readColumns('REVIEWS',['id','user_id','client_user_id']).filter(r=>r.user_id===id||r.client_user_id===id).map(r=>r.id));
    const extra=mine.size?DB.readColumns('REVIEW_CHANGES',['id','review_id','actor_id','action','reason','created_at']).filter(c=>mine.has(c.review_id)&&!known.has(String(c.id).replace(/^rvc_/,''))).map(c=>({
      id:c.id,operation_id:'',actor_id:c.actor_id,target_id:id,action:'review_'+c.action,reason:c.reason||'',result:'success',created_at:c.created_at,
      action_label:({review_report:'Comentário denunciado',review_withdraw_consent:'Consentimento público retirado',review_reconcile_public:'Comentário antigo reconciliado',review_rollback_reconcile:'Reconciliação revertida'})[('review_'+c.action)]||('Avaliação: '+String(c.action).replace(/_/g,' '))})):[];
    const created=user.created_at?[{id:'user_created_'+id,operation_id:'',actor_id:id,target_id:id,action:'account_created',action_label:'Conta criada',reason:'',result:'success',created_at:user.created_at}]:[];
    const type=['account','commercial','review','advertising','engagement','other'].includes(f.type)?f.type:'';
    const start=f.start?Validation.validateDateStr(f.start,'Início'):'',end=f.end?Validation.validateDateStr(f.end,'Fim'):'';
    const all=audit.concat(extra,created).map(e=>Object.assign({category:AdminAudit.category(e.action)},e))
      .filter(e=>(!type||e.category===type)&&(!start||dayOnly_(e.created_at)>=start)&&(!end||dayOnly_(e.created_at)<=end))
      .sort((a,b)=>String(b.created_at).localeCompare(String(a.created_at))||String(b.id).localeCompare(String(a.id)));
    const names=new Map(DB.readColumns('USERS',['user_id','name']).map(u=>[u.user_id,u.name]));
    const out=pageOf_(all,f,20);
    out.items=out.items.map(e=>({id:e.id,created_at:e.created_at,category:e.category,action:e.action,label:e.action_label,result:e.result,reason:e.reason||'',
      actor:e.actor_id===id?'A própria pessoa':(e.actor_id?(names.get(e.actor_id)||'Administrador'):'Sistema'),operation_id:e.operation_id||''}));
    return out;
  }
  function overview(compact){
    const users=DB.readAll('USERS'),context=CommercialPolicy.context(users,true),today=context.today;
    const pros=users.filter(user=>user.role==='professional'),clients=users.filter(user=>isCustomerAccount(user));
    const rows=pros.map(user=>CommercialPolicy.status(user,context));
    if(compact===true)return {clients:clients.length,professionals:pros.length,
      published:rows.filter(row=>row.published).length,paying:rows.filter(row=>row.financial==='confirmed').length,
      pending_approvals:pros.filter(user=>['pending','resubmitted'].includes(user.approval_status)).length,
      expired:rows.filter(row=>row.financial==='expired').length};
    const warningEnd=Utils.addDays(today,PlatformCommerce.settings().warning_days);
    const soon=pros.filter(user=>expiringSoon_(user.user_id,context,warningEnd)).length;
    const payments=DB.readAll('PLATFORM_PAYMENTS');
    const month=today.slice(0,7),validAmount=row=>Number.isSafeInteger(Number(row.amount_cents))?Number(row.amount_cents):0;
    const sum=(list,kind)=>list.filter(row=>row.kind===kind).reduce((total,row)=>total+validAmount(row),0);
    const monthlyPayments=payments.filter(row=>String(row.paid_date||'').slice(0,7)===month);
    const receipts=sum(payments,'receipt'),reversals=sum(payments,'reversal');
    const monthlyReceipts=sum(monthlyPayments,'receipt'),monthlyReversals=sum(monthlyPayments,'reversal');
    const adMonthly=monthlyPayments.filter(row=>row.product_type==='advertising');
    const adMonthlyReceipts=sum(adMonthly,'receipt'),adMonthlyReversals=sum(adMonthly,'reversal');
    const campaigns=DB.readColumns('AD_CAMPAIGNS',['status','payment_status']);
    const reviews=DB.readColumns('REVIEWS',['comment_status']);
    const operations=DB.readColumns('ADMIN_OPERATIONS',['status']);
    const pending=pros.filter(user=>['pending','resubmitted'].includes(user.approval_status)).length;
    const correctionRequested=pros.filter(user=>user.approval_status==='correction_requested').length;
    const pendingPayments=campaigns.filter(row=>row.status==='payment_pending'&&row.payment_status==='pending').length;
    const pendingCampaigns=campaigns.filter(row=>row.status==='approval_pending').length;
    const pendingReviews=reviews.filter(row=>row.comment_status==='reported').length;
    const failedOperations=operations.filter(row=>row.status==='pending').length;
    const months=new Map();
    const addMonth=(value)=>{const key=String(value||'').slice(0,7);if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(key))return null;
      if(!months.has(key))months.set(key,{month:key,clients:0,professionals:0,bookings:0,subscription_cents:0,advertising_cents:0});return months.get(key);};
    users.forEach(user=>{const m=addMonth(user.created_at);if(m){if(isCustomerAccount(user))m.clients++;if(user.role==='professional')m.professionals++;}});
    DB.readColumns('APPOINTMENTS',['created_at']).forEach(appointment=>{const m=addMonth(appointment.created_at);if(m)m.bookings++;});
    payments.forEach(payment=>{const m=addMonth(payment.paid_date);if(!m)return;
      const field=payment.product_type==='advertising'?'advertising_cents':'subscription_cents';
      m[field]+=(payment.kind==='reversal'?-1:payment.kind==='receipt'?1:0)*validAmount(payment);});
    const pendingActions=[
      {kind:'approvals',label:'Cadastros para analisar',count:pending,tab:'approvals',filter:'pending'},
      {kind:'corrections',label:'Correções aguardando profissional',count:correctionRequested,tab:'approvals',filter:'correction_requested'},
      {kind:'payments',label:'Pagamentos de publicidade pendentes',count:pendingPayments,tab:'advertising',filter:'payment_pending'},
      {kind:'campaigns',label:'Campanhas para aprovar',count:pendingCampaigns,tab:'advertising',filter:'approval_pending'},
      {kind:'reviews',label:'Comentários denunciados',count:pendingReviews,tab:'reviews',filter:'reported'},
      {kind:'expiring',label:'Contratações próximas do vencimento',count:soon,tab:'accounts',filter:'expiring'},
      {kind:'operations',label:'Operações para reconciliar',count:failedOperations,tab:'audit',filter:'pending'}
    ];
    return {clients:clients.length,professionals:pros.length,published:rows.filter(row=>row.published).length,
      paying:rows.filter(row=>row.financial==='confirmed').length,pending_approvals:pending,
      suspended:pros.filter(user=>user.approval_status==='suspended').length,
      blocked:users.filter(user=>user.status==='blocked').length,
      expired:rows.filter(row=>row.financial==='expired').length,expiring_soon:soon,
      trial:rows.filter(row=>row.financial==='trial').length,exempt:rows.filter(row=>row.financial==='exempt').length,
      pending_payments:pendingPayments,pending_campaigns:pendingCampaigns,pending_reviews:pendingReviews,pending_operations:failedOperations,
      received_cents:receipts,net_cents:receipts-reversals,
      monthly_received_cents:monthlyReceipts,monthly_net_cents:monthlyReceipts-monthlyReversals,
      monthly_subscription_cents:monthlyReceipts-monthlyReversals-adMonthlyReceipts+adMonthlyReversals,
      monthly_ad_cents:adMonthlyReceipts-adMonthlyReversals,accumulated_received_cents:receipts,
      pending_actions:pendingActions,monthly:[...months.values()].sort((a,b)=>a.month.localeCompare(b.month)).slice(-12),
      ad_received_cents:payments.filter(row=>row.product_type==='advertising'&&row.kind==='receipt').reduce((sum,row)=>sum+Number(row.amount_cents||0),0),
      ad_reversed_cents:payments.filter(row=>row.product_type==='advertising'&&row.kind==='reversal').reduce((sum,row)=>sum+Number(row.amount_cents||0),0)};
  }
  function detail(id){
    const user=Users.findById(id,true);if(!user)Utils.throwError('Conta não encontrada.','NOT_FOUND');
    const context=CommercialPolicy.context([user],true);
    const contracts=DB.readAll('PLATFORM_CONTRACTS').filter(row=>row.user_id===id).sort((a,b)=>b.created_at.localeCompare(a.created_at));
    const payments=DB.readAll('PLATFORM_PAYMENTS').filter(row=>row.user_id===id).sort((a,b)=>b.created_at.localeCompare(a.created_at));
    const future=DB.readColumns('APPOINTMENTS',['user_id','appointment_date','status']).filter(row=>row.user_id===id&&row.appointment_date>=context.today&&['scheduled','confirmed'].includes(row.status)).length;
    let history=[];
    try{
      if(typeof DB.readTailPage==='function'){
        history=DB.readTailPage('ADMIN_AUDIT',1,80).items.filter(r=>r.target_id===id).slice(0,15)
          .map(r=>({id:r.id,action:r.action,reason:r.reason,result:r.result,created_at:r.created_at}));
      }
    }catch(_){}
    return {user:safeUser(user,CommercialPolicy.status(user,context),context,commercialSettings(context)),contracts,payments,history,future_bookings:future,
      profile_ready:user.role==='professional'?CommercialPolicy.profileReady(user,context):null};
  }
  function finance(filters){
    const f=filters&&typeof filters==='object'&&!Array.isArray(filters)?filters:{};
    const start=f.start?Validation.validateDateStr(f.start,'Início'):'';
    const end=f.end?Validation.validateDateStr(f.end,'Fim'):'';
    if(start&&end&&end<start)Utils.throwError('Período inválido.','INVALID_DATE');
    const product=String(f.product_type||''),status=String(f.kind||f.status||''),method=String(f.method||'');
    if(product&&!['subscription','advertising'].includes(product)||status&&!['receipt','reversal'].includes(status)||
      method&&!['pix','cash','transfer','card','other'].includes(method))Utils.throwError('Filtro financeiro inválido.','INVALID_INPUT');
    const users=new Map(DB.readColumns('USERS',['user_id','name']).map(user=>[user.user_id,user.name]));
    const query=String(f.query||'').trim().toLocaleLowerCase('pt-BR').slice(0,100);
    const list=DB.readAll('PLATFORM_PAYMENTS').filter(row=>(!start||row.paid_date>=start)&&(!end||row.paid_date<=end))
      .filter(row=>!product||(row.product_type||'subscription')===product)
      .filter(row=>!status||row.kind===status).filter(row=>!method||row.method===method)
      .filter(row=>!f.user_id||row.user_id===f.user_id)
      .filter(row=>!query||String(users.get(row.user_id)||'').toLocaleLowerCase('pt-BR').includes(query))
      .map(row=>Object.assign({},row,{professional_name:users.get(row.user_id)||'Conta removida'}))
      .sort((a,b)=>b.created_at.localeCompare(a.created_at));
    const amount=row=>{const n=Number(row.amount_cents);return Number.isSafeInteger(n)&&n>=0?n:0;};
    const total=(rows,kind)=>rows.filter(row=>row.kind===kind).reduce((sum,row)=>sum+amount(row),0);
    const received=total(list,'receipt'),reversed=total(list,'reversal');
    const ads=list.filter(row=>row.product_type==='advertising');
    const adNet=total(ads,'receipt')-total(ads,'reversal');
    const campaigns=DB.readColumns('AD_CAMPAIGNS',['id','user_id','plan_name','price_cents','status','payment_status','created_at','start_date','end_date']);
    const campaignsById=new Map(campaigns.map(row=>[row.id,row]));
    const contractsById=new Map(DB.readColumns('PLATFORM_CONTRACTS',['id','plan','start_date','end_date'])
      .map(row=>[row.id,row]));
    const pending=campaigns.filter(row=>row.payment_status==='pending'&&row.status==='payment_pending')
      .filter(row=>(!start||row.created_at.slice(0,10)>=start)&&(!end||row.created_at.slice(0,10)<=end))
      .filter(row=>!product||product==='advertising').filter(row=>!f.user_id||row.user_id===f.user_id)
      .filter(row=>!query||String(users.get(row.user_id)||'').toLocaleLowerCase('pt-BR').includes(query));
    const result=page(list,f.page,f.limit);
    result.items=result.items.map(row=>{
      const product=row.product_type==='advertising'?campaignsById.get(row.product_id):contractsById.get(row.contract_id);
      return {...row,product_name:product?.plan_name||product?.plan||'',period_start:product?.start_date||'',period_end:product?.end_date||''};
    });
    return Object.assign(result,{summary:{received_cents:received,net_cents:received-reversed,
      subscription_cents:received-reversed-adNet,advertising_cents:adNet,reversed_cents:reversed,
      pending_count:pending.length,receipt_count:list.filter(row=>row.kind==='receipt').length,
      reversal_count:list.filter(row=>row.kind==='reversal').length},
      pending_items:pending.slice(0,20).map(row=>({id:row.id,professional_name:users.get(row.user_id)||'Conta removida',
        product_name:row.plan_name,amount_cents:Number(row.price_cents)||0,created_at:row.created_at,status:row.status}))});
  }
  function migration(){
    const users=DB.readAll('USERS').filter(user=>user.role==='professional'&&user.commercial_cohort!=='new');
    const future=DB.readColumns('APPOINTMENTS',['user_id','appointment_date','status']);
    const today=Utils.todayStr(),counts=new Map();
    future.filter(row=>row.appointment_date>=today&&['scheduled','confirmed'].includes(row.status))
      .forEach(row=>counts.set(row.user_id,(counts.get(row.user_id)||0)+1));
    return {active:CommercialPolicy.active(),total:users.length,unreviewed:users.filter(user=>user.commercial_cohort!=='reviewed'&&user.status==='active').length,
      items:users.map(user=>({user_id:user.user_id,name:user.name,email:user.email,currently_public:publicBefore(user),
        review_status:user.commercial_cohort||'unreviewed',approval_status:user.approval_status||'',future_bookings:counts.get(user.user_id)||0}))};
  }
  const cents_=value=>{const n=Number(value);return Number.isSafeInteger(n)&&n>0?n:null;};
  const daysBetween_=(from,to)=>Math.round((Date.parse(to+'T00:00:00Z')-Date.parse(from+'T00:00:00Z'))/86400000);
  /** Promotion slots already granted (distinct professionals holding a promotion contract). */
  function promotionSlots_(context,settings){
    const owners=new Set();
    if(context&&context.contracts&&typeof context.contracts.values==='function')
      for(const rows of context.contracts.values())for(const row of rows)if(row.kind==='promotion')owners.add(row.user_id);
    const limit=Number(settings.promo_limit)||0;
    return {granted:owners.size,limit,available:Math.max(0,limit-owners.size)};
  }
  function promotionOf_(contracts,context,settings,slots,regularOk){
    const offer=contracts.find(row=>row.kind==='promotion'&&row.status==='reserved');
    if(offer){
      const total=Number(String(offer.plan||'').split(':')[1])||0,price=cents_(offer.amount_cents);
      const used=contracts.filter(row=>row.kind==='paid'&&String(row.plan||'').startsWith('promo:'+offer.id+':')&&row.status!=='reversed').length;
      const remaining=Math.max(0,total-used);
      return {status:remaining>0?'granted':'completed',monthlyPriceCents:price,totalInstallments:total,usedInstallments:Math.min(used,total),
        remainingInstallments:remaining,grantedAt:String(offer.created_at||'').slice(0,10),offerId:offer.id};
    }
    const promoPrice=cents_(settings.promo_price_cents),months=Number(settings.promo_months)||0;
    if(settings.promo_enabled&&slots.available>0&&promoPrice&&months>0&&regularOk)
      return {status:'available',monthlyPriceCents:promoPrice,totalInstallments:months,usedInstallments:0,remainingInstallments:months,limit:slots.limit};
    if(settings.promo_enabled&&slots.available<=0)return {status:'sold_out'};
    return {status:'unavailable'};
  }
  function trialOf_(contracts,context,settings){
    const row=contracts.find(item=>item.kind==='trial');
    if(row){
      const today=context.today,start=row.start_date||'',end=row.end_date||'';
      let status='ended';
      if(['suspended'].includes(row.status))status='suspended';
      else if(row.status==='trial'&&start&&end)status=today<start?'scheduled':today<=end?'active':'ended';
      return {status,durationDays:start&&end?daysBetween_(start,end)+1:null,startsAt:start,endsAt:end,
        remainingDays:status==='active'?daysBetween_(today,end)+1:null};
    }
    const days=Number(settings.trial_days)||0;
    return settings.trial_enabled&&days>0?{status:'available',durationDays:days,startsAt:'',endsAt:'',remainingDays:null}:{status:'unavailable'};
  }
  /**
   * The one commercial picture of a professional (every screen, e-mail and the superadmin read from here): registration, publication,
   * subscription, payment, promotion, trial and onboarding are independent dimensions. Money is integer cents; time-based states are
   * computed from official dates at read time (configured timezone), so they stay correct without any write happening.
   */
  function commercialSummary_(user,context,status,settings,exp){
    const contracts=(context.contracts&&typeof context.contracts.get==='function'?context.contracts.get(user.user_id):null)||[];
    const legacy=!context.enabled&&user.commercial_cohort!=='new';
    const slots=promotionSlots_(context,settings),regular=cents_(settings.regular_amount_cents),today=context.today;
    const promotion=promotionOf_(contracts,context,settings,slots,!!regular),trial=trialOf_(contracts,context,settings);
    const financial=status.financial;
    const approval=user.approval_status||'pending',accountActive=(user.status||'active')==='active';
    const paidCount=contracts.filter(row=>row.kind==='paid'&&row.status!=='reversed').length;
    const promoRunning=promotion.status==='granted';
    const expected=promoRunning?promotion.monthlyPriceCents:regular;
    const expiring=!!exp.end&&!exp.renewed&&exp.end>=today&&exp.end<=Utils.addDays(today,Number(settings.warning_days)||0);
    const payable=!legacy&&accountActive&&!['rejected','suspended'].includes(approval)&&!['trial','exempt','suspended','scheduled','reversed'].includes(financial);
    const dueReason=payable&&['pending','expired'].includes(financial)?(financial==='expired'?'expired':'first'):payable&&financial==='confirmed'&&expiring?'renewal':'';
    const isDue=!!dueReason;
    const amountDue=isDue?expected:null;
    const installment=promoRunning?promotion.usedInstallments+1:0;
    const label=promoRunning?installment+'ª mensalidade promocional ('+installment+'/'+promotion.totalInstallments+')':'Mensalidade regular';
    const pixKey=String(settings.pix_key||'').trim();
    let pricingType='regular',current=regular;
    if(financial==='exempt'){pricingType='exempt';current=null;}
    else if(promoRunning){pricingType='promotional';current=promotion.monthlyPriceCents;}
    else if(financial==='trial'&&!paidCount)pricingType='trial';
    let nextDue=null;
    if(financial==='confirmed'&&exp.end)nextDue=Utils.addDays(exp.end,1);
    else if(financial==='trial'&&trial.endsAt)nextDue=Utils.addDays(trial.endsAt,1);
    else if(financial==='expired'&&exp.end)nextDue=Utils.addDays(exp.end,1);
    const nextPaymentCents=!legacy&&['confirmed','trial'].includes(financial)?expected:null;
    const business=[{key:'profile',label:'Informações profissionais',done:!!(user.name&&user.phone&&user.city&&user.state&&user.slug),target:'profile'},
      {key:'services',label:'Serviços cadastrados',done:!!(context.services&&context.services.has(user.user_id)),target:'services'},
      {key:'hours',label:'Horário de funcionamento',done:!!(context.hours&&context.hours.has(user.user_id)),target:'hours'}];
    const regularized=legacy||['confirmed','trial','exempt'].includes(financial);
    const steps={account:accountActive&&user.email_verified!=='pending',business:legacy||business.every(item=>item.done),
      approval:legacy||approval==='approved',commercial:regularized};
    const done=Object.values(steps).filter(Boolean).length;
    // Fase da conta: "activation" = ativação inicial ainda pendente (nunca foi regularizada); "renewal" = já operava (cadastro aprovado, negócio pronto) e agora tem renovação/regularização pendente
    // — recebe orientação comercial, nunca reinicia o onboarding; "regular" = tudo em dia; "legacy" = política comercial desligada para conta anterior a ela.
    const hadContract=['expired','suspended','reversed'].includes(financial);
    const phase=legacy?'legacy':done===4?'regular':(steps.account&&steps.business&&steps.approval&&hadContract)?'renewal':'activation';
    let next='none';
    if(!steps.account)next=user.email_verified==='pending'?'verify_email':'account_attention';
    else if(!steps.business)next='configure_'+business.find(item=>!item.done).key;
    else if(isDue&&amountDue)next='pay';
    else if(!steps.approval)next=['correction_requested','rejected'].includes(approval)?'fix_registration':'await_approval';
    else if(!steps.commercial)next='view_subscription';
    return {
      registration:{status:approval,account:user.status||'active'},
      publication:{status:status.published?'published':'not_published',reason:status.reason},
      subscription:{status:legacy?'unknown':financial,name:'Agenda de Cortes',pricingType,currentMonthlyPriceCents:current,
        regularMonthlyPriceCents:regular,nextDueOn:nextDue,expiresOn:exp.end||'',expiringSoon:expiring},
      promotion,trial,
      offer:{valid:!!regular,slots:{granted:slots.granted,limit:slots.limit}},
      payment:{isDue,reason:dueReason,status:isDue?(amountDue?'due':'config_incomplete'):'not_due',amountDueCents:amountDue,
        nextPaymentCents,label:isDue?label:'',reference:isDue?'ASSIN-'+String(user.user_id).replace(/[^A-Za-z0-9]/g,'').slice(-6).toUpperCase()+'-'+(paidCount+1):'',
        dueOn:isDue?(dueReason==='renewal'?nextDue:null):null,method:isDue&&amountDue&&pixKey?'pix':null,
        pix:isDue&&amountDue&&pixKey?{key:pixKey,receiver:String(settings.pix_receiver_name||''),instructions:settings.instructions||''}:null,
        supportWhatsapp:settings.platform_whatsapp||''},
      onboarding:{completed:done===4,completedSteps:done,totalSteps:4,steps,business,nextAction:next,
        legacy,phase,approvalState:approval,canResubmit:['correction_requested','rejected'].includes(approval)&&accountActive},
      generatedOn:today
    };
  }
  function noticeForUser(user){
    const context=CommercialPolicy.context([user],true),status=CommercialPolicy.status(user,context);
    const settings=PlatformCommerce.settings();
    const contracts=(context.contracts&&typeof context.contracts.get==='function'?context.contracts.get(user.user_id):null)||[];
    // Official dates only: the contract in force decides the expiry; a later (scheduled) one never hides or replaces it.
    const exp=CommercialPolicy.expiry(contracts,context);
    const expiresOn=exp.end;
    const expiringSoon=!!expiresOn&&!exp.renewed&&expiresOn>=context.today&&expiresOn<=Utils.addDays(context.today,settings.warning_days);
    const futureStarts=contracts.filter(row=>['confirmed','exempt','trial'].includes(row.status)&&row.start_date&&row.start_date>context.today)
      .map(row=>row.start_date).sort();
    const approval=user.approval_status||'pending';
    const missing=typeof CommercialPolicy.missingProfileItems==='function'?CommercialPolicy.missingProfileItems(user,context):[];
    const summary=commercialSummary_(user,context,status,settings,exp);
    return Object.assign(summary,{
      published:status.published,
      reason:status.reason,
      account_state:status.account_state||(user.status||'active'),
      approval:approval,
      registration_state:approval,
      approval_note:user.approval_note||'',
      approval_at:user.approval_at||'',
      payment_state:status.payment_state||(status.financial==='confirmed'?'confirmed':'pending'),
      financial:status.financial,
      contract_state:status.financial,
      profile_ready:!!status.profile_ready,
      missing_requirements:missing,
      can_resubmit:['correction_requested','rejected'].includes(approval)&&user.status==='active',
      message:status.published?'':settings.pending_message,
      instructions:summary.payment.pix?settings.instructions:'',
      pix_key:summary.payment.pix?summary.payment.pix.key:'',
      expires_on:expiresOn,
      starts_on:futureStarts[0]||'',
      expiring_soon:expiringSoon
    });
  }
  const PLAN_LABEL_=(plan,offers)=>{
    const parts=String(plan||'').split(':');
    if(parts[0]==='promo'){const total=Number(String(offers.get(parts[1])||'').split(':')[1])||0;return 'Mensalidade promocional '+parts[2]+(total?'/'+total:'');}
    if(parts[0]==='regular')return 'Mensalidade regular';
    return plan||'Mensalidade';
  };
  /** The professional's own subscription payments (never platform advertising, never other accounts). Loaded only when the screen asks. */
  function subscriptionHistory(token,page){
    const user=Auth.requireProfessional(token),size=10,current=Math.max(1,Math.min(1000,Math.floor(Number(page)||1)));
    const payments=DB.readColumns('PLATFORM_PAYMENTS',['id','user_id','contract_id','kind','amount_cents','method','paid_date','reference','related_payment_id','created_at','product_type'])
      .filter(row=>row.user_id===user.user_id&&(row.product_type||'subscription')==='subscription');
    const contracts=DB.readColumns('PLATFORM_CONTRACTS',['id','user_id','kind','plan','start_date','end_date']).filter(row=>row.user_id===user.user_id);
    const byId=new Map(contracts.map(row=>[row.id,row])),offers=new Map(contracts.filter(row=>row.kind==='promotion').map(row=>[row.id,row.plan]));
    const reversed=new Set(payments.filter(row=>row.kind==='reversal').map(row=>row.related_payment_id));
    const rows=payments.filter(row=>['receipt','reversal'].includes(row.kind))
      .sort((a,b)=>String(b.paid_date).localeCompare(String(a.paid_date))||String(b.created_at).localeCompare(String(a.created_at)))
      .map(row=>{const contract=byId.get(row.contract_id)||byId.get((payments.find(p=>p.id===row.related_payment_id)||{}).contract_id)||{};
        return {id:row.id,kind:row.kind,status:row.kind==='reversal'?'reversal':reversed.has(row.id)?'reversed':'confirmed',amount_cents:cents_(row.amount_cents)||0,
          paid_date:row.paid_date,method:row.method,reference:row.reference||'',label:PLAN_LABEL_(contract.plan,offers),
          period_start:contract.start_date||'',period_end:contract.end_date||''};});
    return {items:rows.slice((current-1)*size,current*size),page:current,total:rows.length,has_more:current*size<rows.length};
  }
  /** What a visitor may know before creating an account: configured conditions only, no individual grant, no commitment. */
  /** Granted/available promotion slots for the superadmin settings screen (counts only, no personal data). */
  function promotionSlots(){
    const owners=new Set(DB.readColumns('PLATFORM_CONTRACTS',['user_id','kind']).filter(row=>row.kind==='promotion').map(row=>row.user_id));
    const limit=Number(PlatformCommerce.settings().promo_limit)||0;
    return {granted:owners.size,limit,available:Math.max(0,limit-owners.size)};
  }
  function publicOffer(){
    const settings=PlatformCommerce.settings(),regular=cents_(settings.regular_amount_cents);
    if(!regular)return {valid:false};
    const owners=new Set(DB.readColumns('PLATFORM_CONTRACTS',['user_id','kind']).filter(row=>row.kind==='promotion').map(row=>row.user_id));
    const promoPrice=cents_(settings.promo_price_cents),months=Number(settings.promo_months)||0,limit=Number(settings.promo_limit)||0;
    let promotion={status:'unavailable'};
    if(settings.promo_enabled&&promoPrice&&months>0)promotion=owners.size<limit?{status:'available',monthlyPriceCents:promoPrice,months,limit}:{status:'sold_out'};
    const days=Number(settings.trial_days)||0;
    return {valid:true,regularMonthlyPriceCents:regular,trial:settings.trial_enabled&&days>0?{days}:null,promotion};
  }
  function professionalNotice(token){return noticeForUser(Auth.requireProfessional(token));}
  function resubmitRegistration(token){
    const initial=Auth.requireProfessional(token);
    Security.limit('pro_resubmit',initial.user_id,6,300,500);
    const lock=LockService.getScriptLock();
    if(!lock.tryLock(10000))Utils.throwError('Sistema ocupado. Tente novamente.','BUSY');
    try{
      const current=Auth.requireProfessional(token);
      const approval=current.approval_status||'pending';
      if(!['correction_requested','rejected'].includes(approval)){
        Utils.throwError('Seu cadastro já está em análise ou aprovado.','INVALID_STATE');
      }
      if(!current.name||!current.phone||!current.city||!current.state){
        Utils.throwError('Preencha nome, telefone comercial, estado (UF) e cidade na aba Perfil antes de reenviar.','INVALID_STATE');
      }
      const now=Utils.nowIso();
      if(!DB.updateRowByKey('USERS','user_id',current.user_id,{approval_status:'resubmitted',updated_at:now})){
        Utils.throwError('Conta não encontrada.','NOT_FOUND');
      }
      AdminAudit.record('registration_resubmitted',current.user_id,current.user_id,
        {approval:approval},{approval:'resubmitted'},'Cadastro revisado e reenviado pelo profissional','success','');
      SpreadsheetApp.flush();
      AppCache.invalidateUserProfile(current.user_id,current.slug,current.slug);
      if(typeof AppCache.bumpPlatformVersion==='function')AppCache.bumpPlatformVersion(['accounts']);
      const verified=Users.findById(current.user_id,true)||Object.assign({},current,{approval_status:'resubmitted',updated_at:now});
      return noticeForUser(verified);
    }finally{
      lock.releaseLock();
    }
  }
  function activate_(){
    DB.ensureInitialized();
    const lock=LockService.getScriptLock();if(!lock.tryLock(10000))Utils.throwError('Sistema ocupado.','BUSY');
    try {
      const properties=PropertiesService.getScriptProperties();
      if(properties.getProperty('COMMERCIAL_POLICY_ACTIVE')==='true')return {active:true};
      const id=properties.getProperty('SUPERADMIN_USER_ID'),admin=id&&Users.findById(id,true);
      if(!admin||admin.platform_role!=='superadmin'||admin.status!=='active'||!properties.getProperty('SUPERADMIN_TOTP_SECRET'))Utils.throwError('Superadmin não configurado.','INVALID_STATE');
      if(!DB.getSettings().commercial_settings_v1)Utils.throwError('Configuração comercial incompleta.','INVALID_STATE');
      const report=migration();
      if(report.unreviewed)Utils.throwError('Revise todos os profissionais legados antes da ativação.','MIGRATION_INCOMPLETE');
      if(DB.readAll('ADMIN_OPERATIONS').some(row=>row.status!=='committed'))Utils.throwError('Existem operações administrativas pendentes.','MIGRATION_INCOMPLETE');
      AdminAudit.record('commercial_activation',admin.user_id,'',{}, {active:true},'', 'success');
      SpreadsheetApp.flush();
      properties.setProperty('COMMERCIAL_POLICY_ACTIVE','true');
      AppCache.bumpPlatformVersion();
      return {active:true,professionals:report.total};
    }finally{lock.releaseLock();}
  }
  return {people,userSummary,userSection,overview,detail,finance,migration,professionalNotice,subscriptionHistory,publicOffer,promotionSlots,resubmitRegistration,noticeForUser,activate_,page};
})();
