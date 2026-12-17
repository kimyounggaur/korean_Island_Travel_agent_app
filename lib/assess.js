// 날짜 하나에 대한 운항 판단(설계 8.2). 운항 전망과 출발 판단이 함께 쓴다.
import { LEVEL, waveLevel, warningLevel, classifyForecast, worse, RULES_VERSION } from './rules.js';
import { statusByDate, tomorrowForecast, src as ksrc } from './sources/komsa.js';
import { midSea, shortWave, warnings, waveWarningFor, src as wsrc } from './sources/kma.js';
import { toGrid } from './kmagrid.js';
import { daysBetween, todayKst, isoKst } from './time.js';
import { hintsFor, rowMatches } from './link.js';

export function directionOf(row, hints) {
  if (!row.departs_from) return 'unknown';
  return hints.some((h) => row.departs_from.includes(h)) ? 'from_island' : 'to_island';
}

function hm(iso) {
  if (!iso) return null;
  const d = new Date(new Date(iso).getTime() + 9 * 3600000);
  return d.toISOString().slice(11, 16);
}

/** 여러 날 판단에서 같은 자료를 다시 부르지 않게 하는 묶음 */
export function makeContext(env = process.env, fetchImpl) {
  const memo = new Map();
  const once = (k, f) => { if (!memo.has(k)) memo.set(k, f()); return memo.get(k); };
  return {
    env, fetchImpl,
    warnings: () => once('warn', () => warnings({ env, fetchImpl })),
    mid: (regId) => once(`mid:${regId}`, () => midSea(regId, { env, fetchImpl })),
    short: (nx, ny) => once(`short:${nx},${ny}`, () => shortWave(nx, ny, { env, fetchImpl })),
    status: (date) => once(`status:${date}`, () => statusByDate(date, { env, fetchImpl })),
    tmr: (date) => once(`tmr:${date}`, () => tomorrowForecast(date, { env, fetchImpl })),
  };
}

function pushSrc(list, s) {
  if (!s) return;
  if (!list.some((x) => x.dataset_id === s.dataset_id && x.data_time === s.data_time)) list.push(s);
}

/**
 * @param island 섬 대장 한 줄
 * @param date 'YYYY-MM-DD'
 * @param opts { direction: 'to_island'|'from_island'|'both', departureHour, ships:[{ship,tonnage}], ctx }
 */
