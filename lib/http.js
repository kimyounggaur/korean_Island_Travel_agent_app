// 시간 제한이 있는 fetch. 응답 본문은 글로 받고, JSON이면 풀어서 돌려준다.
export async function fetchText(url, { timeoutMs = 8000, headers = {}, method = 'GET', body } = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  const started = Date.now();
  try {
    const res = await fetch(url, { method, headers, body, signal: ctrl.signal });
    const text = await res.text();
    let json = null;
    const trimmed = text.trimStart();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try { json = JSON.parse(text); } catch { json = null; }
    }
    return { ok: res.ok, status: res.status, text, json, ms: Date.now() - started };
  } catch (err) {
    return { ok: false, status: 0, text: '', json: null, ms: Date.now() - started,
      error: err.name === 'AbortError' ? 'timeout' : String(err.message || err) };
  } finally {
    clearTimeout(t);
  }
}
