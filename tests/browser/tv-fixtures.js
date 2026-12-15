/** Snapshots de TV usados pelos testes de navegador (formato idêntico ao de TvBoard.dashboard). Relógio simulado: 09:00 em America/Sao_Paulo. */
const {ok} = require('./harness');

const KEY = 'e'.repeat(128);
const NOW_MS = Date.parse('2026-12-14T12:00:00Z'); // 09:00 em America/Sao_Paulo (UTC-3)
const DAY = '2026-12-14';
const PUBLIC_URL = 'https://script.google.com/macros/s/AKfycbxExemploDeImplantacao0123456789/exec?p=rafael';
const grid = (...pairs) => pairs.map(([t, s]) => ({t, s}));
const person = (start, end, name, status = 'scheduled', service = '') => ({start_time: start, end_time: end, status, name, service});

function board(overrides = {}) {
  return {
    v: 1, date: DAY, version: 'v1',
    establishment: {name: 'Rafael Barber', subtitle: 'Barbeiro', logo_url: ''},
    display: {next: true, qr: true, queue: true, free: true, countdown: true, service: false, sound: false},
    welcome: '', messages: [],
    state: {kind: 'next', reason: '', message: '', returns_at: '', opens_at: '', next_opening: null},
    current: null,
    next: person('09:20', '09:50', 'Wellington D.'),
    queue: [{start_time: '10:00', status: 'confirmed', name: 'Ana S.'}, {start_time: '10:30', status: 'scheduled', name: 'Bruno L.'}],
    grid: grid(['09:50', 'free'], ['09:20', 'busy'], ['10:00', 'busy'], ['10:30', 'busy'], ['11:00', 'free'], ['11:30', 'free'], ['12:00', 'break']),
    free_count: 3, full: false, reference: {duration: 30, mixed: false}, public_url: PUBLIC_URL,
    sync: {poll_s: 30, stale_s: 150, hide_s: 600}, next_change_time: '09:20', ...overrides
  };
}
const kindState = (kind, extra = {}) => ({kind, reason: '', message: '', returns_at: '', opens_at: '', next_opening: null, ...extra});

let clockMs = NOW_MS;
const clock = {get now() { return clockMs; }, set now(v) { clockMs = v; }, reset() { clockMs = NOW_MS; }};
const server = (extra = {}) => ({now_ms: clockMs, date: DAY, time: '09:00', utc_offset_min: -180, cached: false, ...extra});
const dash = (data, srv) => ok({...data, server: server(srv)});

module.exports = {KEY, NOW_MS, DAY, PUBLIC_URL, grid, person, board, kindState, clock, server, dash};