export async function assessDay(island, date, { direction = 'both', departureHour = null, ships = [], ctx } = {}) {
  const today = todayKst();
  const n = daysBetween(today, date);
  const hints = hintsFor(island);
  const signals = [];
  const why = [];
  const sources = [];
  const gaps = [];
  let level = null;
  let fact = null;
  const zone = island.sea_zone || {};
  const minTon = ships.map((s) => Number(s.tonnage)).filter((x) => x > 0).sort((a, b) => a - b)[0];

  if (n < 0 || n > 10) {
    return { date, days_ahead: n, level: LEVEL.NA, why: [n < 0 ? '지난 날짜예요' : '예보 범위 밖이라 아직 판단할 수 없어요'], signals, sources, gaps };
  }

  const useWarnings = async () => {
    const w = await ctx.warnings();
    if (!w.ok) { gaps.push(`기상특보: ${w.error?.detail || '자료 없음'}`); return null; }
    pushSrc(sources, wsrc('warn', w.fetched_at, { data_time: w.data_time, stale: w.stale }));
    const flags = waveWarningFor(zone.warn_zones || [], w.active_text, w.pre_text);
    if (flags.warning) signals.push({ type: 'warning', value: '풍랑경보', source: '기상청 기상특보' });
    else if (flags.advisory) signals.push({ type: 'warning', value: '풍랑주의보', source: '기상청 기상특보' });
    if (flags.preliminary) signals.push({ type: 'preliminary', value: '풍랑 예비특보', source: '기상청 기상특보' });
    const wl = warningLevel(flags, minTon);
    if (wl) why.push(wl.why);
    return { flags, wl };
  };

  const useShort = async (cap) => {
    if (zone.lat == null) { gaps.push('단기예보: 섬 좌표 없음'); return null; }
    const { nx, ny } = toGrid(zone.lat, zone.lon);
    const s = await ctx.short(nx, ny);
    const d = s.byDate?.[date];
    if (!s.ok || !d || !Number.isFinite(d.day_max)) { gaps.push(`단기예보 파고: ${s.error?.detail || '이 날짜 값 없음'}`); return null; }
    pushSrc(sources, wsrc('short', s.fetched_at, { data_time: s.data_time, stale: s.stale }));
    signals.push({ type: 'wave_max', value_m: d.day_max, period: '낮(06~18시)', source: '기상청 단기예보', grid: { nx, ny } });
    let l = waveLevel(d.day_max);
    why.push(`낮 최고 파고 ${d.day_max}m (단기예보)`);
    if (cap && l === LEVEL.HIGH) l = cap;
    return l;
  };

  const useMid = async (cap) => {
    const m = await ctx.mid(zone.mid_sea || '12A20000');
    const d = m.days?.[date];
    if (!m.ok || !d) { gaps.push(`중기해상예보: ${m.error?.detail || '이 날짜 값 없음'}`); return null; }
    pushSrc(sources, wsrc('mid', m.fetched_at, { data_time: m.data_time, stale: m.stale }));
    let value, period;
    if (d.all.max != null) { value = d.all.max; period = '하루'; }
    else if (departureHour != null) { const slot = departureHour < 12 ? d.am : d.pm; value = slot.max; period = departureHour < 12 ? '오전' : '오후'; }
    else { value = Math.max(d.am.max ?? -1, d.pm.max ?? -1); period = (d.pm.max ?? -1) >= (d.am.max ?? -1) ? '오후' : '오전'; }
    if (value == null || value < 0) { gaps.push('중기해상예보: 파고 값 없음'); return null; }
    signals.push({ type: 'wave_max', value_m: value, period, source: `기상청 중기해상예보(${zone.mid_sea_name || '서해중부'})` });
    why.push(`${period} 최고 파고 ${value}m`);
    let l = waveLevel(value);
    if (cap && l === LEVEL.HIGH) l = cap;
    return l;
  };

  if (n === 0) {
    const st = await ctx.status(date);
    const rows = (st.rows || []).filter((r) => rowMatches(r, hints) && (direction === 'both' || directionOf(r, hints) === direction || directionOf(r, hints) === 'unknown'));
    if (st.ok && rows.length) {
      pushSrc(sources, ksrc('status', st.fetched_at, { stale: st.stale }));
      const ctl = rows.filter((r) => r.status_class === 'controlled');
      const ran = rows.filter((r) => r.status_class === 'ran');
      if (ctl.length) {
        level = LEVEL.LOW;
        fact = `지금 통제 중이에요 (공단 운항상태, ${hm(st.fetched_at)} 기준)`;
        why.push(`${ctl.map((r) => `${r.ship}${r.departure_time ? ' ' + r.departure_time : ''}`).join(', ')} 통제${ctl[0].control_reason ? ': ' + ctl[0].control_reason : ''}`);
      } else if (ran.length) { level = LEVEL.HIGH; why.push('공단 운항상태에 통제 표시 없음'); }
      signals.push({ type: 'status', value: rows.map((r) => ({ ship: r.ship, time: r.departure_time, status: r.status_raw })), source: '공단 운항상태' });
    } else gaps.push(`공단 운항상태: ${st.error?.detail || '이 섬 배가 안 보임'}`);
    const w = await useWarnings();
    if (w?.wl) level = worse(level, w.wl.level);
    if (!level) level = await useShort(null);
  } else if (n === 1) {
    const t = await ctx.tmr(date);
    const rows = (t.rows || []).filter((r) => rowMatches(r, hints) || ships.some((s) => s.ship && s.ship === r.ship));
    const w = await useWarnings();
    if (t.ok && rows.length) {
      pushSrc(sources, ksrc('tmr', t.fetched_at, { stale: t.stale }));
      const classes = rows.map((r) => classifyForecast(r.forecast_raw));
      signals.push({ type: 'tomorrow_forecast', value: rows.map((r) => ({ ship: r.ship, forecast: r.forecast_raw, note: r.weather_note })), source: '공단 내일의 운항예보' });
      if (classes.includes('controlled')) { level = LEVEL.LOW; why.push('공단 내일의 운항예보에 통제 예정'); }
      else if (classes.includes('ran')) {
        level = LEVEL.HIGH; why.push('공단 내일의 운항예보에 운항');
        if (w?.flags?.preliminary) level = LEVEL.UNSURE;
      }
    } else gaps.push(`공단 내일의 운항예보: ${t.error?.detail || '이 섬 배가 안 보임'}`);
    if (w?.wl) level = worse(level, w.wl.level);
    if (!level || (level === LEVEL.HIGH && !rows.length)) level = worse(level, await useShort(null));
  } else if (n === 2) {
    const w = await useWarnings();
    level = await useShort(null);
    if (level == null) level = await useMid(LEVEL.UNSURE);
    if (w?.flags?.preliminary) level = worse(level, LEVEL.UNSURE);
  } else {
    level = await useMid(null);
  }

  if (!level) { level = LEVEL.NA; why.push('볼 수 있는 자료가 없어 판단할 수 없어요'); }
  return { date, days_ahead: n, level, why, fact, signals, sources, gaps, rules_version: RULES_VERSION, generated_at: isoKst() };
}
