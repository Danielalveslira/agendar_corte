/**
 * Schedule.gs — Horários semanais de funcionamento e exceções/bloqueios de agenda.
 */

const Schedule = (function () {
  function buildDefaultWeek_(userId) {
    const list = [];
    for (let d = 0; d <= 6; d++) {
      const isSunday = d === 0;
      const isSaturday = d === 6;
      list.push({
        id: Utils.generateId('bh'),
        user_id: userId,
        weekday: String(d),
        start_time: '08:00',
        end_time: isSaturday ? '13:00' : '18:00',
        break_start: isSaturday ? '' : '12:00',
        break_end: isSaturday ? '' : '13:00',
        appointment_duration: '30',
        buffer_minutes: '0',
        enabled: isSunday ? 'false' : 'true'
      });
    }
    return list;
  }

  function createDefaultHoursForUser(userId) {
    const defaults = buildDefaultWeek_(userId);
    DB.appendRows('BUSINESS_HOURS', defaults);
    AppCache.put(AppCache.keys.businessHours(userId), defaults, 3600);
    return defaults;
  }

  function getBusinessHours(userId, useCache) {
    if (useCache !== false) {
      const cached = AppCache.get(AppCache.keys.businessHours(userId));
      if (cached && cached.length === 7) return cached;
    }

    const allRows = DB.readAll('BUSINESS_HOURS');
    const userRows = [];
    for (let i = 0; i < allRows.length; i++) {
      if (allRows[i].user_id === userId) {
        userRows.push(allRows[i]);
      }
    }

    if (userRows.length === 0) {
      return [];
    }

    const byDay = {};
    for (let i = 0; i < userRows.length; i++) {
      byDay[parseInt(userRows[i].weekday, 10)] = userRows[i];
    }

    const fallback = buildDefaultWeek_(userId);
    const complete = [];
    for (let d = 0; d <= 6; d++) {
      complete.push(byDay[d] || Object.assign({}, fallback[d], {enabled:"false"}));
    }

    AppCache.put(AppCache.keys.businessHours(userId), complete, 3600);
    return complete;
  }

  function upcomingBookings_(userId) {
    return DB.readColumns('APPOINTMENTS',['user_id','appointment_date','start_time','end_time','status'])
      .filter(a=>a.user_id===userId && ['scheduled','confirmed'].includes(a.status) && Rules.minutesUntil(a.appointment_date,a.end_time)>0);
  }
  function overlaps_(start,end,otherStart,otherEnd) {
    return start<otherEnd && end>otherStart;
  }
  function verifyHoursChange_(userId,normalized) {
    const exceptions=getExceptionsForUser(userId,false);
    upcomingBookings_(userId).forEach(apt=>{
      const day=normalized.find(x=>Number(x.weekday)===Utils.getWeekday(apt.appointment_date));
      const custom=exceptions.find(x=>x.date===apt.appointment_date&&x.type==='custom_hours');
      const start=custom?custom.start_time:day.start_time, end=custom?custom.end_time:day.end_time;
      if((!custom&&day.enabled!=='true')||apt.start_time<start||apt.end_time>end||
          (day.break_start&&day.break_end&&overlaps_(apt.start_time,apt.end_time,day.break_start,day.break_end))) {
        Utils.throwError('A mudança conflita com um agendamento futuro. Ajuste os horários ou trate o agendamento antes.','SCHEDULE_CONFLICT');
      }
    });
  }

  function saveBusinessHours(authToken, hoursList) {
    const user = Auth.requireProfessional(authToken);
    const normalized = Validation.validateBusinessHoursList(hoursList);

    const lock = LockService.getScriptLock();
    if (!lock.tryLock(10000)) {
      Utils.throwError('Servidor ocupado. Tente salvar novamente.', 'BUSY');
    }

    try {
      verifyHoursChange_(user.user_id,normalized);
      const rowsToSave = normalized.map(function (item) {
        return {
          id: Utils.generateId('bh'),
          user_id: user.user_id,
          weekday: item.weekday,
          start_time: item.start_time,
          end_time: item.end_time,
          break_start: item.break_start,
          break_end: item.break_end,
          appointment_duration: item.appointment_duration,
          buffer_minutes: item.buffer_minutes,
          enabled: item.enabled
        };
      });

      DB.replaceUserRows('BUSINESS_HOURS', user.user_id, rowsToSave);
      SpreadsheetApp.flush();
      AppCache.invalidateUserSchedule(user.user_id);
      AppCache.put(AppCache.keys.businessHours(user.user_id), rowsToSave, 3600);

      return rowsToSave;
    } finally {
      lock.releaseLock();
    }
  }

  /**
   * Saves only the weekdays sent. The other days (and any field of the sent days that was omitted, e.g. the legacy
   * duration and buffer) come from the sheet read INSIDE the lock, so a stale screen cannot overwrite them.
   */
  function saveBusinessDays(authToken, days) {
    const user = Auth.requireProfessional(authToken);
    if (!Array.isArray(days) || !days.length || days.length > 7) Utils.throwError('Informe os dias a salvar.', 'INVALID_SCHEDULE');
    const lock = LockService.getScriptLock();
    if (!lock.tryLock(10000)) Utils.throwError('Servidor ocupado. Tente salvar novamente.', 'BUSY');
    try {
      const current = getBusinessHours(user.user_id, false);
      if (current.length !== 7) Utils.throwError('Configure o expediente semanal antes de editar um dia.', 'INVALID_SCHEDULE');
      const patch = {};
      days.forEach(function (d) {
        const wd = parseInt(d && d.weekday, 10);
        if (isNaN(wd) || wd < 0 || wd > 6 || patch[wd]) Utils.throwError('Dia da semana inválido na configuração.', 'INVALID_SCHEDULE');
        patch[wd] = d;
      });
      const merged = current.map(function (row) {
        const wd = parseInt(row.weekday, 10), edit = patch[wd];
        if (!edit) return row;
        const out = Object.assign({}, row, { weekday: wd });
        ['enabled', 'start_time', 'end_time', 'break_start', 'break_end', 'appointment_duration', 'buffer_minutes'].forEach(function (k) {
          if (edit[k] !== undefined) out[k] = edit[k];
        });
        return out;
      });
      const normalized = Validation.validateBusinessHoursList(merged);
      verifyHoursChange_(user.user_id, normalized);
      const rowsToSave = normalized.map(function (item) {
        const old = current.find(function (r) { return String(r.weekday) === String(item.weekday); }) || {};
        return {
          id: old.id || Utils.generateId('bh'), user_id: user.user_id, weekday: item.weekday,
          start_time: item.start_time, end_time: item.end_time, break_start: item.break_start, break_end: item.break_end,
          appointment_duration: item.appointment_duration, buffer_minutes: item.buffer_minutes, enabled: item.enabled
        };
      });
      DB.replaceUserRows('BUSINESS_HOURS', user.user_id, rowsToSave);
      SpreadsheetApp.flush();
      AppCache.invalidateUserSchedule(user.user_id);
      AppCache.put(AppCache.keys.businessHours(user.user_id), rowsToSave, 3600);
      return rowsToSave;
    } finally {
      lock.releaseLock();
    }
  }

  function getExceptionsForUser(userId, useCache) {
    if (useCache !== false) {
      const cached = AppCache.get(AppCache.keys.exceptions(userId));
      if (cached) return cached;
    }

    const allRows = DB.readAll('SCHEDULE_EXCEPTIONS');
    const userRows = [];
    for (let i = 0; i < allRows.length; i++) {
      if (allRows[i].user_id === userId) {
        userRows.push(allRows[i]);
      }
    }

    userRows.sort(function (a, b) {
      if (a.date !== b.date) return a.date < b.date ? -1 : 1;
      return (a.start_time || '') < (b.start_time || '') ? -1 : 1;
    });

    AppCache.put(AppCache.keys.exceptions(userId), userRows, 1800);
    return userRows;
  }

  function listUpcomingExceptionsForUser(userId) {
    const today = Utils.todayStr();
    const all = getExceptionsForUser(userId, false);
    return all.filter(function (exc) {
      return exc.date >= today;
    });
  }

  function addException(authToken, payload) {
    const user = Auth.requireProfessional(authToken);
    const valid = Validation.validateExceptionInput(payload);

    const lock = LockService.getScriptLock();
    if (!lock.tryLock(10000)) {
      Utils.throwError('Servidor ocupado. Tente novamente.', 'BUSY');
    }

    try {
      const existing=getExceptionsForUser(user.user_id,false).filter(e=>e.date===valid.date);
      if(existing.some(e=>e.type===valid.type&&valid.type!=='blocked_period')) Utils.throwError('Já existe uma configuração deste tipo para a data.','INVALID_INPUT');
      const conflicts=upcomingBookings_(user.user_id).some(a=>a.appointment_date===valid.date&&(
        valid.type==='closed_day'||
        (valid.type==='blocked_period'&&overlaps_(a.start_time,a.end_time,valid.start_time,valid.end_time))||
        (valid.type==='custom_hours'&&(a.start_time<valid.start_time||a.end_time>valid.end_time))));
      if(conflicts) Utils.throwError('Existe um agendamento ativo no período. Resolva-o antes de bloquear.','SCHEDULE_CONFLICT');
      const newExc = {
        id: Utils.generateId('exc'),
        user_id: user.user_id,
        date: valid.date,
        type: valid.type,
        start_time: valid.start_time,
        end_time: valid.end_time,
        description: valid.description,
        created_at: Utils.nowIso()
      };

      DB.appendRows('SCHEDULE_EXCEPTIONS', [newExc]);
      SpreadsheetApp.flush();
      AppCache.invalidateUserSchedule(user.user_id);

      return listUpcomingExceptionsForUser(user.user_id);
    } finally {
      lock.releaseLock();
    }
  }

  function deleteException(authToken, exceptionId) {
    const user = Auth.requireProfessional(authToken);
    const cleanId = Validation.requireString(exceptionId, 'o identificador do bloqueio', 3, 60);

    const lock = LockService.getScriptLock();
    if (!lock.tryLock(10000)) {
      Utils.throwError('Servidor ocupado. Tente novamente.', 'BUSY');
    }

    try {
      let deleted = false;
      // A block that belongs to another account answers exactly like one that does not exist (ids cannot be probed).
      try { deleted = DB.deleteRowByKey('SCHEDULE_EXCEPTIONS', 'id', cleanId, user.user_id); }
      catch (err) { if (!(err && err.code === 'FORBIDDEN')) throw err; }
      if (!deleted) {
        Utils.throwError('Bloqueio ou exceção não encontrado.', 'NOT_FOUND');
      }
      SpreadsheetApp.flush();
      AppCache.invalidateUserSchedule(user.user_id);
      return listUpcomingExceptionsForUser(user.user_id);
    } finally {
      lock.releaseLock();
    }
  }

  return {
    createDefaultHoursForUser: createDefaultHoursForUser,
    getBusinessHours: getBusinessHours,
    saveBusinessHours: saveBusinessHours,
    saveBusinessDays: saveBusinessDays,
    getExceptionsForUser: getExceptionsForUser,
    listUpcomingExceptionsForUser: listUpcomingExceptionsForUser,
    addException: addException,
    deleteException: deleteException
  };
})();
