// 자료 시험 T1~T10(설계 11장). 서버에서 돌리고 결과를 데이터베이스에 남긴다.
// 응답의 실제 항목 이름(keys)과 첫 줄 예시를 함께 남겨 후보표(fieldmap.js)를 고칠 수 있게 한다.
import { callOnce, callAllPages, hasKey } from './datago.js';
import { SRC as K, SCHEDULE_PARAM_VARIANTS, normStatus, normSchedule, normTmr, normLine, saveScheduleVariant } from './sources/komsa.js';
import { SRC as W, midTmFcCandidates, parseMidSea, shortBase, zonesFor } from './sources/kma.js';
import { resolvedKeys } from './fieldmap.js';
import { toGrid } from './kmagrid.js';
import { todayKst, addDays, compact, isoKst } from './time.js';
import { rpc, canWrite } from './db.js';
import { countCall } from './quota.js';
import { ISLANDS } from './data/islands.js';

const INCHEON_HINTS = [...new Set(ISLANDS.filter((i) => i.inhabited).flatMap((i) => i.port_hints || []).concat(['인천', '방아머리', '대부']))];
const SMALL_ROUTE_HINTS = ['문갑', '굴업', '백아', '울도', '볼음', '주문', '아차', '서검', '미법', '소야', '승봉', '이작'];

function isIncheon(row) {
  const hay = [row.route, row.license_route, row.departs_from].filter(Boolean).join(' ');
  return INCHEON_HINTS.some((h) => hay.includes(h));
}

function brief(r) {
  return { ok: r.ok, items: r.items?.length ?? 0, total: r.total ?? null, pages: r.pages ?? 1, ms: r.ms ?? null, format: r.format || null, error: r.error || null, keys: r.keys || [], sample: r.raw_sample || null };
}

