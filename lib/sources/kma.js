// 기상청 자료. 주소와 항목 이름은 기상청이 널리 공개한 형식을 따랐다 [가정: 자료 시험 T7~T9로 확인].
import { getData, TTL } from '../cache.js';
import { nowKst, compact, addDays, todayKst } from '../time.js';

export const SRC = {
  mid: { org: '기상청', name: '중기예보 조회서비스(중기해상예보)', id: '15059468', path: 'MidFcstInfoService/getMidSeaFcst' },
  short: { org: '기상청', name: '단기예보 조회서비스', id: '15084084', path: 'VilageFcstInfoService_2.0/getVilageFcst' },
  warn: { org: '기상청', name: '기상특보 조회서비스', id: '15000415', path: 'WthrWrnInfoService/getPwnStatus' },
};

export function src(kind, fetched_at, extra = {}) {
  const s = SRC[kind];
  return { org: s.org, dataset: s.name, dataset_id: s.id, data_time: extra.data_time || null, fetched_at: fetched_at || null, ...(extra.stale ? { note: '저장본, 갱신 못 함' } : {}) };
}

/** 중기 발표 시각 후보: 가장 최근 18시, 06시 순 [가정: 2026-11-26부터 18시 한 번] */
export function midTmFcCandidates(now = new Date()) {
  const k = nowKst(now);
  const today = k.toISOString().slice(0, 10);
  const h = k.getUTCHours();
  const out = [];
  if (h >= 18) out.push(`${compact(today)}1800`);
  if (h >= 6) out.push(`${compact(today)}0600`);
  out.push(`${compact(addDays(today, -1))}1800`);
  if (h < 6) out.push(`${compact(addDays(today, -1))}0600`);
  return out;
}

/** 중기해상예보 항목에서 날짜별 오전·오후 최고 파고를 꺼낸다. */
export function parseMidSea(item, tmFc) {
  const base = `${tmFc.slice(0, 4)}-${tmFc.slice(4, 6)}-${tmFc.slice(6, 8)}`;
  const days = {};
  for (const [k, v] of Object.entries(item || {})) {
    const m = k.match(/^wh(\d+)([AB])(Am|Pm)?$/);
    if (!m) continue;
    const n = Number(m[1]);
    const val = Number(v);
    if (!Number.isFinite(val)) continue;
    const date = addDays(base, n);
    const d = (days[date] ||= { date, n, am: {}, pm: {}, all: {} });
    const slot = m[3] === 'Am' ? d.am : m[3] === 'Pm' ? d.pm : d.all;
    if (m[2] === 'A') slot.min = val; else slot.max = val;
  }
  return days;
}

export async function midSea(regId, { env, fetchImpl, now = new Date() } = {}) {
  let last = null;
  for (const tmFc of midTmFcCandidates(now)) {
    const r = await getData({ key: `mid:${regId}:${tmFc}`, path: SRC.mid.path, params: { regId, tmFc, dataType: 'JSON' }, ttl: TTL.mid, env, fetchImpl, numOfRows: 10 });
    last = { ...r, tmFc };
    if (r.ok && r.items.length) return { ...last, days: parseMidSea(r.items[0], tmFc), data_time: `${tmFc.slice(0, 4)}-${tmFc.slice(4, 6)}-${tmFc.slice(6, 8)} ${tmFc.slice(8, 10)}:00` };
    if (r.error && ['no_key', 'quota', 'key_error'].includes(r.error.code)) break;
  }
  return { ...last, days: {} };
}

/** 단기예보 발표 시각: 02, 05, 08, 11, 14, 17, 20, 23시. 발표 뒤 15분부터 받는다고 본다 [가정]. */
export function shortBase(now = new Date()) {
  const k = new Date(nowKst(now).getTime() - 15 * 60000);
  const hours = [2, 5, 8, 11, 14, 17, 20, 23];
  let day = k.toISOString().slice(0, 10);
  const h = k.getUTCHours();
  let base = hours.filter((x) => x <= h).pop();
  if (base === undefined) { base = 23; day = addDays(day, -1); }
  return { base_date: compact(day), base_time: String(base).padStart(2, '0') + '00' };
}

/** 단기예보 파고(WAV)를 날짜별 최고값으로 모은다. */
export async function shortWave(nx, ny, { env, fetchImpl, now = new Date() } = {}) {
  const b = shortBase(now);
  const r = await getData({ key: `short:${nx},${ny}:${b.base_date}${b.base_time}`, path: SRC.short.path, params: { ...b, nx, ny, dataType: 'JSON' }, ttl: TTL.short, env, fetchImpl, numOfRows: 1000 });
  const byDate = {};
  for (const it of r.items || []) {
    if (it.category !== 'WAV') continue;
    const v = Number(it.fcstValue);
    if (!Number.isFinite(v)) continue;
    const date = `${String(it.fcstDate).slice(0, 4)}-${String(it.fcstDate).slice(4, 6)}-${String(it.fcstDate).slice(6, 8)}`;
    const hour = Number(String(it.fcstTime).slice(0, 2));
    const d = (byDate[date] ||= { date, max: -Infinity, day_max: -Infinity, values: 0 });
    d.values++;
    d.max = Math.max(d.max, v);
    if (hour >= 6 && hour <= 18) d.day_max = Math.max(d.day_max, v);
  }
  for (const d of Object.values(byDate)) { if (d.day_max === -Infinity) d.day_max = d.max; }
  return { ...r, byDate, data_time: `${b.base_date.slice(0, 4)}-${b.base_date.slice(4, 6)}-${b.base_date.slice(6, 8)} ${b.base_time.slice(0, 2)}:00`, grid: { nx, ny } };
}

/** 특보 발효 현황. t6=발효 현황 글, t7=예비특보 글 [가정]. */
export async function warnings({ env, fetchImpl } = {}) {
  const r = await getData({ key: `warn:${todayKst()}`, path: SRC.warn.path, params: { dataType: 'JSON' }, ttl: TTL.warn, env, fetchImpl, numOfRows: 10 });
  const it = (r.items || [])[0] || {};
  return { ...r, active_text: it.t6 || '', pre_text: it.t7 || '', data_time: it.tmFc ? String(it.tmFc) : null };
}

/** 글에서 특정 특보 종류가 걸린 구역 목록을 꺼낸다. 예: "o 풍랑주의보 : 서해중부앞바다, ..." */
export function zonesFor(text, kind) {
  if (!text) return [];
  const out = [];
  const parts = text.split(/\n|(?=o\s)/);
  for (const p of parts) {
    const i = p.indexOf(kind);
    if (i < 0) continue;
    const after = p.slice(i + kind.length).replace(/^\s*[:：]\s*/, '');
    out.push(...after.split(/[,，]/).map((s) => s.trim()).filter(Boolean));
  }
  return out;
}

/** 섬의 특보 구역 후보에 풍랑경보/주의보/예비특보가 있는지 */
export function waveWarningFor(warnZones, active, pre) {
  const hit = (zones) => zones.some((z) => warnZones.some((w) => z.includes(w) || w.includes(z.replace(/\(.*\)/, '').trim())));
  const preHit = /풍랑/.test(pre || '') && warnZones.some((w) => (pre || '').includes(w) || (pre || '').includes(w.replace(/앞바다|먼바다/, '')));
  return {
    warning: hit(zonesFor(active, '풍랑경보')),
    advisory: hit(zonesFor(active, '풍랑주의보')),
    preliminary: preHit,
  };
}
