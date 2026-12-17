// 한국 시간(KST, UTC+9) 도우미. 모든 날짜와 시각은 한국 시간으로 다룬다(설계 7.1).
const KST_OFFSET_MS = 9 * 3600 * 1000;

export function nowKst(now = new Date()) {
  return new Date(now.getTime() + KST_OFFSET_MS);
}

/** 'YYYY-MM-DD' (한국 날짜) */
export function todayKst(now = new Date()) {
  return nowKst(now).toISOString().slice(0, 10);
}

/** 한국 시각 ISO 문자열, 예: 2026-12-17T16:30:00+09:00 */
export function isoKst(now = new Date()) {
  return nowKst(now).toISOString().slice(0, 19) + '+09:00';
}

export function isValidDate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

export function addDays(dateStr, n) {
  const d = new Date(dateStr + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function daysBetween(fromStr, toStr) {
  return Math.round((new Date(toStr + 'T00:00:00Z') - new Date(fromStr + 'T00:00:00Z')) / 86400000);
}

export function compact(dateStr) {
  return dateStr.replaceAll('-', '');
}

/** '20261217' 또는 '2026-12-17' -> '2026-12-17' */
export function normDate(v) {
  if (v == null) return null;
  const s = String(v).replace(/[^0-9]/g, '');
  if (s.length < 8) return null;
  return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
}

/** '0830', '08:30', '830', '20261217083000' -> '08:30' */
export function normTime(v) {
  if (v == null || v === '') return null;
  let s = String(v).trim();
  const m = s.match(/(\d{1,2}):(\d{2})/);
  if (m) return `${m[1].padStart(2, '0')}:${m[2]}`;
  s = s.replace(/[^0-9]/g, '');
  if (s.length >= 12) s = s.slice(8, 12);
  if (s.length === 3) s = '0' + s;
  if (s.length !== 4) return null;
  return `${s.slice(0, 2)}:${s.slice(2, 4)}`;
}

export function weekdayKo(dateStr) {
  return ['일', '월', '화', '수', '목', '금', '토'][new Date(dateStr + 'T00:00:00Z').getUTCDay()];
}
