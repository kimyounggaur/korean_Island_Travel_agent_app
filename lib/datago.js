// 공공데이터포털(apis.data.go.kr) 호출 도우미.
// 서비스키는 환경변수 DATA_GO_KR_KEY 에서만 읽는다(설계 10.4). 키를 글로 남기지 않는다.
import { fetchText } from './http.js';

export const BASE = 'https://apis.data.go.kr/';

export function hasKey(env = process.env) {
  return Boolean(env.DATA_GO_KR_KEY && env.DATA_GO_KR_KEY.trim());
}

/** 포털이 주는 키는 "인코딩"(% 포함)과 "디코딩" 두 가지다. 어느 쪽을 넣어도 되게 한다. */
export function encodeKey(raw) {
  const k = raw.trim();
  return /%[0-9A-Fa-f]{2}/.test(k) ? k : encodeURIComponent(k);
}

export function buildUrl(path, params, env = process.env) {
  const qs = [`serviceKey=${encodeKey(env.DATA_GO_KR_KEY || '')}`];
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === '') continue;
    qs.push(`${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`);
  }
  return BASE + path + '?' + qs.join('&');
}

/** 로그에 남겨도 되도록 키를 가린 주소 */
export function redact(url) {
  return url.replace(/serviceKey=[^&]*/, 'serviceKey=***');
}

// ---- 응답 풀기 ------------------------------------------------------------

function xmlUnescape(s) {
  return s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
}

function xmlTag(text, tag) {
  const m = text.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`));
  return m ? xmlUnescape(m[1]).trim() : null;
}

/** <item>...</item> 안의 단순한 태그들을 객체로 바꾼다. 응답 형식을 모르는 자료를 위한 최소한의 해석기. */
export function parseXmlItems(text) {
  const items = [];
  const re = /<item>([\s\S]*?)<\/item>/g;
  let m;
  while ((m = re.exec(text))) {
    const obj = {};
    const fre = /<([A-Za-z_][\w.-]*)>([\s\S]*?)<\/\1>/g;
    let f;
    while ((f = fre.exec(m[1]))) obj[f[1]] = xmlUnescape(f[2]).trim();
    items.push(obj);
  }
  return items;
}

function asArray(v) {
  if (v == null || v === '') return [];
  return Array.isArray(v) ? v : [v];
}

/** JSON 응답에서 item 목록을 찾는다. 표준(response.body.items.item) 외의 모양도 받아 준다. */
export function findJsonItems(json) {
  if (!json || typeof json !== 'object') return { items: [], total: null, header: null };
  const root = json.response || json;
  const header = root.header || json.header || null;
  const body = root.body || json.body || null;
  let items = [];
  let total = null;
  if (body) {
    total = body.totalCount ?? null;
    const its = body.items;
    if (Array.isArray(its)) items = its;
    else if (its && typeof its === 'object') items = asArray(its.item ?? its);
    else if (Array.isArray(body.item)) items = body.item;
  } else if (Array.isArray(json.data)) {
    items = json.data;
    total = json.totalCount ?? json.currentCount ?? null;
  } else if (Array.isArray(json.items)) {
    items = json.items;
  }
  return { items: items.filter((x) => x && typeof x === 'object'), total: total == null ? null : Number(total), header };
}

/** 포털 오류 응답 해석. 키 문제와 한도 초과를 구별한다. */
export function detectError(res) {
  if (res.error === 'timeout') return { code: 'upstream_error', detail: '응답 시간 초과' };
  if (res.status === 0) return { code: 'upstream_error', detail: res.error || '연결 실패' };
  const t = res.text || '';
  const reason = xmlTag(t, 'returnReasonCode') || xmlTag(t, 'resultCode');
  const authMsg = xmlTag(t, 'returnAuthMsg') || xmlTag(t, 'resultMsg') || xmlTag(t, 'errMsg');
  const jHeader = res.json && (res.json.response?.header || res.json.header);
  const jCode = jHeader?.resultCode ?? res.json?.resultCode;
  const jMsg = jHeader?.resultMsg ?? res.json?.resultMsg;
  const code = String(jCode ?? reason ?? '');
  const msg = String(jMsg ?? authMsg ?? '');
  if (/LIMITED_NUMBER_OF_SERVICE_REQUESTS|EXCEEDS/i.test(msg) || code === '22') return { code: 'quota', detail: '공공데이터포털 호출 한도 초과' };
  if (/SERVICE_KEY|SERVICE KEY|NOT_REGISTERED|UNREGISTERED|DEADLINE/i.test(msg) || ['20', '30', '31', '32'].includes(code))
    return { code: 'key_error', detail: `서비스키 또는 활용신청 문제 (${msg || code})` };
  if (code === '03' || /NODATA|NO_DATA/i.test(msg)) return { code: 'no_data', detail: '자료 없음' };
  if (code && !['00', '0', '000', 'NORMAL_SERVICE', 'INFO-000'].includes(code)) return { code: 'upstream_error', detail: `응답 오류 ${code} ${msg}`.trim() };
  if (!res.ok) return { code: 'upstream_error', detail: `HTTP ${res.status}` };
  return null;
}

/**
 * 한 번 부르기. 결과: { ok, items, total, error, ms, keys, raw_sample }
 * keys: 첫 item의 항목 이름(자료 시험 기록용). raw_sample: 첫 item(키를 포함하지 않음).
 */
export async function callOnce(path, params, { env = process.env, timeoutMs = 8000, fetchImpl } = {}) {
  if (!hasKey(env)) return { ok: false, items: [], error: { code: 'no_key', detail: '서비스키가 아직 서버에 없음' }, ms: 0 };
  const url = buildUrl(path, { ...params }, env);
  const res = fetchImpl ? await fetchImpl(url) : await fetchText(url, { timeoutMs });
  const err = detectError(res);
  let items = [];
  let total = null;
  if (res.json) ({ items, total } = findJsonItems(res.json));
  else if (res.text && res.text.includes('<item>')) items = parseXmlItems(res.text);
  if (total == null && res.text) {
    const tc = xmlTag(res.text, 'totalCount');
    if (tc != null) total = Number(tc);
  }
  if (err && err.code !== 'no_data') return { ok: false, items: [], total, error: err, ms: res.ms, status: res.status };
  return {
    ok: true, items, total, error: items.length ? null : { code: 'no_data', detail: '자료 없음' }, ms: res.ms, status: res.status,
    format: res.json ? 'json' : (res.text.trimStart().startsWith('<') ? 'xml' : 'text'),
    keys: items[0] ? Object.keys(items[0]) : [],
    raw_sample: items[0] || null,
  };
}

/** 쪽수를 끝까지 받는다(최대 maxPages). */
export async function callAllPages(path, params, { numOfRows = 100, maxPages = 10, ...opts } = {}) {
  const all = [];
  let pages = 0;
  let first = null;
  let totalMs = 0;
  for (let p = 1; p <= maxPages; p++) {
    const r = await callOnce(path, { ...params, pageNo: p, numOfRows }, opts);
    pages++;
    totalMs += r.ms || 0;
    if (!first) first = r;
    if (!r.ok) return { ...r, items: all, pages, ms: totalMs };
    all.push(...r.items);
    const total = r.total;
    if (!r.items.length || r.items.length < numOfRows || (total != null && all.length >= total)) break;
  }
  return { ...first, ok: true, items: all, pages, ms: totalMs, error: all.length ? null : { code: 'no_data', detail: '자료 없음' } };
}
