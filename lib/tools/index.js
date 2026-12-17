// MCP 도구 6종(설계 7장). 모두 읽기 전용이고 묻는 사람의 정보를 받지 않는다.
import { search, getById, REGISTRY_META } from '../registry.js';
import { shipsForIsland, hintsFor, rowMatches } from '../link.js';
import { scheduleByShip, statusByDate, src as ksrc } from '../sources/komsa.js';
import { assessDay, makeContext, directionOf } from '../assess.js';
import { LEVEL, worse, RULES_VERSION, phrase } from '../rules.js';
import { todayKst, isValidDate, addDays, daysBetween, isoKst, weekdayKo } from '../time.js';
import { rpc, dbReady, canWrite } from '../db.js';

const REG_SRC = { org: '인천광역시', dataset: '인천시 섬포털 섬 목록(197곳) + 에이전트 검수표 초안 v0.1', dataset_id: null, data_time: '2026-12-17', fetched_at: null };

const ERR_KO = {
  no_key: '공공데이터포털 서비스키가 아직 서버에 없어서 배편 자료를 부를 수 없어요',
  key_error: '서비스키나 활용신청에 문제가 있어 자료를 받지 못했어요',
  quota: '오늘 호출 한도에 가까워 새로 부르지 않았어요',
  upstream_error: '자료 기관의 응답에 오류가 있었어요',
  no_data: '자료가 없어요',
};

function errOut(code, detail) {
  return { error: { code, message: ERR_KO[code] || detail || code, detail: detail || null } };
}

function dateKo(d) {
  return `${Number(d.slice(5, 7))}월 ${Number(d.slice(8, 10))}일(${weekdayKo(d)})`;
}

function islandOr404(id) {
  const isl = getById(id);
  return isl;
}

/** 등급이 2가 아니면 배편 판단 대신 등급에 맞는 답(설계 5.1) */
function gradeAnswer(isl) {
  const g = isl.access_grade;
  const via = isl.review?.['거치는 섬'];
  switch (g) {
    case 1: return `${isl.name}은(는) 다리로 육지와 이어져 있어 차나 버스로 갈 수 있어요. 길 안내는 지도 앱을 쓰세요. 배편 판단은 하지 않아요.`;
    case 3: return `${isl.name}은(는) 정기 여객선이 없고 ${isl.access_methods?.some((m) => m.type === 'tidal_road') ? '물때에 따라 열리는 노두길로' : '도선이나 행정선으로'} 갈 수 있어요. 실시간 판단은 하지 못해요.`;
    case 4: return `${isl.name}은(는) 대중교통으로 갈 방법이 확인되지 않았어요. 낚싯배나 전세선은 안내하지 않아요.`;
    case 5: return `${isl.name}은(는) 출입이 제한된 섬이에요 (${isl.grade_reason}).`;
    default: return `${isl.name}은(는) 가는 방법을 아직 확인하지 못했어요.`;
  }
}

function islandBrief(isl) {
  return { island_id: isl.island_id, name: isl.name, sigungu: isl.sigungu, inhabited: isl.inhabited, access_grade: isl.access_grade, grade_label: isl.grade_label };
}

