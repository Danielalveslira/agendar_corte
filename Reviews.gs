/** Verified reviews; the appointment remains the source of eligibility. */
const Reviews = (()=>{
  const FIELDS=['technical','expectation','service','environment','hygiene','punctuality','value'];
  function scores(input){
    if(!input||typeof input!=='object'||Array.isArray(input))Utils.throwError('Notas inválidas.','INVALID_INPUT');
    const out={};let count=0;
    for(const field of FIELDS){
      const value=input[field];
      if(value===null||value===''||value===undefined){out[field]='';continue;}
      if(!Number.isInteger(value)||value<1||value>5)Utils.throwError('A nota deve estar entre 1 e 5.','INVALID_INPUT');
      out[field]=String(value);count++;
    }
    if(!count)Utils.throwError('Avalie pelo menos uma categoria.','INVALID_INPUT');
    return out;
  }
  /**
   * Single source of truth for what a comment is, in terms of consent + moderation. The client's consent (comment_public_opt_in) is a
   * precondition for every public state: a legacy row that says "public" without recorded consent is treated as private, never shown.
   *   none     no comment text           private  no consent (or consent withdrawn)
   *   pending  consent given, awaiting moderation       public   consent + approved
   *   reported consent + approved, then reported (hidden until the superadmin decides)    removed  taken down by moderation
   */
  function visibility(review){
    if(!review||!review.comment)return 'none';
    if(review.comment_status==='hidden')return 'removed';
    if(review.comment_public_opt_in!=='true')return 'private';
    if(review.comment_status==='public')return 'public';
    if(review.comment_status==='reported')return 'reported';
    return 'pending';
  }
  const WITHDRAWABLE=['public','pending','reported'];
  /** Nota de UMA categoria como a avaliação a guardou: inteiro 1..5, ou null quando o cliente não a avaliou (célula vazia ou inválida). Nunca 0, nunca NaN. */
  const score_=value=>{if(value===''||value===null||value===undefined)return null;const n=Number(value);return Number.isInteger(n)&&n>=1&&n<=5?n:null;};
  const scoresOf_=review=>Object.fromEntries(FIELDS.map(f=>[f,score_(review[f])]));
  /** Database.gs guards cells that start with = + - @ with a leading apostrophe (formula injection); the text a person typed is what we show. */
  const text_=value=>String(value==null?'':value).replace(/^'(?=\s*[=+@-])/,'');
  function client(token){const user=Auth.requireAuth(token);if(user.role!=='client')Utils.throwError('Somente clientes podem avaliar.','FORBIDDEN');return user;}
  function safe(review,appointment){return {id:review.id,appointment_id:review.appointment_id,scores:scoresOf_(review),
    average:Reputation.reviewAverage(review),
    comment:text_(review.comment),comment_status:review.comment_status,review_status:review.review_status,
    comment_public_opt_in:review.comment_public_opt_in==='true',visibility:visibility(review),can_withdraw:WITHDRAWABLE.includes(visibility(review)),
    created_at:review.created_at,updated_at:review.updated_at,eligible:appointment.status==='completed'};}
  function card(appointment,review,professional){
    return {appointment_id:appointment.appointment_id,service_name:appointment.service_name||'Serviço',date:appointment.appointment_date,
      professional:professional?{name:professional.name,photo_url:professional.photo_url||'',slug:professional.slug}:null,
      eligible:appointment.status==='completed',
      review:review?safe(review,appointment):null};}
  function source(userId,includeDetails,includeScores){
    const reviewFields=['id','appointment_id','client_user_id'];
    if(includeScores)reviewFields.push(...FIELDS,'comment','comment_status','comment_public_opt_in');
    const reviews=DB.readColumns('REVIEWS',reviewFields)
      .filter(row=>row.client_user_id===userId),byAppointment=new Map();
    reviews.forEach(row=>{if(!byAppointment.has(row.appointment_id))byAppointment.set(row.appointment_id,row);});
    const appointmentFields=includeDetails?['appointment_id','user_id','client_user_id','appointment_date','service_name','status','completed_at']:
      ['appointment_id','client_user_id','status'];
    const appointments=DB.readColumns('APPOINTMENTS',appointmentFields)
      .filter(row=>row.client_user_id===userId);
    const pending=appointments.filter(row=>row.status==='completed'&&!byAppointment.has(row.appointment_id));
    const history=appointments.filter(row=>byAppointment.has(row.appointment_id));
    const newest=(a,b)=>String(b.completed_at||b.appointment_date).localeCompare(String(a.completed_at||a.appointment_date))||
      String(b.appointment_id).localeCompare(String(a.appointment_id));
    if(includeDetails){pending.sort(newest);history.sort(newest);}
    return {pending,history,byAppointment};
  }
  function summaryForUser(userId){const data=source(userId,false,false);
    return {pending:data.pending.length,history:data.history.length};}
  function overview(token){const user=client(token);return summaryForUser(user.user_id);}
  function mine(token,kind,page){
    const user=client(token);if(!['history','pending'].includes(kind))Utils.throwError('Lista inválida.','INVALID_INPUT');
    const mode=kind,size=5,current=Math.max(1,Math.min(10000,Math.floor(Number(page)||1)));
    const data=source(user.user_id,true,mode==='history'),all=data[mode],slice=all.slice((current-1)*size,current*size);
    const pros=slice.length?DB.readColumns('USERS',['user_id','name','photo_url','slug']):[];
    const byPro=new Map(pros.map(row=>[row.user_id,row]));
    const items=slice.map(appointment=>({appointment_id:appointment.appointment_id,service_name:appointment.service_name||'Serviço',
      date:appointment.appointment_date,professional:byPro.has(appointment.user_id)?{
        name:byPro.get(appointment.user_id).name,photo_url:byPro.get(appointment.user_id).photo_url||'',slug:byPro.get(appointment.user_id).slug}:null,
      review_id:data.byAppointment.get(appointment.appointment_id)?.id||null,
      average:data.byAppointment.has(appointment.appointment_id)?Reputation.reviewAverage(data.byAppointment.get(appointment.appointment_id)):null,
      visibility:data.byAppointment.has(appointment.appointment_id)&&mode==='history'?visibility(data.byAppointment.get(appointment.appointment_id)):null}));
    return {kind:mode,items,page:current,has_more:current*size<all.length,total:all.length,
      summary:{pending:data.pending.length,history:data.history.length}};
  }
  function detail(token,appointmentId){const user=client(token);
    if(typeof appointmentId!=='string'||appointmentId.length>100||!appointmentId)Utils.throwError('Atendimento inválido.','INVALID_INPUT');
    const appointment=DB.readByKey('APPOINTMENTS','appointment_id',appointmentId);
    if(!appointment||appointment.client_user_id!==user.user_id)Utils.throwError('Atendimento não encontrado.','NOT_FOUND');
    const review=DB.readByKey('REVIEWS','appointment_id',appointmentId),professional=DB.readByKey('USERS','user_id',appointment.user_id);
    return card(appointment,review&&review.client_user_id===user.user_id?review:null,professional);
  }
  /** Segmentos da tela de moderação: a regra é por exceção — o comentário com consentimento já nasce público; aqui só se vê o que exige atenção. */
  const SEGMENTS=['all','published','private','flagged','hidden','invalid'];
  const REVIEW_SORTS={newest:(a,b)=>String(b.created_at).localeCompare(String(a.created_at))||String(a.id).localeCompare(String(b.id)),
    oldest:(a,b)=>String(a.created_at).localeCompare(String(b.created_at))||String(a.id).localeCompare(String(b.id)),
    lowest:(a,b)=>(Reputation.reviewAverage(a)??6)-(Reputation.reviewAverage(b)??6)||String(b.created_at).localeCompare(String(a.created_at))||String(a.id).localeCompare(String(b.id)),
    highest:(a,b)=>(Reputation.reviewAverage(b)??-1)-(Reputation.reviewAverage(a)??-1)||String(b.created_at).localeCompare(String(a.created_at))||String(a.id).localeCompare(String(b.id))};
  const inSegment_=(row,segment,validRow)=>{
    const v=visibility(row);
    if(segment==='published')return validRow&&v==='public';
    if(segment==='private')return row.review_status==='active'&&(v==='private'||v==='pending');
    if(segment==='flagged')return v==='reported';
    if(segment==='hidden')return v==='removed';
    if(segment==='invalid')return !validRow;
    return true;};
  function adminList(filters){
    const f=filters&&typeof filters==='object'&&!Array.isArray(filters)?filters:{};
    const size=Number(f.limit)===50?50:20,page=Math.max(1,Math.min(100000,Math.floor(Number(f.page)||1)));
    const segment=SEGMENTS.includes(f.segment)?f.segment:'all';
    const sortKey=Object.prototype.hasOwnProperty.call(REVIEW_SORTS,f.sort)?f.sort:'newest';
    const start=f.start?Validation.validateDateStr(f.start,'Início'):'';
    const end=f.end?Validation.validateDateStr(f.end,'Fim'):'';
    if(start&&end&&end<start)Utils.throwError('Período inválido.','INVALID_DATE');
    if(f.category&&!FIELDS.includes(f.category))Utils.throwError('Categoria inválida.','INVALID_INPUT');
    const stars=f.stars==null||f.stars===''?null:Number(f.stars);
    if(stars!==null&&(!Number.isInteger(stars)||stars<1||stars>5))Utils.throwError('Faixa de estrelas inválida.','INVALID_INPUT');
    const name=String(f.query||f.professional_name||'').trim().toLocaleLowerCase('pt-BR').slice(0,100);
    const users=new Map(DB.readColumns('USERS',['user_id','name','photo_url']).map(user=>[user.user_id,user]));
    const appointments=new Map(DB.readColumns('APPOINTMENTS',[
      'appointment_id','service_name','appointment_date','status','client_user_id','user_id'])
      .map(appointment=>[appointment.appointment_id,appointment]));
    const all=DB.readAll('REVIEWS');
    const isValid=row=>{const appointment=appointments.get(row.appointment_id);
      return row.review_status==='active'&&appointment?.status==='completed'&&appointment.client_user_id===row.client_user_id&&appointment.user_id===row.user_id;};
    const valid=all.filter(isValid);
    const averages=valid.map(row=>Reputation.reviewAverage(row)).filter(value=>value!==null);
    const counts={all:all.length,published:0,private:0,flagged:0,hidden:0,invalid:0};
    all.forEach(row=>{const ok=isValid(row);SEGMENTS.slice(1).forEach(key=>{if(inSegment_(row,key,ok))counts[key]++;});});
    const summary={average:averages.length?Math.round(averages.reduce((a,b)=>a+b,0)/averages.length*10)/10:null,
      count:valid.length,rated:averages.length,
      awaiting_reconciliation:all.filter(row=>row.comment&&row.comment_status==='private'&&row.comment_public_opt_in==='true').length,
      pending_comments:all.filter(row=>row.comment&&row.comment_status==='private'&&row.comment_public_opt_in==='true').length,
      reported:counts.flagged,exceptions:counts.flagged,
      with_comment:all.filter(row=>!!row.comment).length,
      positive_percent:averages.length?Math.round(averages.filter(value=>value>=4).length/averages.length*1000)/10:null};
    const rows=all.filter(row=>(!f.user_id||row.user_id===f.user_id)&&
      (!name||String(users.get(row.user_id)?.name||'').toLocaleLowerCase('pt-BR').includes(name))&&
      inSegment_(row,segment,isValid(row))&&
      (!f.comment_status||row.comment_status===f.comment_status)&&(!f.review_status||row.review_status===f.review_status)&&
      (!start||row.created_at.slice(0,10)>=start)&&(!end||row.created_at.slice(0,10)<=end)&&
      (!['yes','true'].includes(String(f.has_comment))||!!row.comment)&&
      (!['no','false'].includes(String(f.has_comment))||!row.comment)&&
      (!f.category||Number(row[f.category])>=1&&Number(row[f.category])<=5)&&
      (stars===null||Math.round(Reputation.reviewAverage(row)||0)===stars))
      .sort(REVIEW_SORTS[sortKey]);
    const frequencies=new Map();rows.forEach(row=>{const key=row.user_id+'|'+row.client_user_id;
      frequencies.set(key,(frequencies.get(key)||0)+1);});
    const items=rows.slice((page-1)*size,page*size).map(row=>{
      const professional=users.get(row.user_id),appointment=appointments.get(row.appointment_id);
      return {id:row.id,user_id:row.user_id,appointment_id:row.appointment_id,
        professional_name:professional?.name||'Conta removida',professional_photo_url:professional?.photo_url||'',
        service_name:appointment?.service_name||'Serviço',service_date:appointment?.appointment_date||'',
        average:Reputation.reviewAverage(row),
        scores:scoresOf_(row),comment:text_(row.comment),
        comment_status:row.comment_status,review_status:row.review_status,
        comment_public_opt_in:row.comment_public_opt_in==='true',visibility:visibility(row),created_at:row.created_at,valid:isValid(row),
        risk_note:(frequencies.get(row.user_id+'|'+row.client_user_id)||0)>3?'Avaliações frequentes da mesma conta; verificar contexto.':''};});
    const result={items,summary,counts,segment,sort:sortKey,limit:size,page,pages:Math.max(1,Math.ceil(rows.length/size)),total:rows.length};
    if(f.analytics===true)result.analytics=analytics_(valid,all,users);
    return result;
  }
  /** Reputação com denominadores explícitos: nada é "percentual" sem dizer sobre quantas avaliações. Profissionais só entram com 3 avaliações ou mais. */
  function analytics_(valid,all,users){
    const rated=valid.filter(row=>Reputation.reviewAverage(row)!==null);
    const distribution={1:0,2:0,3:0,4:0,5:0};rated.forEach(row=>{distribution[Math.min(5,Math.max(1,Math.round(Reputation.reviewAverage(row))))]++;});
    const categories=FIELDS.map(field=>{const values=valid.map(row=>score_(row[field])).filter(value=>value!==null);
      return {field,count:values.length,average:values.length?Math.round(values.reduce((a,b)=>a+b,0)/values.length*10)/10:null};});
    const vis=key=>all.filter(row=>visibility(row)===key).length;
    const byPro=new Map();rated.forEach(row=>{const entry=byPro.get(row.user_id)||{user_id:row.user_id,count:0,sum:0};entry.count++;entry.sum+=Reputation.reviewAverage(row);byPro.set(row.user_id,entry);});
    const ranking=[...byPro.values()].filter(entry=>entry.count>=3).map(entry=>({user_id:entry.user_id,name:users.get(entry.user_id)?.name||'Conta removida',count:entry.count,average:Math.round(entry.sum/entry.count*10)/10}))
      .sort((a,b)=>b.average-a.average||b.count-a.count||String(a.user_id).localeCompare(String(b.user_id)));
    return {denominators:{all:all.length,valid:valid.length,rated:rated.length},distribution,categories,
      comments:{with_comment:all.filter(row=>!!row.comment).length,public:vis('public'),private:vis('private')+vis('pending'),flagged:vis('reported'),hidden:vis('removed')},
      best:ranking.slice(0,5),attention:ranking.slice(-5).reverse().filter(entry=>entry.average<4),minimum_reviews:3};
  }
  function history(id){return DB.readAll('REVIEW_CHANGES').filter(row=>row.review_id===id)
    .sort((a,b)=>b.created_at.localeCompare(a.created_at)).slice(0,50);}
  function save(token,appointmentId,payload){
    const user=client(token);Security.limit('review',user.user_id,10,600,100);
    if(typeof appointmentId!=='string'||appointmentId.length>100||!appointmentId)Utils.throwError('Atendimento inválido.','INVALID_INPUT');
    const proposed=scores(payload&&payload.scores),comment=Validation.sanitizeText(payload&&payload.comment||'',1000),
      optIn=comment&&payload&&payload.comment_public_opt_in===true?'true':'false';
    const lock=LockService.getScriptLock();if(!lock.tryLock(10000))Utils.throwError('Sistema ocupado.','BUSY');
    let stored,professionalId,replayed=false;
    try{
      const appointment=DB.readByKey('APPOINTMENTS','appointment_id',appointmentId);
      if(!appointment||appointment.client_user_id!==user.user_id)Utils.throwError('Atendimento não encontrado.','NOT_FOUND');
      const existing=DB.readByKey('REVIEWS','appointment_id',appointment.appointment_id);
      professionalId=appointment.user_id;
      if(existing){
        if(existing.client_user_id!==user.user_id||existing.user_id!==professionalId)Utils.throwError('Avaliação inconsistente.','INVALID_STATE');
        const identical=FIELDS.every(field=>existing[field]===proposed[field])&&text_(existing.comment)===comment&&
          existing.comment_public_opt_in===optIn;
        if(!identical)Utils.throwError('Este atendimento já foi avaliado. A avaliação é definitiva.','ALREADY_REVIEWED');
        stored=safe(existing,appointment);replayed=true;Reputation.invalidate(professionalId);
      }else{
        if(appointment.status!=='completed')Utils.throwError('Somente atendimentos concluídos podem ser avaliados.','INVALID_STATUS');
        const now=Utils.nowIso();
        const row={id:Utils.generateId('rev'),appointment_id:appointment.appointment_id,user_id:appointment.user_id,
          client_user_id:user.user_id,...proposed,comment,comment_status:optIn==='true'?'public':'private',review_status:'active',created_at:now,updated_at:now,
          comment_public_opt_in:optIn};
        // Política: comentário com consentimento público explícito é publicado já na gravação (sem aprovação do superadmin); sem consentimento fica privado.
        // O estado vem do servidor, nunca do navegador. Reputation.invalidate renova reputação, catálogo e análises (versão da plataforma).
        DB.appendRows('REVIEWS',[row]);SpreadsheetApp.flush();Reputation.invalidate(professionalId);
        stored=safe(row,appointment);
      }
    }finally{lock.releaseLock();}
    let reputation=null;try{reputation=Reputation.summary(professionalId);}catch(_){console.warn(JSON.stringify({event:'review_reputation_refresh_failed'}));}
    return {review:stored,professional_id:professionalId,reputation,replayed};
  }
  /* ---------- Reconciliação de comentários antigos (estavam "aguardando aprovação") ----------
   * Antes da política de publicação automática, um comentário com consentimento público era gravado como privado e esperava o superadmin.
   * Esses registros continuam privados até esta reconciliação, que NÃO roda sozinha: só por chamada explícita, em lotes, com dry-run por padrão.
   * Elegível: avaliação ativa de atendimento concluído do próprio par cliente/profissional, comentário não vazio, consentimento vigente,
   * comment_status 'private' e NENHUM registro em REVIEW_CHANGES (qualquer moderação, denúncia ou retirada torna o histórico ambíguo: não republica).
   * Idempotente (id do registro de mudança = 'rvc_reconcile_'+id da avaliação) e auditável (REVIEW_CHANGES + AdminAudit). */
  function reconcileClassify_(review,appointment,changed){
    if(!review.comment)return 'sem_comentario';
    if(review.comment_public_opt_in!=='true')return 'sem_consentimento';
    if(review.review_status!=='active')return 'avaliacao_invalida';
    if(!appointment||appointment.status!=='completed'||appointment.client_user_id!==review.client_user_id||appointment.user_id!==review.user_id)return 'atendimento_invalido';
    if(review.comment_status==='public')return 'ja_publicada';
    if(review.comment_status==='hidden')return 'ocultada_pela_moderacao';
    if(review.comment_status==='reported')return 'denunciada';
    if(review.comment_status!=='private')return 'estado_desconhecido';
    if(changed.has(review.id))return 'historico_ambiguo';
    return 'elegivel';
  }
  function reconcileLegacy(options){
    const o=options&&typeof options==='object'?options:{},apply=o.apply===true,limit=Math.max(1,Math.min(200,Math.floor(Number(o.limit)||50)));
    const appointments=new Map(DB.readColumns('APPOINTMENTS',['appointment_id','user_id','client_user_id','status']).map(a=>[a.appointment_id,a]));
    const changed=new Set(DB.readColumns('REVIEW_CHANGES',['review_id']).map(r=>r.review_id));
    const excluded={},eligible=[];
    DB.readAll('REVIEWS').forEach(review=>{
      const kind=reconcileClassify_(review,appointments.get(review.appointment_id),changed);
      if(kind==='elegivel')eligible.push(review);else excluded[kind]=(excluded[kind]||0)+1;
    });
    const report={dry_run:!apply,eligible:eligible.length,excluded,batch:0,applied:0,remaining:eligible.length};
    if(!apply)return report;
    const actor=String(o.actor_id||'system'),lock=LockService.getScriptLock();if(!lock.tryLock(10000))Utils.throwError('Sistema ocupado.','BUSY');
    try{
      const touched=new Set(),changedNow=new Set(DB.readColumns('REVIEW_CHANGES',['review_id']).map(r=>r.review_id));
      eligible.slice(0,limit).forEach(candidate=>{
        const review=DB.readByKey('REVIEWS','id',candidate.id);   // reconfere sob o bloqueio: nada posterior pode ser sobrescrito
        if(!review||reconcileClassify_(review,appointments.get(review.appointment_id),changedNow)!=='elegivel')return;
        const id='rvc_reconcile_'+review.id,before={comment_status:review.comment_status},after={comment_status:'public'};
        if(!DB.readByKey('REVIEW_CHANGES','id',id)){DB.appendRows('REVIEW_CHANGES',[{id,review_id:review.id,actor_id:actor,action:'reconcile_public',
          before_json:JSON.stringify(before),after_json:JSON.stringify(after),reason:'Reconciliação: comentário antigo com consentimento público vigente.',created_at:Utils.nowIso()}]);}
        DB.updateRowByKey('REVIEWS','id',review.id,{...after,updated_at:Utils.nowIso()});SpreadsheetApp.flush();
        touched.add(review.user_id);report.applied++;
      });
      touched.forEach(userId=>Reputation.invalidate(userId));
      if(report.applied)AdminAudit.record('review_reconcile_public',actor,'',{eligible:report.eligible},{applied:report.applied},'Reconciliação de comentários antigos','success','reconcile_'+Utils.nowIso());
    }finally{lock.releaseLock();}
    report.batch=Math.min(limit,eligible.length);report.remaining=Math.max(0,eligible.length-report.applied);
    return report;
  }
  /** Desfaz a reconciliação só onde nada mudou depois: o comentário precisa continuar 'public' e a reconciliação ser o último registro dele. */
  function rollbackReconciliation(options){
    const o=options&&typeof options==='object'?options:{},apply=o.apply===true,actor=String(o.actor_id||'system');
    const byReview=new Map();
    DB.readAll('REVIEW_CHANGES').forEach(row=>{(byReview.get(row.review_id)||byReview.set(row.review_id,[]).get(row.review_id)).push(row);});
    const result={dry_run:!apply,revertable:0,skipped_changed_later:0,reverted:0};
    const lock=LockService.getScriptLock();if(apply&&!lock.tryLock(10000))Utils.throwError('Sistema ocupado.','BUSY');
    try{
      byReview.forEach((rows,reviewId)=>{
        const mine=rows.find(r=>r.action==='reconcile_public');if(!mine)return;
        const review=DB.readByKey('REVIEWS','id',reviewId);
        const later=rows.some(r=>r.action!=='reconcile_public'&&String(r.created_at)>=String(mine.created_at)&&r.action!=='rollback_reconcile');
        if(!review||review.comment_status!=='public'||later||rows.some(r=>r.action==='rollback_reconcile')){result.skipped_changed_later++;return;}
        result.revertable++;
        if(!apply)return;
        DB.updateRowByKey('REVIEWS','id',reviewId,{comment_status:'private',updated_at:Utils.nowIso()});SpreadsheetApp.flush();
        DB.appendRows('REVIEW_CHANGES',[{id:'rvc_rollback_'+reviewId,review_id:reviewId,actor_id:actor,action:'rollback_reconcile',
          before_json:JSON.stringify({comment_status:'public'}),after_json:JSON.stringify({comment_status:'private'}),reason:'Reversão da reconciliação.',created_at:Utils.nowIso()}]);
        SpreadsheetApp.flush();Reputation.invalidate(review.user_id);result.reverted++;
      });
    }finally{if(apply)lock.releaseLock();}
    return result;
  }
  function moderationPatch_(action){return action==='publish_comment'?{comment_status:'public'}:
    action==='hide_comment'?{comment_status:'hidden'}:action==='invalidate'?{review_status:'invalid'}:{review_status:'active'};}
  function applyModeration_(journal){
    const payload=JSON.parse(journal.payload_json),review=DB.readByKey('REVIEWS','id',journal.target_id);
    if(!review)Utils.throwError('Avaliação não encontrada.','NOT_FOUND');
    const before=JSON.parse(journal.before_json||'{}'),patch=moderationPatch_(payload.action);
    // Admin approval never replaces the client's consent: a withdrawal that landed after the intent was recorded wins, and is never undone.
    if(payload.action==='publish_comment'&&(review.comment_public_opt_in!=='true'||!review.comment||review.review_status!=='active')){
      DB.updateRowByKey('ADMIN_OPERATIONS','id',journal.id,{status:'failed',stage:'consent_missing',
        result_json:JSON.stringify({id:review.id,refused:'consent'}),updated_at:Utils.nowIso()});SpreadsheetApp.flush();
      Utils.throwError('Comentário sem autorização pública.','FORBIDDEN');
    }
    const key=Object.keys(patch)[0];
    if(review[key]!==before[key]&&review[key]!==patch[key])Utils.throwError('Avaliação alterada após a operação.','CONFLICT');
    if(!DB.readByKey('REVIEW_CHANGES','id','rvc_'+journal.id)){
      DB.appendRows('REVIEW_CHANGES',[{id:'rvc_'+journal.id,review_id:review.id,actor_id:journal.actor_id,
        action:payload.action,before_json:journal.before_json,after_json:JSON.stringify(patch),
        reason:payload.reason,created_at:Utils.nowIso()}]);SpreadsheetApp.flush();
    }
    if(review[key]!==patch[key]){
      DB.updateRowByKey('REVIEWS','id',review.id,{...patch,updated_at:Utils.nowIso()});SpreadsheetApp.flush();
    }
    Reputation.invalidate(review.user_id);
    AppCache.bumpPlatformVersion(['reputation','catalog','analytics']);
    DB.updateRowByKey('ADMIN_OPERATIONS','id',journal.id,{stage:'applied',updated_at:Utils.nowIso()});SpreadsheetApp.flush();
    if(!DB.readColumns('ADMIN_AUDIT',['operation_id']).some(row=>row.operation_id===journal.id)){
      AdminAudit.record('review_'+payload.action,journal.actor_id,review.user_id,before,patch,payload.reason,'success',journal.id);
      SpreadsheetApp.flush();
    }
    const result={id:review.id,action:payload.action};
    DB.updateRowByKey('ADMIN_OPERATIONS','id',journal.id,{status:'committed',stage:'done',
      result_json:JSON.stringify(result),updated_at:Utils.nowIso()});SpreadsheetApp.flush();
    AppCache.bumpPlatformVersion(['reputation','catalog','analytics']);
    return result;
  }
  function moderate(token,adminToken,operationId,id,action,reason){
    const actor=AdminAuth.requireAdmin(token,adminToken,true);
    if(typeof operationId!=='string'||!/^[A-Za-z0-9_-]{16,80}$/.test(operationId)||
      typeof id!=='string'||id.length<3||id.length>100||
      !['publish_comment','hide_comment','invalidate','restore'].includes(action))Utils.throwError('Operação inválida.','INVALID_INPUT');
    const why=Validation.sanitizeText(reason||'',500);
    if(['hide_comment','invalidate'].includes(action)&&why.length<5)Utils.throwError('Informe o motivo.','INVALID_INPUT');
    const journalId='review_'+operationId,payload=JSON.stringify({action,reason:why});
    const lock=LockService.getScriptLock();if(!lock.tryLock(10000))Utils.throwError('Sistema ocupado.','BUSY');
    try{
      let journal=DB.readByKey('ADMIN_OPERATIONS','id',journalId);
      if(journal){
        if(journal.actor_id!==actor.user_id||journal.target_id!==id||journal.action!=='review_moderate'||
          journal.payload_json!==payload)Utils.throwError('Identificador de operação reutilizado.','REQUEST_USED');
        if(journal.status==='committed')return JSON.parse(journal.result_json||'{}');
      }else{
        if(DB.readColumns('ADMIN_OPERATIONS',['target_id','action','status']).some(row=>row.target_id===id&&
          row.action==='review_moderate'&&row.status==='pending'))Utils.throwError('Moderação anterior pendente.','OPERATION_PENDING');
        const review=DB.readByKey('REVIEWS','id',id);if(!review)Utils.throwError('Avaliação não encontrada.','NOT_FOUND');
        if(action==='publish_comment'&&(!review.comment||review.comment_public_opt_in!=='true'||review.review_status!=='active'))
          Utils.throwError('Comentário sem autorização pública.','FORBIDDEN');
        if(action==='hide_comment'&&!review.comment)Utils.throwError('Comentário inexistente.','INVALID_STATE');
        const patch=moderationPatch_(action);
        const before={comment_status:review.comment_status,review_status:review.review_status};
        if(Object.keys(patch).every(key=>review[key]===patch[key])){
          const result={id,unchanged:true};
          DB.appendRows('ADMIN_OPERATIONS',[{id:journalId,actor_id:actor.user_id,target_id:id,
            action:'review_moderate',payload_json:payload,before_json:JSON.stringify(before),
            status:'committed',stage:'done',result_json:JSON.stringify(result),created_at:Utils.nowIso(),updated_at:Utils.nowIso()}]);
          SpreadsheetApp.flush();return result;
        }
        journal={id:journalId,actor_id:actor.user_id,target_id:id,action:'review_moderate',payload_json:payload,
          before_json:JSON.stringify(before),status:'pending',stage:'intent',result_json:'',
          created_at:Utils.nowIso(),updated_at:Utils.nowIso()};
        DB.appendRows('ADMIN_OPERATIONS',[journal]);SpreadsheetApp.flush();
      }
      return applyModeration_(journal);
    }finally{lock.releaseLock();}
  }
  function reconcilePending_(){
    const pending=DB.readAll('ADMIN_OPERATIONS').filter(row=>row.action==='review_moderate'&&row.status==='pending').slice(0,20);
    const report={reconciled:0,failed:0};
    for(const entry of pending){
      const lock=LockService.getScriptLock();if(!lock.tryLock(10000)){report.failed++;continue;}
      try{const journal=DB.readByKey('ADMIN_OPERATIONS','id',entry.id);
        if(journal&&journal.status==='pending'){
          const actor=Users.findById(journal.actor_id,true),adminId=PropertiesService.getScriptProperties().getProperty('SUPERADMIN_USER_ID');
          if(!actor||actor.user_id!==adminId||actor.platform_role!=='superadmin'||actor.status!=='active')
            throw new Error('ADMIN_BINDING_INVALID');
          applyModeration_(journal);report.reconciled++;
        }
      }catch(_){report.failed++;console.warn(JSON.stringify({event:'review_reconcile_failed',operation_id:entry.id}));}
      finally{lock.releaseLock();}
    }
    return report;
  }
  function report(token,id,reason){
    const user=Auth.requireAuth(token);Security.limit('review_report',user.user_id,5,3600,100);
    const why=Validation.sanitizeText(reason||'',500);if(why.length<5)Utils.throwError('Informe o motivo.','INVALID_INPUT');
    const lock=LockService.getScriptLock();if(!lock.tryLock(10000))Utils.throwError('Sistema ocupado.','BUSY');
    try{const review=DB.readByKey('REVIEWS','id',id);
      if(!review||visibility(review)!=='public')Utils.throwError('Comentário indisponível.','NOT_FOUND');
      // The reviewed professional cannot take down a public comment about themselves; moderation belongs to the superadmin.
      if(review.user_id===user.user_id)Utils.throwError('Você não pode denunciar um comentário sobre o seu próprio atendimento.','FORBIDDEN');
      DB.appendRows('REVIEW_CHANGES',[{id:Utils.generateId('rvc'),review_id:id,actor_id:user.user_id,action:'report',
        before_json:JSON.stringify({comment_status:'public'}),after_json:JSON.stringify({comment_status:'reported'}),reason:why,created_at:Utils.nowIso()}]);
      DB.updateRowByKey('REVIEWS','id',id,{comment_status:'reported',updated_at:Utils.nowIso()});SpreadsheetApp.flush();
      Reputation.invalidate(review.user_id);return {reported:true};}finally{lock.releaseLock();}
  }
  const round1=value=>Math.round(value*10)/10;
  const newest=(a,b)=>String(b.review.created_at).localeCompare(String(a.review.created_at))||String(b.review.id).localeCompare(String(a.review.id));
  function reviewsOf_(userId,columns){
    const reviews=DB.readColumns('REVIEWS',columns).filter(row=>row.user_id===userId);
    if(!reviews.length)return [];
    const appointments=DB.readColumns('APPOINTMENTS',['appointment_id','user_id','client_user_id','status']).filter(row=>row.user_id===userId);
    return Reputation.eligible(userId,reviews,new Map(appointments.map(a=>[a.appointment_id,a])));
  }
  /**
   * Public reviews page. Anyone may read it (no session), so the response is built to be safe by construction: aggregates from the shared
   * reputation summary plus only comments that are active + client-consented + approved. Each item carries nothing but an opaque review id
   * (needed to report it), the day, the individual score and the text — never a name, photo, e-mail, phone, account or appointment id.
   * Sorting happens here, over every eligible comment, before pagination; ties break by date then id so pages never repeat or skip.
   * Comment text is deliberately not cached: a consent withdrawal must take effect on the very next read even if CacheService fails.
   */
  function publicPage(slug,sort,page){
    const wanted=String(slug==null?'':slug).trim();
    if(!wanted||wanted.length>100)Utils.throwError('Profissional indisponível.','NOT_FOUND');
    const mode=sort==null||sort===''?'recent':sort;
    if(!['recent','high','low'].includes(mode))Utils.throwError('Ordenação inválida.','INVALID_INPUT');
    const size=5,current=Math.max(1,Math.min(10000,Math.floor(Number(page)||1)));
    const user=Users.resolvePublicProfessional(wanted);
    if(!user)Utils.throwError('Profissional indisponível.','NOT_FOUND');
    const stats=Reputation.publicView(Reputation.summary(user.user_id));
    let rows=[];
    if(stats.count)rows=reviewsOf_(user.user_id,['id','appointment_id','user_id','client_user_id',...FIELDS,'comment','comment_status','comment_public_opt_in','review_status','created_at'])
      .filter(row=>visibility(row.review)==='public');
    const cmp=mode==='high'?(a,b)=>b.mean-a.mean||newest(a,b):mode==='low'?(a,b)=>a.mean-b.mean||newest(a,b):newest;
    rows.sort(cmp);
    const items=rows.slice((current-1)*size,current*size).map(({review,mean})=>({id:review.id,date:String(review.created_at||'').slice(0,10),
      average:round1(mean),text:text_(review.comment)}));
    return {professional:{slug:user.slug,name:user.name,specialty:user.specialty||''},summary:stats,
      comments:{items,total:rows.length,page:current,has_more:current*size<rows.length,sort:mode},
      state:!stats.count?'no_reviews':rows.length?'ok':'no_public_comments'};
  }
  /**
   * Client takes a comment back to private after sending it. Consent flips to false, the comment leaves every public query, the scores and
   * the text are untouched (so the reputation average does not move), and the change is logged in REVIEW_CHANGES. Never reversible by the
   * professional or by a pending moderation approval (applyModeration_ re-checks consent). Idempotent.
   */
  function withdrawPublic(token,appointmentId){
    const user=client(token);Security.limit('review_privacy',user.user_id,10,600,50);
    if(typeof appointmentId!=='string'||appointmentId.length>100||!appointmentId)Utils.throwError('Atendimento inválido.','INVALID_INPUT');
    const lock=LockService.getScriptLock();if(!lock.tryLock(10000))Utils.throwError('Sistema ocupado.','BUSY');
    let stored,professionalId,changed=false;
    try{
      const appointment=DB.readByKey('APPOINTMENTS','appointment_id',appointmentId);
      if(!appointment||appointment.client_user_id!==user.user_id)Utils.throwError('Avaliação não encontrada.','NOT_FOUND');
      const review=DB.readByKey('REVIEWS','appointment_id',appointment.appointment_id);
      if(!review||review.client_user_id!==user.user_id||review.user_id!==appointment.user_id)Utils.throwError('Avaliação não encontrada.','NOT_FOUND');
      professionalId=review.user_id;
      if(review.comment_public_opt_in==='true'||['public','reported'].includes(review.comment_status)){
        const before={comment_status:review.comment_status,comment_public_opt_in:review.comment_public_opt_in};
        const after={comment_status:review.comment_status==='hidden'?'hidden':'private',comment_public_opt_in:'false'};
        // Privacy first: the flag is written before the audit row, so a failure in between can only leave the comment more private.
        DB.updateRowByKey('REVIEWS','id',review.id,{...after,updated_at:Utils.nowIso()});SpreadsheetApp.flush();
        DB.appendRows('REVIEW_CHANGES',[{id:Utils.generateId('rvc'),review_id:review.id,actor_id:user.user_id,action:'withdraw_consent',
          before_json:JSON.stringify(before),after_json:JSON.stringify(after),reason:'Cliente tornou o comentário privado.',created_at:Utils.nowIso()}]);
        SpreadsheetApp.flush();changed=true;
        Reputation.invalidate(professionalId);
        stored=safe({...review,...after},appointment);
      }else stored=safe(review,appointment);
    }finally{lock.releaseLock();}
    return {changed,review:stored,professional_id:professionalId};
  }
  /**
   * Reputation screen for the signed-in professional. The owner is always the session user (no id comes from the request). Totals and
   * category averages are Reputation.summary (same numbers as the public profile and the AI). The professional sees every comment written
   * about them — including the ones the client kept private — each labelled with its real state, and never who wrote it.
   */
  function forProfessional(token,page,filter,sort){
    const user=Auth.requireProfessional(token),size=5,current=Math.max(1,Math.min(10000,Math.floor(Number(page)||1)));
    const mode=filter==null||filter===''?'all':filter;
    if(!['all','public','private'].includes(mode))Utils.throwError('Filtro inválido.','INVALID_INPUT');
    // Mesmos nomes da página pública. A ordem vale para TODAS as avaliações elegíveis do filtro, antes de paginar; empate → mais recente.
    const order=sort==null||sort===''?'recent':sort;
    if(!['recent','high','low'].includes(order))Utils.throwError('Ordenação inválida.','INVALID_INPUT');
    const base=Reputation.summary(user.user_id);
    const all=reviewsOf_(user.user_id,['id','appointment_id','user_id','client_user_id',...FIELDS,'comment','comment_status','comment_public_opt_in','review_status','created_at'])
      .sort(newest).map(row=>({...row,visibility:visibility(row.review)}));
    const isPublic=v=>['public','pending','reported'].includes(v);
    const rows=(mode==='all'?all:all.filter(row=>mode==='public'?isPublic(row.visibility):row.visibility==='private')).slice();
    if(order!=='recent')rows.sort(order==='high'?(a,b)=>b.mean-a.mean||newest(a,b):(a,b)=>a.mean-b.mean||newest(a,b));
    const items=rows.slice((current-1)*size,current*size).map(({review,mean,visibility:vis})=>({
      id:review.id,date:String(review.created_at||'').slice(0,10),average:round1(mean),
      scores:scoresOf_(review),
      comment:vis==='removed'?'':text_(review.comment),visibility:vis}));
    return {summary:{count:base.count,average:base.average,distribution:base.distribution,
      categories:Object.fromEntries(FIELDS.map(f=>[f,{average:base.categories[f].average,count:base.categories[f].count}])),
      filters:{all:all.length,public:all.filter(r=>isPublic(r.visibility)).length,private:all.filter(r=>r.visibility==='private').length}},
      items,filter:mode,sort:order,page:current,total:rows.length,has_more:current*size<rows.length};
  }
  return {overview,summaryForUser,mine,detail,save,moderate,reconcilePending_,reconcileLegacy,rollbackReconciliation,adminList,history,report,forProfessional,publicPage,withdrawPublic,visibility,FIELDS};
})();
