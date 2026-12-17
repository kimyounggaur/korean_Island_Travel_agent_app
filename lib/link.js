// 섬 → 여객선 잇기(설계 6장). 데이터베이스의 연결표를 먼저 보고, 비어 있으면 그날 운항상태에서 찾는다.
import { rpc, dbReady } from './db.js';
import { statusByDate } from './sources/komsa.js';
import { addDays, todayKst } from './time.js';

export function hintsFor(island) {
  return island?.port_hints?.length ? island.port_hints : (island ? [island.name.replace(/도$/, ''), island.name] : []);
}

export function rowMatches(row, hints) {
  const hay = [row.route, row.license_route, row.departs_from, row.port].filter(Boolean).join(' ');
  return hints.some((h) => hay.includes(h));
}

/** 그 섬에 최근 다닌 여객선 목록. { ships: [{ship, route, tonnage}], basis, fetched_at } */
export async function shipsForIsland(island, { env = process.env, fetchImpl } = {}) {
  const hints = hintsFor(island);
  if (!hints.length) return { ships: [], basis: 'no_hints' };
  if (dbReady(env)) {
    const r = await rpc('ia_ships_for_hints', { p_hints: hints, p_since: addDays(todayKst(), -30) }, { env });
    if (r.ok && Array.isArray(r.data) && r.data.length) {
      const seen = new Map();
      for (const x of r.data) if (!seen.has(x.ship)) seen.set(x.ship, x);
      return { ships: [...seen.values()], basis: 'link_table' };
    }
  }
  // 연결표가 비어 있으면 오늘 운항상태(전국)에서 섬 이름 조각이 든 항로의 배를 고른다 [가정].
  const today = todayKst();
  const st = await statusByDate(today, { env, fetchImpl });
  const seen = new Map();
  for (const row of st.rows || []) {
    if (row.ship && rowMatches(row, hints) && !seen.has(row.ship)) seen.set(row.ship, { ship: row.ship, route: row.route, license_route: row.license_route });
  }
  return { ships: [...seen.values()], basis: 'today_status', fetched_at: st.fetched_at, error: st.ok ? null : st.error, stale: st.stale };
}
