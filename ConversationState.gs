/** Durable checkpoint for pending operations and the most recent mutation receipt.
 * Caller owns the conversation lease; global lock protects bounded property storage.
 * No chat transcript, credentials or customer contact data are persisted here.
 */
const ConversationState = (function () {
  const PREFIX = 'chat_v4_checkpoint_';
  const TTL = 20 * 60 * 1000;
  const MAX_RECORDS = 60;
  function session(token, user) {return user ? Security.digest(token) : null;}
  function load(id) {
    const raw = PropertiesService.getScriptProperties().getProperty(PREFIX + id);
    if (!raw) return null;
    const record = JSON.parse(raw);
    return record.until > Date.now() ? record : null;
  }
  /** A durable proposal is only honoured while it is bound to this conversation, client and professional. Expiry is enforced by the
   *  conversation (which tells the client the proposal expired) before anything can be written. */
  function bound(state, id) {
    const p = state && state.pending;
    if (!p) return state;
    const invalid = typeof p !== 'object' || typeof p.id !== 'string' || typeof p.expires !== 'number' ||
      (p.conversationId && id && p.conversationId !== id) ||
      (p.owner && state.owner && p.owner !== state.owner) ||
      (p.contextSlug && state.slug && p.contextSlug !== state.slug);
    if (invalid) state.pending = null;
    return state;
  }
  function recover(cached, record, id) {
    if (!record) {
      if (cached) cached.pending = null; // cache cannot authorize a write
      return cached;
    }
    if (!cached || cached.revision < record.revision) {
      return bound(Object.assign({history:[], filters:{}, intent:'book'}, record.state, {
        revision:record.revision, lastId:record.lastId, lastResult:record.lastResult
      }), id);
    }
    if (cached.revision === record.revision) cached.pending = record.state.pending;
    else cached.pending = null;
    return bound(cached, id);
  }
  function save(id, state, result) {
    if(!state.pending&&!result.changed&&!PropertiesService.getScriptProperties().getProperty(PREFIX+id)) return;
    const lock = LockService.getScriptLock();
    if (!lock.tryLock(3000)) Utils.throwError('Sistema ocupado. Tente novamente.','BUSY');
    try {
      const props = PropertiesService.getScriptProperties(), key = PREFIX + id;
      if (!state.pending && !result.changed) {props.deleteProperty(key); return;}
      const now = Date.now();
      if (state.pending && !state.pending.conversationId) state.pending.conversationId = id;
      const existing=props.getProperty(key);
      let live=false;
      try {live=!!existing&&JSON.parse(existing).until>now;} catch (_) {}
      // Revisions of an existing live record do not consume another slot.
      if(!live) {
        const all=props.getProperties();let count=0;
        Object.keys(all).filter(k=>k.startsWith(PREFIX)).forEach(k=>{
          let valid=false;try {valid=JSON.parse(all[k]).until>now;}catch(_){}
          if(!valid)props.deleteProperty(k);else if(k!==key)count++;
        });
        if(count>=MAX_RECORDS)Utils.throwError('Atendimento ocupado. Tente novamente em instantes.','BUSY');
        if(typeof Security!=='undefined'&&typeof Security.ensurePropertyCapacity==='function'){
          Security.ensurePropertyCapacity(3);
        }
      }
      const receipt = {conversation_id:id,revision:state.revision,slug:state.slug,proposal_id:result.proposal_id,reply:result.reply,needsAuth:!!result.needsAuth,changed:!!result.changed};
      if (result.changed) {
        receipt.booking = result.booking ? Object.assign({}, result.booking) : null;
        if(receipt.booking) {delete receipt.booking.customer_name;delete receipt.booking.customer_phone;delete receipt.booking.confirmation_token;}
      }
      const record = {until:now+TTL,revision:state.revision,lastId:state.lastId,lastResult:receipt,state:{owner:state.owner,session:state.session,origin:state.origin,slug:state.slug,intent:state.intent,filters:state.filters,pending:state.pending}};
      const serialized = JSON.stringify(record);
      if (encodeURIComponent(serialized).length > 7000) Utils.throwError('Operação muito grande. Inicie outro atendimento.','INVALID_INPUT');
      props.setProperty(key,serialized);
    } finally {lock.releaseLock();}
  }
  function abandon(id,token) {
    if(typeof id!=='string'||! /^[a-f0-9]{32}$/i.test(id)) Utils.throwError('Conversa inválida.','INVALID_INPUT');
    const user=Auth.requireAuth(token), lock=LockService.getScriptLock();
    if(!lock.tryLock(3000)) Utils.throwError('Sistema ocupado.','BUSY');
    try {
      const state=recover(AppCache.get('conv_v4_'+id),load(id));
      if(!state) return {closed:true};
      if(state.owner && (state.owner!==user.user_id||state.session!==session(token,user))) Utils.throwError('Conversa encerrada.','FORBIDDEN');
      const req=Utilities.getUuid().replace(/-/g,'');
      Security.acquireConversationLease(id,req);
      try {PropertiesService.getScriptProperties().deleteProperty(PREFIX+id);AppCache.remove('conv_v4_'+id);}
      finally {PropertiesService.getScriptProperties().deleteProperty('chat_lease_'+id);}
      return {closed:true};
    } finally {lock.releaseLock();}
  }
  return {session,load,recover,save,abandon};
})();
