// 호출 수 세기(설계 9.2). 자료마다 하루(한국 날짜) 한도를 두고 80%를 넘으면 새로 부르지 않는다.
import { rpc, canWrite } from './db.js';
import { todayKst } from './time.js';

// 하루 한도 [가정]. 공단 개발계정 100. 기상청은 보통 1만이지만 확인 전이라 넉넉히만 잡는다.
export const DAILY_LIMITS = { komsa: 100, kma: 1000 };
export const STOP_RATIO = 0.8;

const mem = new Map(); // `${day}:${source}` -> count

export function sourceOf(path) {
  return path.startsWith('B554035/') ? 'komsa' : 'kma';
}

export async function currentCount(source, env = process.env) {
  const day = todayKst();
  const local = mem.get(`${day}:${source}`) || 0;
  if (!canWrite(env)) return local;
  const r = await rpc('ia_get_counts', { p_day: day }, { env });
  const remote = r.ok && r.data ? Number(r.data[source] || 0) : 0;
  return Math.max(local, remote);
}

export async function allowCall(source, env = process.env) {
  const limit = Number(env[`QUOTA_${source.toUpperCase()}`] || DAILY_LIMITS[source] || 100);
  const n = await currentCount(source, env);
  return { allowed: n < Math.floor(limit * STOP_RATIO), used: n, limit };
}

export async function countCall(source, n = 1, env = process.env) {
  const day = todayKst();
  const key = `${day}:${source}`;
  mem.set(key, (mem.get(key) || 0) + n);
  if (canWrite(env)) {
    const r = await rpc('ia_count_call', { p_day: day, p_source: source, p_n: n }, { env, write: true });
    if (r.ok && typeof r.data === 'number') mem.set(key, Math.max(mem.get(key), r.data));
  }
}
