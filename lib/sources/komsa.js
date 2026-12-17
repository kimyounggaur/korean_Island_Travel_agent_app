// 한국해양교통안전공단(B554035) 자료. 입력 항목 이름 가운데 안내 페이지에서 확인한 것은
// 운항상태(rlvtYmd)와 내일의 운항예보 상세(ilja, ygnm, gicdName, hrgb)뿐이다.
// 운항 스케줄과 운항노선의 입력 이름은 [가정]이라 후보를 차례로 써 보고, 맞은 것을 저장한다.
import { getData, TTL } from '../cache.js';
import { compact, normTime, normDate } from '../time.js';
import { pick, classifyStatus } from '../fieldmap.js';
import { rpc, dbReady, canWrite } from '../db.js';

export const SRC = {
  status: { org: '한국해양교통안전공단', name: '여객선 운항상태 정보', id: '15142304', path: 'B554035/ferry-route-info-v4' },
  schedule: { org: '한국해양교통안전공단', name: '여객선 운항 스케줄 정보', id: '15142302', path: 'B554035/oprt-schd-info-v2' },
  tmr: { org: '한국해양교통안전공단', name: '내일의 운항예보(상세)', id: '15144520', path: 'B554035/tmr-forecastnew' },
  lines: { org: '한국해양교통안전공단', name: '여객선 운항노선 정보', id: '15157337', path: 'B554035/oprt-line-info-v2' },
};

// 운항 스케줄 입력 이름 후보 [가정]
export const SCHEDULE_PARAM_VARIANTS = [
  (d, s) => ({ rlvtYmd: d, psnshpNm: s }),
  (d, s) => ({ oprtYmd: d, psnshpNm: s }),
  (d, s) => ({ sailYmd: d, psnshpNm: s }),
  (d, s) => ({ ymd: d, shipNm: s }),
];

const memVariant = { schedule: null };

async function getScheduleVariant(env) {
  if (memVariant.schedule != null) return memVariant.schedule;
  if (dbReady(env)) {
    const r = await rpc('ia_cache_get', { p_key: 'config:schedule_variant' }, { env });
    if (r.ok && r.data && r.data.value && Number.isInteger(r.data.value.index)) return (memVariant.schedule = r.data.value.index);
  }
  return null;
}

export async function saveScheduleVariant(index, env = process.env) {
  memVariant.schedule = index;
  if (canWrite(env)) await rpc('ia_cache_put', { p_key: 'config:schedule_variant', p_value: { index }, p_ttl_s: 365 * 86400 }, { env, write: true });
}

export function src(kind, fetched_at, extra = {}) {
  const s = SRC[kind];
  return { org: s.org, dataset: s.name, dataset_id: s.id, data_time: extra.data_time || null, fetched_at: fetched_at || null, ...(extra.stale ? { note: '저장본, 갱신 못 함' } : {}) };
}

/** 운항상태 한 줄을 표준 모양으로 */
export function normStatus(it) {
  const raw = pick(it, 'status');
  const reason = pick(it, 'control_reason');
  return {
    ship: pick(it, 'ship'),
    ship_code: pick(it, 'ship_code'),
    date: normDate(pick(it, 'date')),
    departure_time: normTime(pick(it, 'time')),
    route: pick(it, 'oper_route') || pick(it, 'license_route'),
    license_route: pick(it, 'license_route'),
    departs_from: pick(it, 'depart_port'),
    status_raw: raw,
    status_class: classifyStatus(raw, reason),
    control_reason: reason,
  };
}

export function normSchedule(it) {
  const cap = pick(it, 'capacity');
  return {
    ship: pick(it, 'ship'),
    operator: pick(it, 'operator'),
    route: pick(it, 'oper_route') || pick(it, 'license_route'),
    license_route: pick(it, 'license_route'),
    departs_from: pick(it, 'depart_port'),
    departure_time: normTime(pick(it, 'time')),
    control_reason: pick(it, 'control_reason'),
    capacity: cap != null && /^\d+$/.test(cap) ? Number(cap) : cap,
  };
}

export function normTmr(it) {
  return {
    branch: pick(it, 'branch'),
    ship: pick(it, 'ship'),
    route: pick(it, 'oper_route') || pick(it, 'license_route'),
    port: pick(it, 'port_name') || pick(it, 'depart_port'),
    forecast_raw: pick(it, 'forecast') || pick(it, 'status'),
    weather_note: pick(it, 'weather_note'),
    departure_time: normTime(pick(it, 'time')),
  };
}

export function normLine(it) {
  const operCode = pick(it, 'oper_route_code');
  const operName = pick(it, 'oper_route');
  return {
    route_key: operCode || operName || pick(it, 'license_route_code') || pick(it, 'license_route'),
    oper_route_code: operCode,
    oper_route_name: operName,
    license_route_code: pick(it, 'license_route_code'),
    license_route_name: pick(it, 'license_route'),
    seq: Number(pick(it, 'seq') || 0) || 0,
    port_code: pick(it, 'port_code'),
    port_name: pick(it, 'port_name'),
  };
}

/** 그날 전국 운항상태(날짜만 넣어 부름, T1) */
export async function statusByDate(date, { env, fetchImpl } = {}) {
  const r = await getData({ key: `status:${date}`, path: SRC.status.path, params: { rlvtYmd: compact(date) }, ttl: TTL.status, allPages: true, maxPages: 15, env, fetchImpl });
  return { ...r, rows: r.items.map(normStatus) };
}

/** 배 한 척의 그날 운항 스케줄. 입력 이름이 정해지지 않았으면 후보를 차례로 써 본다. */
export async function scheduleByShip(date, ship, { env = process.env, fetchImpl, probe = true } = {}) {
  const d = compact(date);
  let idx = await getScheduleVariant(env);
  const order = idx != null ? [idx] : (probe ? SCHEDULE_PARAM_VARIANTS.map((_, i) => i) : [0]);
  let last = null;
  for (const i of order) {
    const r = await getData({ key: `schedule:${date}:${ship}:v${i}`, path: SRC.schedule.path, params: SCHEDULE_PARAM_VARIANTS[i](d, ship), ttl: TTL.schedule, env, fetchImpl });
    last = { ...r, variant: i };
    if (r.ok && r.items.length) {
      if (idx == null) await saveScheduleVariant(i, env);
      return { ...last, rows: r.items.map(normSchedule) };
    }
    if (r.error && ['no_key', 'quota', 'key_error'].includes(r.error.code)) break;
  }
  return { ...last, rows: [] };
}

/** 내일의 운항예보(상세). date = 예보 대상 날짜 [가정] */
export async function tomorrowForecast(date, { ship, port, env, fetchImpl } = {}) {
  const params = { ilja: compact(date) };
  if (ship) params.ygnm = ship;
  if (port) params.gicdName = port;
  const r = await getData({ key: `tmr:${date}:${ship || ''}:${port || ''}`, path: SRC.tmr.path, params, ttl: TTL.tmr, allPages: !ship && !port, maxPages: 5, env, fetchImpl });
  return { ...r, rows: r.items.map(normTmr) };
}

/** 운항노선 전체(입력 없음, T6) */
export async function allLines({ env, fetchImpl } = {}) {
  const r = await getData({ key: 'lines:all', path: SRC.lines.path, params: {}, ttl: TTL.lines, allPages: true, maxPages: 20, env, fetchImpl });
  return { ...r, rows: r.items.map(normLine) };
}
