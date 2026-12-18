/**
 * Cache.gs — Gerenciamento de CacheService com versionamento e invalidação seletiva.
 */

const AppCache = (function () {
  function getCache_() {
    return CacheService.getScriptCache();
  }

  const keys = {
    dbInit: function () { return 'db_init_v28'; },
    settings: function () { return 'sys_settings_v1'; },
    userById: function (userId) { return 'u_id_' + userId; },
    businessHours: function (userId) { return 'bh_' + userId; },
    exceptions: function (userId) { return 'exc_' + userId; },
    scheduleVer: function (userId) { return 'sver_' + userId; },
    tvVer: function (userId) { return 'tvver_' + userId; },
    // Autorização da TV por slug (somente user_id + hash da chave; nunca a chave). Vida curta; removida na rotação/revogação/mudança de perfil.
    tvAuth: function (slug) { return 'tvauth_' + String(slug || '').slice(0, 120); },
    tvBoard: function (userId, scheduleVer, tvVer, dateStr, hhmm) { return 'tvb_' + userId + '_' + scheduleVer + '_' + tvVer + '_' + dateStr + '_' + hhmm; },
    daySlots: function (userId, ver, dateStr) {
      return 'slots_' + userId + '_v' + ver + '_' + dateStr;
    }
  };

  const MAX_CACHE_BYTES = 95000;
  let cacheHits_ = 0, cacheMisses_ = 0, cachePuts_ = 0, cacheOversized_ = 0;

  function get(key) {
    try {
      const raw = getCache_().get(key);
      if (!raw) { cacheMisses_++; return null; }
      cacheHits_++;
      return JSON.parse(raw);
    } catch (_) {
      cacheMisses_++;
      return null;
    }
  }

  function put(key, value, ttlSeconds) {
    try {
      const serialized = JSON.stringify(value);
      if (serialized.length > MAX_CACHE_BYTES) { cacheOversized_++; return; }
      if (serialized.length > 30000 && typeof Utilities !== 'undefined' && typeof Utilities.newBlob === 'function' &&
          Utilities.newBlob(serialized).getBytes().length > MAX_CACHE_BYTES) { cacheOversized_++; return; }
      getCache_().put(key, serialized, ttlSeconds || 600);
      cachePuts_++;
    } catch (_) {
      // Ignora falhas de cota sem interromper o fluxo
    }
  }

  function stats() {
    const total = cacheHits_ + cacheMisses_;
    return {
      scope: 'current_execution',
      hits: cacheHits_,
      misses: cacheMisses_,
      hit_rate_pct: total ? Math.round((cacheHits_ / total) * 1000) / 10 : null,
      puts: cachePuts_,
      oversized_skips: cacheOversized_,
      operational_limit_bytes: MAX_CACHE_BYTES
    };
  }

  function remove(key) {
    try {
      getCache_().remove(key);
    } catch (_) {}
  }

  function removeAll(keyList) {
    try {
      if (keyList && keyList.length > 0) {
        getCache_().removeAll(keyList);
      }
    } catch (_) {}
  }

  function getScheduleVersion(userId) {
    const current = get(keys.scheduleVer(userId));
    if (current) return String(current);
    const initial = Utilities.getUuid().replace(/-/g,'');
    put(keys.scheduleVer(userId), initial, 21600);
    return initial;
  }

  function analyticsVersion(userId) {
    const key='analytics_version_'+userId;let v=get(key);if(!v){v=Utilities.getUuid();put(key,v,21600);}return v;
  }
  function bumpAnalyticsVersion(userId) {put('analytics_version_'+userId,Utilities.getUuid(),21600);}
  const domains=['accounts','catalog','commerce','ad_plans','campaigns','reputation','analytics','ai','announcements'];
  function revision(key){let value=get(key);if(!value){value=Utilities.getUuid();put(key,value,21600);}return value;}
  function platformVersion(){return revision('platform_version');}
  function domainVersion(name){if(!domains.includes(name))throw new Error('Unknown cache domain');return revision('domain_version_'+name);}
  function domainVersions(){
    const c=getCache_(), keyNames=domains.map(name=>'domain_version_'+name);
    if(c&&typeof c.getAll==='function'){
      try{
        const rawMap=c.getAll(keyNames)||{}, toPut={}, out={};
        let needPut=false;
        for(const name of domains){
          const k='domain_version_'+name, raw=rawMap[k];
          let val=null;
          if(raw){try{val=JSON.parse(raw);cacheHits_++;}catch(_){val=null;}}
          if(!val){cacheMisses_++;val=Utilities.getUuid();toPut[k]=JSON.stringify(val);needPut=true;}
          out[name]=val;
        }
        if(needPut){
          if(typeof c.putAll==='function'){c.putAll(toPut,21600);cachePuts_+=Object.keys(toPut).length;}
          else Object.entries(toPut).forEach(([k,v])=>{c.put(k,v,21600);cachePuts_++;});
        }
        return out;
      }catch(_){}
    }
    return Object.fromEntries(domains.map(name=>[name,domainVersion(name)]));
  }
  function bumpPlatformVersion(affected){
    const names=(Array.isArray(affected)?affected:domains).filter(name=>domains.includes(name));
    const c=getCache_();
    if(c&&typeof c.putAll==='function'){
      try{
        const batch={platform_version:JSON.stringify(Utilities.getUuid())};
        names.forEach(name=>{batch['domain_version_'+name]=JSON.stringify(Utilities.getUuid());});
        c.putAll(batch,21600);cachePuts_+=Object.keys(batch).length;
        return;
      }catch(_){}
    }
    put('platform_version',Utilities.getUuid(),21600); // Compatibility with published clients.
    names.forEach(name=>{put('domain_version_'+name,Utilities.getUuid(),21600);});
  }
  /** Version of the TV settings only (settings/messages). Agenda changes already bump the schedule version, which is part of the TV cache key. */
  function tvVersion(userId) {
    const current = get(keys.tvVer(userId));
    if (current) return String(current);
    const initial = Utilities.getUuid().replace(/-/g,'');
    put(keys.tvVer(userId), initial, 21600);
    return initial;
  }
  function bumpTvVersion(userId) { put(keys.tvVer(userId), Utilities.getUuid().replace(/-/g,''), 21600); }
  /** As duas revisões que compõem a chave do snapshot da TV, lidas em UMA chamada ao CacheService (getAll). Ausente = nova revisão aleatória. */
  function tvRevisions(userId) {
    const kSchedule = keys.scheduleVer(userId), kSettings = keys.tvVer(userId), c = getCache_();
    let raw = {};
    if (c && typeof c.getAll === 'function') { try { raw = c.getAll([kSchedule, kSettings]) || {}; } catch (_) { raw = {}; } }
    const pick = function (k) {
      if (!raw[k]) return null;
      try { const v = JSON.parse(raw[k]); if (v) { cacheHits_++; return String(v); } } catch (_) {}
      return null;
    };
    return { schedule: pick(kSchedule) || getScheduleVersion(userId), settings: pick(kSettings) || tvVersion(userId) };
  }
  function bumpScheduleVersion(userId) {
    bumpAnalyticsVersion(userId);
    bumpPlatformVersion(['catalog','analytics']);
    const nextVer = Utilities.getUuid().replace(/-/g,'');
    put(keys.scheduleVer(userId), nextVer, 21600);
    return nextVer;
  }

  function invalidateUserSchedule(userId) {
    removeAll([
      keys.businessHours(userId),
      keys.exceptions(userId)
    ]);
    bumpScheduleVersion(userId);
  }

  function invalidateDaySlots(userId, dateStr) {
    const ver = getScheduleVersion(userId);
    const base = keys.daySlots(userId, ver, dateStr);
    removeAll([base, base + '_default']);
    bumpScheduleVersion(userId);
  }

  function invalidateUserProfile(userId, oldSlug, newSlug) {
    // Nome, foto, especialidade, status e chave da TV fazem parte do que a TV exibe ou valida: invalida só a TV deste profissional.
    const toRemove = [keys.userById(userId), keys.tvAuth(oldSlug), keys.tvAuth(newSlug)];
    removeAll(toRemove);
    bumpTvVersion(userId);
    bumpPlatformVersion(['accounts','catalog','commerce','campaigns','analytics']);
  }

  return {
    keys: keys,
    get: get,
    put: put,
    stats: stats,
    remove: remove,
    removeAll: removeAll,
    analyticsVersion, bumpAnalyticsVersion,
    platformVersion,bumpPlatformVersion,domainVersion,domainVersions,
    getScheduleVersion: getScheduleVersion,
    tvVersion: tvVersion,
    tvRevisions: tvRevisions,
    bumpTvVersion: bumpTvVersion,
    invalidateUserSchedule: invalidateUserSchedule,
    invalidateDaySlots: invalidateDaySlots,
    invalidateUserProfile: invalidateUserProfile
  };
})();
