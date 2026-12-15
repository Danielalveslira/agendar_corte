/**
 * Validation.gs — Validações centralizadas de entrada e regras de integridade no servidor.
 */

const Validation = (function () {
  const ALLOWED_EXCEPTION_TYPES = ['closed_day', 'custom_hours', 'blocked_period'];
  const ALLOWED_APPOINTMENT_STATUS = ['scheduled', 'confirmed', 'completed', 'cancelled', 'expired', 'no_show'];

  function sanitizeText(val, maxLen) {
    const clean = String(val === undefined || val === null ? '' : val)
      .replace(/[\u0000-\u001F\u007F]/g, ' ')
      .trim();
    return maxLen ? clean.slice(0, maxLen) : clean;
  }

  function requireString(val, label, minLen, maxLen) {
    const text = sanitizeText(val, maxLen || 255);
    if (text.length < (minLen || 1)) {
      Utils.throwError('Informe ' + label + ' corretamente.', 'INVALID_INPUT');
    }
    return text;
  }

  function validateEmail(email) {
    const clean = sanitizeText(email, 120).toLowerCase();
    const re = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
    if (!re.test(clean)) {
      Utils.throwError('Informe um e-mail válido.', 'INVALID_EMAIL');
    }
    return clean;
  }

  function profileText(value,max,multiline,min) {
    if(typeof value!=='string')Utils.throwError('Campo de perfil inválido.','INVALID_INPUT');
    const text=value.replace(/\r\n?/g,'\n').replace(multiline?/[\u0000-\u0008\u000B-\u001F\u007F]/g:/[\u0000-\u001F\u007F]/g,' ').trim();
    if(text.length>max||text.length<(min||0))Utils.throwError('Confira o tamanho dos campos do perfil (limite: '+max+' caracteres).','INVALID_INPUT');
    return text;
  }
  function brazilPhone(value) {
    if(typeof value!=='string'||!/^\+?[0-9 ()-]+$/.test(value.trim()))Utils.throwError('Informe um telefone brasileiro com DDD.','INVALID_PHONE');
    let digits=value.replace(/\D/g,'');
    if(value.trim().startsWith('+')&&(!digits.startsWith('55')||![12,13].includes(digits.length)))Utils.throwError('Informe +55 seguido do DDD e telefone.','INVALID_PHONE');
    if(digits.startsWith('55')&&digits.length>=12)digits=digits.slice(2);
    if(!/^(?:1[1-9]|2[12478]|3[1-578]|4[1-9]|5[1345]|6[1-9]|7[134579]|8[1-9]|9[1-9])(?:[2-5]\d{7}|9\d{8})$/.test(digits))Utils.throwError('Informe um telefone brasileiro válido com DDD.','INVALID_PHONE');
    if(value.trim().startsWith('+')&&!/^\+55/.test(value.trim()))Utils.throwError('Use o código internacional +55.','INVALID_PHONE');
    return '+55'+digits;
  }
  const IBGE_STATE_PREFIX = {
    RO: '11', AC: '12', AM: '13', RR: '14', PA: '15', AP: '16', TO: '17',
    MA: '21', PI: '22', CE: '23', RN: '24', PB: '25', PE: '26', AL: '27', SE: '28', BA: '29',
    MG: '31', ES: '32', RJ: '33', SP: '35',
    PR: '41', SC: '42', RS: '43',
    MS: '50', MT: '51', GO: '52', DF: '53'
  };

  function isBrazilState(value) {return typeof value==='string'&&Object.prototype.hasOwnProperty.call(IBGE_STATE_PREFIX,value);}

  function validatePersonName(val, label) {
    const clean = String(val === undefined || val === null ? '' : val)
      .replace(/[\u0000-\u001F\u007F]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (clean.length < 2 || clean.length > 80) {
      Utils.throwError('Informe ' + (label || 'seu nome completo') + ' (entre 2 e 80 caracteres).', 'INVALID_INPUT');
    }
    const letters = clean.match(/[\p{L}]/gu) || [];
    if (letters.length < 2 || /[<>{}[\]\\|`~$^=]/.test(clean)) {
      Utils.throwError('Informe ' + (label || 'seu nome completo') + ' sem caracteres inválidos.', 'INVALID_INPUT');
    }
    return clean;
  }

  function validateBirthDate(val, allowEmpty) {
    let raw = String(val === undefined || val === null ? '' : val).trim();
    if (!raw) {
      if (allowEmpty) return '';
      Utils.throwError('Informe sua data de nascimento.', 'INVALID_BIRTH_DATE');
    }
    const brMatch = raw.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
    if (brMatch) {
      raw = brMatch[3] + '-' + brMatch[2] + '-' + brMatch[1];
    }
    const clean = validateDateStr(raw, 'Data de nascimento');
    const today = Utils.todayStr();
    if (clean > today) {
      Utils.throwError('A data de nascimento não pode ser uma data futura.', 'FUTURE_BIRTH_DATE');
    }
    const age = typeof Utils.calculateAge === 'function' ? Utils.calculateAge(clean, today) : 0;
    if (age === null || age < 0 || age > 120) {
      Utils.throwError('Informe uma data de nascimento válida.', 'INVALID_BIRTH_DATE');
    }
    return clean;
  }

  function validateLocation(stateInput, cityInput, ibgeCodeInput, allowEmpty) {
    const state = sanitizeText(stateInput, 2).toUpperCase();
    const city = sanitizeText(cityInput, 80).replace(/\s+/g, ' ').trim();
    const ibgeCode = sanitizeText(ibgeCodeInput, 10);
    if (!state && !city) {
      if (allowEmpty) return { state: '', city: '', ibge_city_code: '' };
      Utils.throwError('Selecione o estado (UF) e informe a cidade.', 'INVALID_LOCATION');
    }
    if (!isBrazilState(state)) {
      Utils.throwError('Selecione um estado (UF) válido.', 'INVALID_STATE');
    }
    if (city.length < 2 || city.length > 80 || /[<>{}[\]\\|`~$^=]/.test(city) || !/[\p{L}]/u.test(city)) {
      Utils.throwError('Informe uma cidade válida.', 'INVALID_CITY');
    }
    if (ibgeCode) {
      if (!/^\d{7}$/.test(ibgeCode) || ibgeCode.slice(0, 2) !== IBGE_STATE_PREFIX[state]) {
        Utils.throwError('Código IBGE do município inválido para a UF selecionada.', 'INVALID_IBGE_CODE');
      }
    }
    return { state: state, city: city, ibge_city_code: ibgeCode };
  }
  function safeMapsUrl(value) {
    const url=String(value||'').trim();
    if(url.length>1000||/[\s\\<>"'\u0000-\u001f]/.test(url)||/(?:\/\.{1,2}(?:\/|[?#]|$)|%2e|%5c)/i.test(url.split(/[?#]/)[0]))return '';
    return /^https:\/\/(?:(?:www\.)?google\.com(?:\.br)?\/maps(?:[/?#]|$)|maps\.google\.com(?:\.br)?(?:\/maps(?:[/?#]|$)|\/?(?:[?#]|$))|maps\.app\.goo\.gl\/[A-Za-z0-9_-]+(?:[?#]|$)|goo\.gl\/maps\/[A-Za-z0-9_-]+(?:[?#]|$))/i.test(url)?url:'';
  }
  function profileMapsUrl(value) {
    if(typeof value!=='string')Utils.throwError('Link do Google Maps inválido.','INVALID_MAPS_URL');
    if(!value.trim())return '';
    const safe=safeMapsUrl(value);if(!safe)Utils.throwError('Cole um link HTTPS oficial do Google Maps.','INVALID_MAPS_URL');return safe;
  }

  function validatePassword(password) {
    const str = String(password || '');
    if (str.length < 10 || str.length > 100) {
      Utils.throwError('A senha deve ter pelo menos 10 caracteres.', 'INVALID_PASSWORD');
    }
    return str;
  }

  function validateDateStr(dateStr, label) {
    const clean = typeof dateStr === 'string' ? dateStr.trim() : ''; 
    if (!/^\d{4}-\d{2}-\d{2}$/.test(clean)) {
      Utils.throwError((label || 'Data') + ' inválida.', 'INVALID_DATE');
    }
    const parts = clean.split('-').map(function (n) { return parseInt(n, 10); });
    const dt = new Date(parts[0], parts[1] - 1, parts[2], 12, 0, 0);
    if (
      dt.getFullYear() !== parts[0] ||
      dt.getMonth() + 1 !== parts[1] ||
      dt.getDate() !== parts[2]
    ) {
      Utils.throwError((label || 'Data') + ' inexistente.', 'INVALID_DATE');
    }
    return clean;
  }

  function validateMonthKey(monthKey) {
    const clean = sanitizeText(monthKey, 7);
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(clean)) {
      Utils.throwError('Mês de referência inválido (use YYYY-MM).', 'INVALID_MONTH');
    }
    return clean;
  }

  function validateTimeStr(timeStr, label, allowEmpty) {
    const clean = typeof timeStr === 'string' ? timeStr.trim() : '';
    if (!clean && allowEmpty) return '';
    if (Utils.timeToMinutes(clean) === null) {
      Utils.throwError((label || 'Horário') + ' inválido (use o formato HH:MM).', 'INVALID_TIME');
    }
    return clean;
  }

  function validateBusinessHoursList(hoursList) {
    if (!Array.isArray(hoursList) || hoursList.length !== 7) {
      Utils.throwError('Envie a configuração dos 7 dias da semana.', 'INVALID_SCHEDULE');
    }

    const seenDays = {};
    const normalized = [];

    for (let i = 0; i < hoursList.length; i++) {
      const item = hoursList[i] || {};
      const weekday = parseInt(item.weekday, 10);
      if (isNaN(weekday) || weekday < 0 || weekday > 6 || seenDays[weekday]) {
        Utils.throwError('Dia da semana inválido na configuração.', 'INVALID_SCHEDULE');
      }
      seenDays[weekday] = true;

      const enabled = item.enabled === true || String(item.enabled) === 'true';
      const duration = parseInt(item.appointment_duration, 10);
      const buffer = parseInt(item.buffer_minutes || 0, 10);

      if (isNaN(duration) || duration < 10 || duration > 240) {
        Utils.throwError('A duração do corte deve ficar entre 10 e 240 minutos.', 'INVALID_DURATION');
      }
      if (isNaN(buffer) || buffer < 0 || buffer > 60) {
        Utils.throwError('O intervalo extra entre cortes deve ficar entre 0 e 60 minutos.', 'INVALID_BUFFER');
      }

      const startTime = validateTimeStr(item.start_time || '08:00', 'Horário de início', !enabled);
      const endTime = validateTimeStr(item.end_time || '18:00', 'Horário de encerramento', !enabled);
      const breakStart = validateTimeStr(item.break_start || '', 'Início do almoço', true);
      const breakEnd = validateTimeStr(item.break_end || '', 'Fim do almoço', true);

      if (enabled) {
        const startMin = Utils.timeToMinutes(startTime);
        const endMin = Utils.timeToMinutes(endTime);
        if (startMin === null || endMin === null || endMin - startMin < duration) {
          Utils.throwError('O expediente precisa comportar pelo menos um atendimento.', 'INVALID_SCHEDULE');
        }

        if ((breakStart && !breakEnd) || (!breakStart && breakEnd)) {
          Utils.throwError('Preencha tanto o início quanto o fim do intervalo de almoço.', 'INVALID_BREAK');
        }

        if (breakStart && breakEnd) {
          const bStart = Utils.timeToMinutes(breakStart);
          const bEnd = Utils.timeToMinutes(breakEnd);
          if (bEnd <= bStart || bStart <= startMin || bEnd >= endMin) {
            Utils.throwError(
              'O intervalo de almoço deve estar dentro do horário de funcionamento.',
              'INVALID_BREAK'
            );
          }
        }
      }

      normalized.push({
        weekday: String(weekday),
        start_time: startTime || '08:00',
        end_time: endTime || '18:00',
        break_start: (breakStart && breakEnd) ? breakStart : '',
        break_end: (breakStart && breakEnd) ? breakEnd : '',
        appointment_duration: String(duration),
        buffer_minutes: String(buffer),
        enabled: enabled ? 'true' : 'false'
      });
    }

    normalized.sort(function (a, b) {
      return parseInt(a.weekday, 10) - parseInt(b.weekday, 10);
    });

    return normalized;
  }

  function validateExceptionInput(input) {
    if (!input || typeof input !== 'object') {
      Utils.throwError('Dados da exceção inválidos.', 'INVALID_INPUT');
    }

    const date = validateDateStr(input.date, 'Data da exceção');
    const today = Utils.todayStr();
    if (date < today) {
      Utils.throwError('Não é possível cadastrar exceções em datas passadas.', 'PAST_DATE');
    }

    const type = sanitizeText(input.type, 30);
    if (ALLOWED_EXCEPTION_TYPES.indexOf(type) === -1) {
      Utils.throwError('Tipo de exceção inválido.', 'INVALID_EXCEPTION_TYPE');
    }

    const description = sanitizeText(input.description, 100);
    let startTime = '';
    let endTime = '';

    if (type === 'custom_hours' || type === 'blocked_period') {
      startTime = validateTimeStr(input.start_time, 'Horário inicial', false);
      endTime = validateTimeStr(input.end_time, 'Horário final', false);
      if (Utils.timeToMinutes(endTime) <= Utils.timeToMinutes(startTime)) {
        Utils.throwError('O horário final deve ser maior que o horário inicial.', 'INVALID_TIME_RANGE');
      }
    }

    return {
      date: date,
      type: type,
      start_time: startTime,
      end_time: endTime,
      description: description
    };
  }

  function validateServicePrice(value) {
    const text=String(value==null?'':value).trim().replace(',','.');
    if(!text)return '';
    if(!/^\d{1,5}(?:\.\d{1,2})?$/.test(text)) Utils.throwError('Preço inválido. Informe reais com até duas casas decimais.','INVALID_INPUT');
    return Number(text).toFixed(2);
  }

  function validateAppointmentStatus(status) {
    const clean = sanitizeText(status, 20).toLowerCase();
    if (ALLOWED_APPOINTMENT_STATUS.indexOf(clean) === -1) {
      Utils.throwError('Status de agendamento inválido.', 'INVALID_STATUS');
    }
    return clean;
  }

  return {
    profileText,brazilPhone,isBrazilState,safeMapsUrl,profileMapsUrl,
    validatePersonName: validatePersonName,
    validateBirthDate: validateBirthDate,
    validateLocation: validateLocation,
    sanitizeText: sanitizeText,
    requireString: requireString,
    validateEmail: validateEmail,
    validatePassword: validatePassword,
    validateDateStr: validateDateStr,
    validateMonthKey: validateMonthKey,
    validateTimeStr: validateTimeStr,
    validateBusinessHoursList: validateBusinessHoursList,
    validateExceptionInput: validateExceptionInput,
    validateServicePrice: validateServicePrice,
    validateAppointmentStatus: validateAppointmentStatus
  };
})();
