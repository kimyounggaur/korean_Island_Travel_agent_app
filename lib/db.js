// Supabase 호출. 공개 키(anon/publishable)로 public.ia_* 함수만 부른다.
// 쓰기는 IA_WRITE_SECRET 을 함께 보낸다. 설정이 없으면 null 을 돌려주고 메모리로만 동작한다.
import { fetchText } from './http.js';

export function dbReady(env = process.env) {
  return Boolean(env.SUPABASE_URL && env.SUPABASE_ANON_KEY);
}

export function canWrite(env = process.env) {
  return dbReady(env) && Boolean(env.IA_WRITE_SECRET);
}

export async function rpc(name, args = {}, { env = process.env, write = false, timeoutMs = 6000 } = {}) {
  if (!dbReady(env)) return { ok: false, error: 'db_not_configured', data: null };
  if (write && !env.IA_WRITE_SECRET) return { ok: false, error: 'no_write_secret', data: null };
  const body = write ? { p_secret: env.IA_WRITE_SECRET, ...args } : args;
  const res = await fetchText(`${env.SUPABASE_URL.replace(/\/$/, '')}/rest/v1/rpc/${name}`, {
    method: 'POST',
    timeoutMs,
    headers: {
      apikey: env.SUPABASE_ANON_KEY,
      Authorization: `Bearer ${env.SUPABASE_ANON_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) return { ok: false, error: `db_error_${res.status || res.error}`, data: null };
  return { ok: true, data: res.json ?? (res.text === '' ? null : res.text) };
}
