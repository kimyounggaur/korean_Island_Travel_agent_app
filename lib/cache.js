// 저장본(설계 9.1). 함수 안 메모리 + 데이터베이스. 자료를 새로 못 부르면 저장본으로 답하고 기준 시각을 밝힌다.
import { rpc, canWrite, dbReady } from './db.js';
import { allowCall, countCall, sourceOf } from './quota.js';
import { callOnce, callAllPages, hasKey } from './datago.js';

export const TTL = { status: 600, schedule: 1800, tmr: 3600, warn: 600, short: 3600, mid: 21600, lines: 7 * 86400 };

const mem = new Map(); // key -> { value, fetched_at, expires_at }

async function readCache(key, env) {
  const m = mem.get(key);
  if (m) return m;
  if (!dbReady(env)) return null;
  const r = await rpc('ia_cache_get', { p_key: key }, { env });
  if (r.ok && r.data && r.data.value !== undefined) {
    const v = { value: r.data.value, fetched_at: r.data.fetched_at, expires_at: r.data.expires_at };
    mem.set(key, v);
    return v;
  }
  return null;
}

async function writeCache(key, value, ttl, env) {
  const now = Date.now();
  const v = { value, fetched_at: new Date(now).toISOString(), expires_at: new Date(now + ttl * 1000).toISOString() };
  mem.set(key, v);
  if (canWrite(env)) await rpc('ia_cache_put', { p_key: key, p_value: value, p_ttl_s: ttl }, { env, write: true });
  return v;
}

export function clearMemCache() { mem.clear(); }

/**
 * 공공데이터포털 자료를 저장본과 함께 받는다.
 * 돌려주는 것: { ok, items, fetched_at, stale, error, from_cache }
 */
export async function getData({ key, path, params, ttl, allPages = false, env = process.env, fetchImpl, maxPages = 10, numOfRows = 100 }) {
  const cached = await readCache(key, env);
  const fresh = cached && new Date(cached.expires_at).getTime() > Date.now();
  if (fresh) return { ok: true, items: cached.value.items || [], fetched_at: cached.fetched_at, from_cache: true, stale: false, meta: cached.value.meta };
  const source = sourceOf(path);
  const staleAnswer = (error) => cached
    ? { ok: true, items: cached.value.items || [], fetched_at: cached.fetched_at, from_cache: true, stale: true, error, meta: cached.value.meta }
    : { ok: false, items: [], error };
  if (!hasKey(env)) return staleAnswer({ code: 'no_key', detail: '서비스키가 아직 서버에 없음' });
  const q = await allowCall(source, env);
  if (!q.allowed) return staleAnswer({ code: 'quota', detail: `오늘 호출 한도의 80%를 써서 새로 부르지 않음 (${q.used}/${q.limit})` });
  const r = allPages
    ? await callAllPages(path, params, { env, fetchImpl, maxPages, numOfRows })
    : await callOnce(path, { pageNo: 1, numOfRows, ...params }, { env, fetchImpl });
  await countCall(source, r.pages || 1, env);
  if (!r.ok) return staleAnswer(r.error);
  const meta = { keys: r.keys || [], total: r.total ?? null, format: r.format, ms: r.ms, pages: r.pages || 1 };
  const v = await writeCache(key, { items: r.items, meta }, ttl, env);
  return { ok: true, items: r.items, fetched_at: v.fetched_at, from_cache: false, stale: false, error: r.error, meta };
}
