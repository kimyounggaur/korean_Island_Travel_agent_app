// 섬 대장 찾기(인천 197곳, 인천시 섬포털 목록 기준).
import { ISLANDS, REGISTRY_META } from './data/islands.js';

export { REGISTRY_META };
const byId = new Map(ISLANDS.map((i) => [i.island_id, i]));

export function getById(id) {
  return byId.get(String(id || '').trim()) || null;
}

function norm(s) {
  return String(s || '').replace(/\s+/g, '').replace(/[()（）]/g, '');
}
function stem(s) {
  const n = norm(s);
  return n.length > 1 && n.endsWith('도') ? n.slice(0, -1) : n;
}
function lev(a, b) {
  const m = a.length, n = b.length;
  const d = Array.from({ length: m + 1 }, (_, i) => [i, ...Array(n).fill(0)]);
  for (let j = 1; j <= n; j++) d[0][j] = j;
  for (let i = 1; i <= m; i++) for (let j = 1; j <= n; j++)
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[m][n];
}

/** 정확히 같음 → 앞부분 같음 → 비슷함 순(설계 7.2 ①). 같은 이름은 모두 낸다. */
export function search(query, { sido, limit = 5 } = {}) {
  const q = norm(query);
  if (!q) return [];
  const qs = stem(q);
  const scored = [];
  for (const isl of ISLANDS) {
    if (sido && !String(isl.sido).startsWith(String(sido).replace(/광역시|특별시|도$/, ''))) continue;
    const names = [isl.name, ...(isl.aliases || [])].map(norm);
    let match = null, score = 99;
    for (const n of names) {
      if (n === q || stem(n) === qs) { match = 'exact'; score = 0; break; }
      if (n.startsWith(q) || n.startsWith(qs)) { if (score > 1) { match = 'prefix'; score = 1; } continue; }
      if (n.includes(qs) && qs.length >= 2) { if (score > 2) { match = 'contains'; score = 2; } continue; }
      const dist = lev(stem(n), qs);
      if (qs.length >= 2 && dist <= 1 && score > 3) { match = 'similar'; score = 3; }
    }
    if (match) scored.push({ isl, match, score });
  }
  scored.sort((a, b) => a.score - b.score || (b.isl.inhabited - a.isl.inhabited) || a.isl.name.localeCompare(b.isl.name, 'ko'));
  const exact = scored.filter((s) => s.score === 0);
  const rest = scored.filter((s) => s.score > 0).slice(0, Math.max(0, limit - exact.length));
  return [...exact, ...rest];
}
