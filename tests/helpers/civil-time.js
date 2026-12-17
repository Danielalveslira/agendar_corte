'use strict';
/**
 * Datas CIVIS (o dia que a pessoa vê no calendário, no fuso do sistema) × INSTANTES (momento absoluto, UTC).
 *
 * Regra do projeto: toda regra de negócio usa a data civil no fuso configurado (`SETTINGS.timezone`, padrão America/Sao_Paulo), nunca a data
 * UTC do instante. Entre 21h e 0h em São Paulo a data UTC já é a do dia seguinte — foi o que fez os testes de ativação falharem à noite.
 *
 * Aqui ficam as funções únicas usadas pelos testes e pelos mocks de `Utilities.formatDate`. Nada de "menos 3 horas": o fuso é resolvido pelo
 * `Intl` (que conhece as regras históricas de horário de verão), e a aritmética de dias é de calendário (meio-dia UTC), imune a fuso.
 */
const DEFAULT_TZ = 'America/Sao_Paulo';
const formatters = new Map();

function formatter(tz) {
  if (!formatters.has(tz)) {
    formatters.set(tz, new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }));
  }
  return formatters.get(tz);
}

/** Partes civis de um instante (Date, número ou ISO com fuso) no fuso dado. */
function civilParts(instant, tz = DEFAULT_TZ) {
  const date = instant instanceof Date ? instant : new Date(instant);
  if (Number.isNaN(date.getTime())) throw new Error('instante inválido: ' + instant);
  const out = {};
  for (const part of formatter(tz || DEFAULT_TZ).formatToParts(date)) if (part.type !== 'literal') out[part.type] = part.value;
  return { year: out.year, month: out.month, day: out.day, hour: out.hour === '24' ? '00' : out.hour, minute: out.minute, second: out.second };
}

const civilDate = (instant, tz) => { const p = civilParts(instant, tz); return p.year + '-' + p.month + '-' + p.day; };
const civilTime = (instant, tz) => { const p = civilParts(instant, tz); return p.hour + ':' + p.minute; };
const civilDateTime = (instant, tz) => { const p = civilParts(instant, tz); return p.year + '-' + p.month + '-' + p.day + 'T' + p.hour + ':' + p.minute + ':' + p.second; };

/** Soma dias a uma data civil (yyyy-MM-dd) por aritmética de calendário. Não depende do fuso da máquina. */
function addCivilDays(date, days) {
  const [y, m, d] = String(date).slice(0, 10).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days, 12, 0, 0)).toISOString().slice(0, 10);
}

/** Data civil de hoje (relógio real) no fuso do sistema, mais `offset` dias. */
const civilToday = (offset = 0, tz) => addCivilDays(civilDate(new Date(), tz), offset);

/** Implementação de `Utilities.formatDate(date, tz, pattern)` para os mocks (padrões usados pelo sistema). */
function formatDate(instant, tz, pattern) {
  if (pattern === 'yyyy-MM-dd') return civilDate(instant, tz);
  if (pattern === 'HH:mm') return civilTime(instant, tz);
  return civilDateTime(instant, tz);
}

/** Relógio controlado: devolve uma classe Date cujo "agora" é fixo (ou dado por uma função) e que se comporta como Date nos demais usos. */
function fakeDateClass(now, RealDate = Date) {
  const current = typeof now === 'function' ? now : () => new RealDate(now).getTime();
  const Fake = class extends RealDate {
    constructor(...args) { if (args.length === 0) super(current()); else super(...args); }
    static now() { return current(); }
  };
  return Fake;
}

module.exports = { DEFAULT_TZ, civilParts, civilDate, civilTime, civilDateTime, addCivilDays, civilToday, formatDate, fakeDateClass };