// ---------------------------------------------------------------------------
export const TOOLS = [
  {
    name: 'find_island',
    title: '섬 찾기',
    description: '섬 이름으로 섬 대장(v1: 인천 197곳, 인천시 섬포털 목록 기준)을 찾습니다. 같은 이름이 여럿이면 모두 냅니다. 결과의 island_id를 다른 도구에 넣으세요.',
    inputSchema: { type: 'object', properties: { query: { type: 'string', description: '섬 이름 (예: 덕적도, 신도)' }, sido: { type: 'string', description: '시도로 좁히기 (예: 인천)' }, limit: { type: 'integer', minimum: 1, maximum: 20, default: 5 } }, required: ['query'] },
    async run(args, env) {
      const q = String(args.query || '').trim();
      if (!q) return errOut('bad_input', 'query가 비어 있어요');
      const found = search(q, { sido: args.sido, limit: Math.min(Number(args.limit) || 5, 20) });
      let port_only = [];
      if (dbReady(env)) {
        const r = await rpc('ia_find_ports', { p_q: q.replace(/도$/, '') }, { env });
        if (r.ok && Array.isArray(r.data)) {
          const names = new Set(found.map((f) => f.isl.name));
          port_only = r.data.filter((p) => !names.has(p.port_name)).map((p) => ({ ...p, note: '섬 대장에는 없고 기항지로만 있음. 접근 등급 0' }));
        }
      }
      const candidates = found.map((f) => ({ ...islandBrief(f.isl), match: f.match, grade_by: f.isl.grade_by }));
      const summary = candidates.length
        ? `${candidates.length}곳을 찾았어요: ${candidates.map((c) => `${c.name}(${c.sigungu}, ${c.grade_label})`).join(', ')}`
        : `섬 대장(인천 197곳)에서 "${q}"을(를) 찾지 못했어요. v1은 인천 섬만 대장에 있어요.`;
      return { summary, candidates, port_only, coverage: `섬 대장 ${REGISTRY_META.count}곳 (${REGISTRY_META.source})`, sources: [REG_SRC] };
    },
  },
  {
    name: 'get_island',
    title: '섬 정보',
    description: '섬 하나의 정보와 접근 등급(1 다리, 2 정기 여객선, 3 다른 정기 방법, 4 방법 없음, 5 출입 제한, 0 미확인), 가는 방법, 확인처를 냅니다. 등급이 자동 판정인지 사람 검수인지도 밝힙니다.',
    inputSchema: { type: 'object', properties: { island_id: { type: 'string' } }, required: ['island_id'] },
    async run(args) {
      const isl = islandOr404(args.island_id);
      if (!isl) return errOut('not_found', '그런 island_id가 없어요. find_island로 먼저 찾으세요');
      const r = isl.review || {};
      return {
        summary: `${isl.name} (${isl.sigungu}): ${isl.access_grade}등급, ${isl.grade_label}. ${isl.grade_by} 판정.`,
        island: { name: isl.name, aliases: isl.aliases, sido: isl.sido, sigungu: isl.sigungu, eupmyeondong: isl.eupmyeondong, inhabited: isl.inhabited, management_type: isl.management_type },
        access: { grade: isl.access_grade, label: isl.grade_label, methods: isl.access_methods, reason: isl.grade_reason, grade_by: isl.grade_by, checked_at: isl.checked_at, answer: isl.access_grade === 2 ? null : gradeAnswer(isl) },
        how_to_get_there: r['가는 방법'] || null,
        via_islands: r['거치는 섬'] || null,
        ports: r['기항지'] || null,
        port_name_hints: isl.port_hints,
        entry_conditions: r['출입 조건'] || null,
        contacts: r['확인처'] ? [r['확인처']] : [],
        note: r['메모'] || null,
        marks: '[확인] 출처로 확인, [추정] 미루어 짐작, [미확인] 확인 못 함',
        sources: [REG_SRC],
      };
    },
  },
  {
    name: 'get_ferry_schedule',
    title: '배편 조회',
    description: '섬에 다니는 여객선의 그날 배 시간과 통제 사유를 냅니다(한국해양교통안전공단 운항 스케줄). 도착 시각은 자료에 없어 내지 않습니다.',
    inputSchema: { type: 'object', properties: { island_id: { type: 'string' }, date: { type: 'string', description: 'YYYY-MM-DD, 기본 오늘' }, direction: { type: 'string', enum: ['to_island', 'from_island', 'both'], default: 'both' } }, required: ['island_id'] },
    async run(args, env, fetchImpl) {
      const isl = islandOr404(args.island_id);
      if (!isl) return errOut('not_found');
      const date = args.date || todayKst();
      if (!isValidDate(date)) return errOut('bad_input', 'date는 YYYY-MM-DD');
      if (isl.access_grade !== 2) return { summary: gradeAnswer(isl), date, sailings: [], sources: [REG_SRC] };
      const link = await shipsForIsland(isl, { env, fetchImpl });
      if (!link.ships.length) {
        const e = link.error;
        return { summary: e ? ERR_KO[e.code] || e.detail : `${isl.name}에 다니는 여객선을 아직 연결표에서 찾지 못했어요.`, date, sailings: [], ...(e ? errOut(e.code, e.detail) : {}), not_covered: ['섬과 여객선 연결표가 아직 비어 있을 수 있어요'], sources: [REG_SRC] };
      }
      const hints = hintsFor(isl);
      const sailings = [];
      const errors = [];
      const sources = [];
      for (const s of link.ships.slice(0, 4)) {
        const r = await scheduleByShip(date, s.ship, { env, fetchImpl });
        if (!r.ok || !r.rows.length) { errors.push({ ship: s.ship, ...(r.error || { code: 'no_data' }) }); continue; }
        sources.push(ksrc('schedule', r.fetched_at, { stale: r.stale }));
        for (const row of r.rows) {
          const dir = directionOf(row, hints);
          if (args.direction && args.direction !== 'both' && dir !== 'unknown' && dir !== args.direction) continue;
          sailings.push({ ...row, ship: row.ship || s.ship, direction: dir });
        }
      }
      sailings.sort((a, b) => String(a.departure_time).localeCompare(String(b.departure_time)));
      const summary = sailings.length
        ? `${dateKo(date)} ${isl.name} 쪽 배 ${sailings.length}편: ${sailings.slice(0, 6).map((x) => `${x.departure_time || '시각?'} ${x.departs_from || ''}발 ${x.ship}${x.control_reason ? ' (통제: ' + x.control_reason + ')' : ''}`).join(', ')}`
        : `${dateKo(date)} ${isl.name} 쪽 배 시간을 받지 못했어요${errors[0] ? ': ' + (ERR_KO[errors[0].code] || errors[0].detail) : ''}.`;
      return { summary, date, sailings, ships_considered: link.ships.map((s) => s.ship), link_basis: link.basis, errors, not_covered: ['도착 시각은 자료에 없음', '가는 편과 오는 편은 출항지 이름으로 가름 [가정]'], sources };
    },
  },
  {
    name: 'get_sailing_status',
    title: '운항 상태',
    description: '오늘이나 어제, 섬에 다니는 배의 실제 운항 상태(운항, 통제 등)를 냅니다(한국해양교통안전공단 운항상태). 원래 값은 status_raw에 그대로 둡니다.',
    inputSchema: { type: 'object', properties: { island_id: { type: 'string' }, date: { type: 'string', description: '오늘(기본) 또는 어제' } }, required: ['island_id'] },
    async run(args, env, fetchImpl) {
      const isl = islandOr404(args.island_id);
      if (!isl) return errOut('not_found');
      const date = args.date || todayKst();
      const n = isValidDate(date) ? daysBetween(todayKst(), date) : null;
      if (n !== 0 && n !== -1) return errOut('bad_input', '운항 상태는 오늘과 어제만 볼 수 있어요');
      if (isl.access_grade !== 2) return { summary: gradeAnswer(isl), sailings: [], sources: [REG_SRC] };
      const st = await statusByDate(date, { env, fetchImpl });
      if (!st.ok) return { summary: ERR_KO[st.error?.code] || st.error?.detail, sailings: [], ...errOut(st.error?.code, st.error?.detail), sources: [] };
      const hints = hintsFor(isl);
      const sailings = st.rows.filter((r) => rowMatches(r, hints)).map((r) => ({ ship: r.ship, route: r.route, departs_from: r.departs_from, departure_time: r.departure_time, status: r.status_class === 'controlled' ? '통제' : r.status_class === 'ran' ? '운항' : '알 수 없음', status_raw: r.status_raw, control_reason: r.control_reason, direction: directionOf(r, hints) }));
      const checked = st.fetched_at ? new Date(new Date(st.fetched_at).getTime() + 9 * 3600000).toISOString().slice(11, 16) : null;
      const ctl = sailings.filter((s) => s.status === '통제');
      const summary = !sailings.length
        ? `${dateKo(date)} 공단 운항상태에서 ${isl.name} 쪽 배를 찾지 못했어요.`
        : ctl.length ? `${isl.name} 쪽 배 ${ctl.length}편이 통제 중이에요 (공단 운항상태, ${checked} 기준).` : `${isl.name} 쪽 배 ${sailings.length}편에 통제 표시가 없어요 (공단 운항상태, ${checked} 기준).`;
      return { summary, date, sailings, checked_at: st.fetched_at, stale: st.stale || false, sources: [ksrc('status', st.fetched_at, { stale: st.stale })] };
    },
  },
  {
    name: 'get_sailing_outlook',
    title: '운항 전망',
    description: '오늘부터 최대 10일 뒤까지 날짜별로 배가 뜰 가능성을 가능성 높음/불확실/가능성 낮음/판단 불가로 냅니다. 판단 보조이며 확정이 아닙니다.',
    inputSchema: { type: 'object', properties: { island_id: { type: 'string' }, from_date: { type: 'string' }, to_date: { type: 'string', description: '최대 10일 뒤' } }, required: ['island_id'] },
    async run(args, env, fetchImpl) {
      const isl = islandOr404(args.island_id);
      if (!isl) return errOut('not_found');
      if (isl.access_grade !== 2) return { summary: gradeAnswer(isl), days: [], sources: [REG_SRC] };
      const today = todayKst();
      const from = args.from_date && isValidDate(args.from_date) ? args.from_date : today;
      let to = args.to_date && isValidDate(args.to_date) ? args.to_date : addDays(from, 6);
      if (daysBetween(today, to) > 10) to = addDays(today, 10);
      if (daysBetween(from, to) < 0) return errOut('bad_input', 'to_date가 from_date보다 앞서요');
      const ctx = makeContext(env, fetchImpl);
      const link = await shipsForIsland(isl, { env, fetchImpl });
      const days = [];
      const sources = [];
      for (let d = from; daysBetween(d, to) >= 0; d = addDays(d, 1)) {
        const a = await assessDay(isl, d, { direction: 'both', ships: link.ships, ctx });
        for (const s of a.sources) if (!sources.some((x) => x.dataset_id === s.dataset_id && x.data_time === s.data_time)) sources.push(s);
        days.push({ date: d, days_ahead: a.days_ahead, level: a.level, why: a.why.join(', '), fact: a.fact || null, signals: a.signals, gaps: a.gaps });
      }
      const summary = days.map((d) => `${dateKo(d.date)} ${d.level}`).join(', ');
      return { summary: `${isl.name} 운항 전망: ${summary}. 판단 보조예요. 전날 오후 공단 내일의 운항예보, 당일 아침 운항상태로 다시 확인하세요.`, days, rules_version: RULES_VERSION, sources };
    },
  },
  {
    name: 'assess_departure',
    title: '출발 판단',
    description: '가는 날(과 오는 날)에 배가 뜰 가능성을 판단하고, 근거와 다시 확인할 때와 곳을 냅니다. 가는 편과 오는 편을 따로 보고 전체는 더 나쁜 쪽으로 합니다. 판단 보조이며 확정이 아닙니다.',
    inputSchema: { type: 'object', properties: { island_id: { type: 'string' }, go_date: { type: 'string' }, return_date: { type: 'string' }, must_be_back_by: { type: 'string', description: '예: 2026-12-28T08:00' } }, required: ['island_id', 'go_date'] },
    async run(args, env, fetchImpl, opts = {}) {
      const isl = islandOr404(args.island_id);
      if (!isl) return errOut('not_found');
      if (!isValidDate(args.go_date) || (args.return_date && !isValidDate(args.return_date))) return errOut('bad_input', '날짜는 YYYY-MM-DD');
      if (isl.access_grade !== 2) return { summary: gradeAnswer(isl), overall: null, legs: [], access_grade: isl.access_grade, sources: [REG_SRC] };
      const ctx = makeContext(env, fetchImpl);
      const link = await shipsForIsland(isl, { env, fetchImpl });
      const hints = hintsFor(isl);
      const legsIn = [{ dir: 'to_island', ko: '가는 편', date: args.go_date }];
      if (args.return_date) legsIn.push({ dir: 'from_island', ko: '오는 편', date: args.return_date });
      const legs = [];
      const sources = [];
      const operators = new Set();
      for (const L of legsIn) {
        let sailings = [];
        const n = daysBetween(todayKst(), L.date);
        if (n >= 0 && n <= 7) {
          for (const s of link.ships.slice(0, 3)) {
            const r = await scheduleByShip(L.date, s.ship, { env, fetchImpl });
            if (r.ok) {
              for (const row of r.rows) {
                const dir = directionOf(row, hints);
                if (dir === 'unknown' || dir === L.dir) sailings.push({ ...row, ship: row.ship || s.ship });
                if (row.operator) operators.add(row.operator);
              }
              if (r.rows.length) sources.push(ksrc('schedule', r.fetched_at, { stale: r.stale }));
            }
          }
        }
        if (L.dir === 'from_island' && args.must_be_back_by && args.must_be_back_by.slice(0, 10) === L.date) {
          const lim = args.must_be_back_by.slice(11, 16);
          sailings = sailings.filter((x) => !x.departure_time || x.departure_time < lim);
        }
        sailings.sort((a, b) => String(a.departure_time).localeCompare(String(b.departure_time)));
        const firstHour = sailings[0]?.departure_time ? Number(sailings[0].departure_time.slice(0, 2)) : null;
        const a = await assessDay(isl, L.date, { direction: L.dir, departureHour: firstHour, ships: link.ships, ctx });
        for (const s of a.sources) if (!sources.some((x) => x.dataset_id === s.dataset_id && x.data_time === s.data_time)) sources.push(s);
        legs.push({ direction: L.ko, date: L.date, days_ahead: a.days_ahead, level: a.level, fact: a.fact || null, reasons: a.why, signals: a.signals, gaps: a.gaps, sailings: sailings.slice(0, 8), last_sailing_before_deadline: L.dir === 'from_island' && args.must_be_back_by ? (sailings.at(-1)?.departure_time || null) : undefined });
      }
      let overall = null;
      for (const l of legs) overall = worse(overall, l.level);
      const advice = [];
      const back = legs.find((l) => l.direction === '오는 편');
      if (back && (back.level === LEVEL.UNSURE || back.level === LEVEL.LOW)) advice.push('오는 날 첫 배로 나오는 일정', '하루 여유를 두는 일정', '일정을 미루는 것');
      if (legs[0].level === LEVEL.LOW) advice.push('가는 날을 미루는 것도 생각해 보세요');
      const recheck = [{ when: '출발 전날 오후', what: '공단 내일의 운항예보' }, { when: '출발 당일 아침', what: '공단 운항상태와 선사 안내' }];
      const contacts = [...operators].map((o) => `선사: ${o}`);
      if (isl.review?.['확인처']) contacts.push(isl.review['확인처']);
      // 검증 기록(설계 12장): 내일 판단만 남긴다. 묻는 사람은 남기지 않는다.
      const logged = [];
      if (canWrite(env)) {
        for (const l of legs) {
          if (l.days_ahead !== 1 && opts.origin !== 'weekend_check') continue;
          const r = await rpc('ia_log_assessment', { p_row: { origin: opts.origin || 'tool', island_id: isl.island_id, island_name: isl.name, direction: l.direction, sail_date: l.date, days_ahead: l.days_ahead, level: l.level, signals: l.signals, ships: link.ships.map((s) => s.ship), rules_version: RULES_VERSION } }, { env, write: true });
          if (r.ok) logged.push(r.data);
        }
      }
      const lines = legs.map((l) => l.fact || `${phrase(l.level, l.direction.replace(' 편', ''), dateKo(l.date))}${l.reasons.length ? ' (' + l.reasons.join(', ') + ')' : ''}`);
      const summary = `${isl.name}: ${lines.join('. ')}. 다시 확인: 출발 전날 오후 공단 내일의 운항예보, 당일 아침 공단 운항상태와 선사 안내.`;
      return { summary, overall, legs, advice, recheck, contacts, link_basis: link.basis, rules_version: RULES_VERSION, generated_at: isoKst(), logged_ids: logged, sources: [REG_SRC, ...sources] };
    },
  },
];

export function toolList() {
  return TOOLS.map((t) => ({ name: t.name, title: t.title, description: t.description, inputSchema: t.inputSchema, annotations: { readOnlyHint: true, openWorldHint: true } }));
}

export async function callTool(name, args, env = process.env, fetchImpl, opts) {
  const t = TOOLS.find((x) => x.name === name);
  if (!t) return null;
  return t.run(args || {}, env, fetchImpl, opts);
}
