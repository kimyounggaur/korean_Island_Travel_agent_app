// 예약 작업 본체
import { statusByDate, allLines } from './sources/komsa.js';
import { runDataTest } from './datatest.js';
import { callTool } from './tools/index.js';
import { rpc, canWrite } from './db.js';
import { todayKst, addDays, isoKst, nowKst } from './time.js';
import { hasKey } from './datago.js';

export const WEEKEND_ISLANDS = [
  { id: '287201008', name: '덕적도' },
  { id: '287201005', name: '백령도' },
  { id: '287201023', name: '연평도' },
  { id: '287201018', name: '자월도' },
];

export async function runDaily({ env = process.env, fetchImpl, trigger = 'cron' } = {}) {
  const today = todayKst();
  const out = { run_at: isoKst(), today, steps: {} };
  if (!hasKey(env)) { out.steps.note = '서비스키가 없어 자료를 부르지 않음'; }
  else {
    // 자료 시험 기간: 시험이 운항상태와 운항노선도 함께 쌓는다.
    const t = await runDataTest({ env, fetchImpl, trigger });
    out.steps.data_test = t.summary;
    if (!t.results?.T1?.ok) {
      // 시험이 실패해도 운항상태는 한 번 더 시도해 쌓는다.
      const st = await statusByDate(today, { env, fetchImpl });
      if (st.ok && canWrite(env)) {
        await rpc('ia_upsert_sailings', { p_date: today, p_rows: st.rows.map((r) => ({ ship_name: r.ship, ship_code: r.ship_code, depart_time: r.departure_time || '', route_name: r.route, license_route_name: r.license_route, status_raw: r.status_raw, status_class: r.status_class, control_reason: r.control_reason })) }, { env, write: true });
      }
      out.steps.status_retry = st.ok ? st.rows.length : st.error;
    }
  }
  if (canWrite(env)) {
    const f = await rpc('ia_fill_actuals', { p_date: today }, { env, write: true });
    out.steps.fill_actuals = f.ok ? f.data : f.error;
  }
  return out;
}

export async function runWeekendCheck({ env = process.env, fetchImpl } = {}) {
  const k = nowKst();
  const dow = k.getUTCDay(); // 5 = 금
  const sat = addDays(todayKst(), (6 - dow + 7) % 7 || 7);
  const sun = addDays(sat, 1);
  const results = [];
  for (const isl of WEEKEND_ISLANDS) {
    const r = await callTool('assess_departure', { island_id: isl.id, go_date: sat, return_date: sun }, env, fetchImpl, { origin: 'weekend_check' });
    results.push({ island: isl.name, overall: r.overall, legs: (r.legs || []).map((l) => ({ direction: l.direction, date: l.date, level: l.level, reasons: l.reasons })), logged: r.logged_ids });
  }
  return { run_at: isoKst(), saturday: sat, sunday: sun, results };
}
