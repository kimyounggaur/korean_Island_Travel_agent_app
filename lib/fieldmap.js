// 응답 항목 이름 후보표.
// 공공데이터포털 안내 페이지는 항목의 영어 이름을 그림으로만 보여 줘서 확인하지 못했다 [가정].
// 후보를 여러 개 두고 처음 맞는 것을 쓴다. 자료 시험이 실제 이름(keys)을 기록하므로 그것을 보고 고친다.
export const FIELDS = {
  ship: ['psnshpNm', 'shipNm', 'vslNm', 'ygnm', 'psnshp_nm', 'shipName', '여객선명', 'psnshpNmKor'],
  ship_code: ['psnshpCd', 'shipCd', 'vslCd', 'psnshp_cd', '여객선코드'],
  date: ['rlvtYmd', 'ilja', 'oprtYmd', 'sailYmd', 'dptreYmd', 'ymd', 'baseDate', '일자', '출항일자'],
  time: ['sailTm', 'dptreTm', 'oprtTm', 'dptTm', 'lvTm', 'sailTime', 'dptreHm', '출발시각', '출항시각'],
  depart_port: ['dptrePortNm', 'dptreNm', 'dptPortNm', 'startPortNm', 'dprtPortNm', 'gicdName', '출항지명', '출발지'],
  arrive_port: ['arvlPortNm', 'arvPortNm', 'endPortNm', '도착지명', '도착지'],
  license_route: ['lcnsRtNm', 'lcnsRouteNm', 'lcnsRtNmKor', '면허항로명'],
  license_route_code: ['lcnsRtCd', 'lcnsRouteCd', '면허항로코드'],
  oper_route: ['oprtRtNm', 'oprtRouteNm', 'rtNm', 'routeNm', '운항항로명'],
  oper_route_code: ['oprtRtCd', 'oprtRouteCd', 'rtCd', 'routeCd', '운항항로코드'],
  status: ['oprtStts', 'oprtSttsNm', 'sailStts', 'status', 'oprtSttus', 'oprtStatus', '운항상태'],
  control_reason: ['ctrlRsn', 'cntrlRsn', 'controlRsn', 'ctrlResn', 'rsn', '통제사유'],
  capacity: ['psgrCpcty', 'psgrCapa', 'pscp', 'psngrNmpr', 'cpcty', '여객정원수', '정원'],
  branch: ['brnchNm', 'branchNm', 'jisaNm', 'brchNm', '지사명', '지사'],
  forecast: ['oprtYn', 'fcstNm', 'oprtFcst', 'forecast', 'oprtSttsNm', '운항여부', '운항예보'],
  weather_note: ['wthrSpcmt', 'wthrNote', 'weatherRmk', 'rmk', '기상특이사항'],
  port_code: ['portCd', 'gicd', 'prtCd', 'callPortCd', 'portCode', '기항지코드'],
  port_name: ['portNm', 'gicdName', 'prtNm', 'callPortNm', 'portName', '기항지명'],
  seq: ['sn', 'seq', 'ordr', 'portSn', 'callSn', 'odr', '순번'],
  operator: ['cmpnyNm', 'shpcmpNm', 'corpNm', 'operatorNm', 'bsnmNm', '선사명'],
  tonnage: ['grtg', 'grsTnng', 'totTon', 'grossTon', '총톤수'],
};

export function pick(item, field) {
  if (!item) return null;
  for (const k of FIELDS[field] || []) {
    if (item[k] !== undefined && item[k] !== null && String(item[k]).trim() !== '') return String(item[k]).trim();
  }
  return null;
}

/** 실제 응답에서 어느 후보가 맞았는지 알려 준다(자료 시험용). */
export function resolvedKeys(item) {
  const out = {};
  for (const f of Object.keys(FIELDS)) {
    const k = FIELDS[f].find((c) => item && item[c] !== undefined);
    out[f] = k || null;
  }
  return out;
}

/** 운항 상태 글을 세 갈래로 나눈다 [가정]. 원래 값은 따로 둔다. */
export function classifyStatus(raw, reason) {
  const s = `${raw || ''}`;
  if (/통제|결항|취소|중지|불가/.test(s)) return 'controlled';
  if (/운항|정상|출항|도착|완료|예정/.test(s)) return 'ran';
  if (!s && reason && reason.trim()) return 'controlled';
  return 'unknown';
}

export function statusKo(cls) {
  return { controlled: '통제', ran: '운항', unknown: '알 수 없음' }[cls] || '알 수 없음';
}