export async function runDataTest({ env = process.env, fetchImpl, trigger = 'manual', save = true } = {}) {
  const started = Date.now();
  const today = todayKst();
  const tomorrow = addDays(today, 1);
  const results = {};
  const timings = [];
  const opts = { env, fetchImpl };
  if (!hasKey(env)) {
    return { summary: { ok: false, reason: '서비스키(DATA_GO_KR_KEY)가 서버 환경변수에 없어요', run_at: isoKst() }, results: {} };
  }
  const tally = { komsa: 0, kma: 0 };
  const track = (src, r) => { tally[src] += r.pages || 1; if (r.ms != null) timings.push({ src, ms: r.ms, ok: r.ok }); return r; };

  // T1 운항상태: 날짜만 넣어 그날 전국 배
  const t1 = track('komsa', await callAllPages(K.status.path, { rlvtYmd: compact(today) }, { ...opts, maxPages: 15 }));
  const rows = (t1.items || []).map(normStatus);
  const inc = rows.filter(isIncheon);
  const incRoutes = [...new Set(inc.map((r) => r.route).filter(Boolean))];
  results.T1 = { ...brief(t1), resolved: resolvedKeys(t1.items?.[0]), ships_total: new Set(rows.map((r) => r.ship)).size, incheon_rows: inc.length, incheon_routes: incRoutes, pass: t1.ok && incRoutes.length >= 10, note: '통과 기준: 인천 15개 항로의 배가 거의 다 보임 (10개 이상으로 봄) [가정]' };
  if (canWrite(env) && rows.length) {
    await rpc('ia_upsert_sailings', { p_date: today, p_rows: rows.map((r) => ({ ship_name: r.ship, ship_code: r.ship_code, depart_time: r.departure_time || '', route_name: r.route, license_route_name: r.license_route, status_raw: r.status_raw, status_class: r.status_class, control_reason: r.control_reason })) }, { env, write: true });
  }

  // T2 작은 항로 배 3척의 운항 스케줄. 입력 이름 후보를 차례로 써 본다.
  const small = [...new Set(inc.filter((r) => SMALL_ROUTE_HINTS.some((h) => (r.route || '').includes(h))).map((r) => r.ship))].slice(0, 3);
  const picks = small.length ? small : [...new Set(inc.map((r) => r.ship))].slice(0, 3);
  const t2 = { ships: picks, tries: [], pass: false };
  let variant = null;
  for (const ship of picks) {
    const order = variant != null ? [variant] : SCHEDULE_PARAM_VARIANTS.map((_, i) => i);
    for (const i of order) {
      const r = track('komsa', await callOnce(K.schedule.path, { pageNo: 1, numOfRows: 50, ...SCHEDULE_PARAM_VARIANTS[i](compact(today), ship) }, opts));
      const norm = (r.items || []).map(normSchedule);
      const filled = norm.filter((x) => x.departure_time && x.departs_from).length;
      t2.tries.push({ ship, variant: i, params: Object.keys(SCHEDULE_PARAM_VARIANTS[i]('', '')), ...brief(r), resolved: resolvedKeys(r.items?.[0]), filled_rows: filled, control_reasons: norm.map((x) => x.control_reason).filter(Boolean) });
      if (r.ok && r.items.length) { if (variant == null) { variant = i; await saveScheduleVariant(i, env); } if (filled) t2.pass = true; break; }
      if (r.error && ['quota', 'key_error'].includes(r.error.code)) break;
    }
  }
  t2.variant = variant;
  results.T2 = t2;

  // T3 운항상태 값 목록
  const statusValues = {};
  for (const r of rows) statusValues[r.status_raw ?? '(빈값)'] = (statusValues[r.status_raw ?? '(빈값)'] || 0) + 1;
  results.T3 = { values: statusValues, classes: rows.reduce((a, r) => ({ ...a, [r.status_class]: (a[r.status_class] || 0) + 1 }), {}), pass: Object.keys(statusValues).length > 0, note: '매일 쌓아서 본다' };

  // T4 통제사유
  const ctlRows = rows.filter((r) => r.status_class === 'controlled');
  results.T4 = { controlled_rows: ctlRows.length, with_reason_in_status: ctlRows.filter((r) => r.control_reason).length, reasons_from_schedule: t2.tries.flatMap((t) => t.control_reasons), pass: ctlRows.length ? ctlRows.some((r) => r.control_reason) || t2.tries.some((t) => t.control_reasons.length) : null, note: ctlRows.length ? '' : '오늘 통제가 없어 판단 보류' };

  // T5 내일의 운항예보(상세)
  const t5 = track('komsa', await callAllPages(K.tmr.path, { ilja: compact(tomorrow) }, { ...opts, maxPages: 5 }));
  const tmr = (t5.items || []).map(normTmr);
  const branches = [...new Set(tmr.map((r) => r.branch).filter(Boolean))];
  results.T5 = { ...brief(t5), resolved: resolvedKeys(t5.items?.[0]), branches, incheon_rows: tmr.filter((r) => (r.branch || '').includes('인천') || isIncheon(r)).length, forecast_values: [...new Set(tmr.map((r) => r.forecast_raw))].slice(0, 20), pass: tmr.some((r) => (r.branch || '').includes('인천') || isIncheon(r)) };

  // T6 운항노선
  const t6 = track('komsa', await callAllPages(K.lines.path, {}, { ...opts, maxPages: 20 }));
  const lines = (t6.items || []).map(normLine);
  const portNames = [...new Set(lines.map((l) => l.port_name).filter(Boolean))];
  const incPorts = portNames.filter((p) => INCHEON_HINTS.some((h) => p.includes(h)));
  results.T6 = { ...brief(t6), resolved: resolvedKeys(t6.items?.[0]), routes: new Set(lines.map((l) => l.route_key)).size, ports: portNames.length, incheon_port_names: incPorts, pass: portNames.length >= 100 && incPorts.length >= 10, note: '통과 기준: 기항지 300곳 안팎 (100곳 이상으로 봄), 인천 기항지 이름 확인 [가정]' };
  if (canWrite(env) && lines.length) {
    for (let i = 0; i < lines.length; i += 500) await rpc('ia_upsert_lines', { p_rows: lines.slice(i, i + 500) }, { env, write: true, timeoutMs: 15000 });
  }

  // T7 중기해상 서해중부
  let t7 = null, tmFc = null;
  for (const c of midTmFcCandidates()) {
    t7 = track('kma', await callOnce(W.mid.path, { pageNo: 1, numOfRows: 10, regId: '12A20000', tmFc: c, dataType: 'JSON' }, opts));
    tmFc = c;
    if (t7.ok && t7.items.length) break;
  }
  const mid = t7?.items?.[0] ? parseMidSea(t7.items[0], tmFc) : {};
  results.T7 = { ...brief(t7 || {}), tmFc, days: Object.values(mid).map((d) => ({ date: d.date, am_max: d.am.max ?? null, pm_max: d.pm.max ?? null, max: d.all.max ?? null })), pass: Object.values(mid).some((d) => Number.isFinite(d.am.max ?? d.all.max)) };

  // T8 단기예보 파고, 덕적도 근처 격자 [가정 좌표]
  const deok = ISLANDS.find((i) => i.name === '덕적도');
  const g = toGrid(deok.sea_zone.lat, deok.sea_zone.lon);
  const b = shortBase();
  const t8 = track('kma', await callOnce(W.short.path, { pageNo: 1, numOfRows: 1000, ...b, ...g, dataType: 'JSON' }, opts));
  const wav = (t8.items || []).filter((x) => x.category === 'WAV');
  results.T8 = { ...brief({ ...t8, raw_sample: undefined }), grid: g, base: b, categories: [...new Set((t8.items || []).map((x) => x.category))], wav_count: wav.length, wav_sample: wav.slice(0, 5).map((x) => ({ date: x.fcstDate, time: x.fcstTime, v: x.fcstValue })), pass: wav.some((x) => Number.isFinite(Number(x.fcstValue))) };

  // T9 특보 구역 이름
  const t9 = track('kma', await callOnce(W.warn.path, { pageNo: 1, numOfRows: 10, dataType: 'JSON' }, opts));
  const it = t9.items?.[0] || {};
  const zoneNames = [...new Set([...zonesFor(it.t6, '풍랑주의보'), ...zonesFor(it.t6, '풍랑경보'), ...zonesFor(it.t6, '강풍주의보')])];
  results.T9 = { ...brief(t9), active_text: (it.t6 || '').slice(0, 1500), pre_text: (it.t7 || '').slice(0, 800), wave_zone_names: zoneNames, incheon_zone_seen: /인천|서해중부/.test(it.t6 || '') , pass: t9.ok, note: '구역 이름은 특보가 있는 날 쌓아서 본다' };

  // T10 응답 시간과 호출 수
  const ms = timings.map((t) => t.ms);
  results.T10 = { calls: tally, avg_ms: ms.length ? Math.round(ms.reduce((a, b) => a + b, 0) / ms.length) : null, max_ms: ms.length ? Math.max(...ms) : null, failures: timings.filter((t) => !t.ok).length, pass: ms.length > 0 && Math.max(...ms) < 8000 };
  await countCall('komsa', tally.komsa, env);
  await countCall('kma', tally.kma, env);

  const gate = results.T1.pass && results.T2.pass;
  const summary = {
    run_at: isoKst(), trigger, ms: Date.now() - started,
    pass: Object.fromEntries(Object.entries(results).map(([k, v]) => [k, v.pass])),
    gate: gate ? '통과: T1과 T2가 통과해 제작을 계속함' : 'T1 또는 T2 실패/미확인: 인천 범위로 좁히고 손 검수 중심 (설계 11장)',
  };
  if (save && canWrite(env)) await rpc('ia_save_test_run', { p_trigger: trigger, p_summary: summary, p_results: results }, { env, write: true, timeoutMs: 15000 });
  return { summary, results };
}
