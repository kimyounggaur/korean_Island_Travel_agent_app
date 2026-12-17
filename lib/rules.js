// 출발 판단 규칙(설계 8장). 기준값은 모두 [가정]이고 기록을 보고 고친다.
export const RULES_VERSION = '2026-12-v1';

export const LEVEL = { HIGH: '가능성 높음', UNSURE: '불확실', LOW: '가능성 낮음', NA: '판단 불가' };
const RANK = { [LEVEL.HIGH]: 0, [LEVEL.UNSURE]: 1, [LEVEL.NA]: 2, [LEVEL.LOW]: 3 };

export const THRESHOLDS = { wave_low_m: 3.0, wave_unsure_m: 2.0, big_ship_gt: 1000 };

export function worse(a, b) {
  if (!a) return b;
  if (!b) return a;
  return RANK[a] >= RANK[b] ? a : b;
}

export function capAt(level, cap) {
  return RANK[level] < RANK[cap] && level === LEVEL.HIGH ? cap : level;
}

export function waveLevel(m) {
  if (m == null || !Number.isFinite(m)) return null;
  if (m >= THRESHOLDS.wave_low_m) return LEVEL.LOW;
  if (m >= THRESHOLDS.wave_unsure_m) return LEVEL.UNSURE;
  return LEVEL.HIGH;
}

/** 특보로 정한 단계. 주의보는 배 크기에 따라(모르면 작은 배로 본다). */
export function warningLevel(w, tonnage) {
  if (!w) return null;
  if (w.warning) return { level: LEVEL.LOW, why: '해당 해역 풍랑경보' };
  if (w.advisory) {
    const big = Number(tonnage) >= THRESHOLDS.big_ship_gt;
    return big
      ? { level: LEVEL.UNSURE, why: '해당 해역 풍랑주의보 (큰 배)' }
      : { level: LEVEL.LOW, why: tonnage ? '해당 해역 풍랑주의보 (작은 배)' : '해당 해역 풍랑주의보 (배 크기를 몰라 작은 배로 봄)' };
  }
  if (w.preliminary) return { level: LEVEL.UNSURE, why: '풍랑 예비특보' };
  return null;
}

/** 내일의 운항예보 글 분류 [가정] */
export function classifyForecast(raw) {
  const s = String(raw || '').trim();
  if (/통제|결항|불가|미운항|중지/.test(s) || s === 'N') return 'controlled';
  if (/운항|정상/.test(s) || s === 'Y') return 'ran';
  return 'unknown';
}

/** 단계별 말투(설계 8.6). 당일 통제 사실이 아니면 "결항"이라 말하지 않는다. */
export function phrase(level, directionKo, dateKo) {
  switch (level) {
    case LEVEL.HIGH: return `${dateKo} ${directionKo} 배는 뜰 가능성이 높아요`;
    case LEVEL.UNSURE: return `${dateKo} ${directionKo} 배는 통제될 수 있어요`;
    case LEVEL.LOW: return `${dateKo} ${directionKo} 배는 뜰 가능성이 낮아요`;
    default: return `${dateKo} ${directionKo} 배는 아직 판단할 수 없어요`;
  }
}
