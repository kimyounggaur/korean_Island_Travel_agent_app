import test from 'node:test';
import assert from 'node:assert/strict';
import { parseXmlItems, findJsonItems, detectError, encodeKey, redact, buildUrl } from '../lib/datago.js';
import { pick, classifyStatus } from '../lib/fieldmap.js';
import { waveLevel, worse, warningLevel, LEVEL, classifyForecast } from '../lib/rules.js';
import { toGrid } from '../lib/kmagrid.js';
import { parseMidSea, zonesFor, waveWarningFor, shortBase } from '../lib/sources/kma.js';
import { search, getById, REGISTRY_META } from '../lib/registry.js';
import { normTime, addDays, todayKst, compact } from '../lib/time.js';
import { clearMemCache } from '../lib/cache.js';
import { callTool } from '../lib/tools/index.js';
import { handleRpc } from '../lib/mcp.js';

test('섬 대장 등급 수가 설계 5.3과 같다', () => {
  assert.equal(REGISTRY_META.count, 197);
  assert.deepEqual(REGISTRY_META.grade_counts, { 1: 11, 2: 27, 3: 1, 4: 150, 5: 8 });
  assert.equal(getById('287201017').access_grade, 3); // 측도 노두길
  assert.equal(getById('287201001').access_methods[0].via, '신도'); // 시도
});

test('섬 찾기: 정확, 줄임, 별칭, 같은 이름 모두', () => {
  assert.equal(search('덕적')[0].isl.name, '덕적도');
  assert.equal(search('영종도')[0].isl.name, '영종용유도');
  const sin = search('신도', { limit: 10 }).filter((x) => x.match === 'exact');
  assert.ok(sin.length >= 1);
});

test('키는 인코딩과 디코딩 둘 다 받고, 주소에서 가려진다', () => {
  assert.equal(encodeKey('a%2Bb'), 'a%2Bb');
  assert.equal(encodeKey('a+b/c='), 'a%2Bb%2Fc%3D');
  const u = buildUrl('X/y', { a: 1 }, { DATA_GO_KR_KEY: 'secret' });
  assert.ok(!redact(u).includes('secret'));
});

test('XML과 JSON 응답 모두 item을 꺼낸다', () => {
  const xml = '<response><header><resultCode>00</resultCode></header><body><items><item><psnshpNm>코리아프린세스</psnshpNm><oprtStts>운항</oprtStts></item><item><psnshpNm>대부고속훼리</psnshpNm></item></items><totalCount>2</totalCount></body></response>';
  assert.equal(parseXmlItems(xml).length, 2);
  const j = { response: { header: { resultCode: '00' }, body: { items: { item: { shipNm: 'A' } }, totalCount: 1 } } };
  assert.equal(findJsonItems(j).items[0].shipNm, 'A');
  assert.equal(findJsonItems({ data: [{ a: 1 }], totalCount: 1 }).items.length, 1);
});

test('포털 오류 구별', () => {
  const key = { ok: true, status: 200, text: '<OpenAPI_ServiceResponse><cmmMsgHeader><returnAuthMsg>SERVICE_KEY_IS_NOT_REGISTERED_ERROR</returnAuthMsg><returnReasonCode>30</returnReasonCode></cmmMsgHeader></OpenAPI_ServiceResponse>' };
  assert.equal(detectError(key).code, 'key_error');
  const q = { ok: true, status: 200, text: '<returnAuthMsg>LIMITED_NUMBER_OF_SERVICE_REQUESTS_EXCEEDS_ERROR</returnAuthMsg><returnReasonCode>22</returnReasonCode>' };
  assert.equal(detectError(q).code, 'quota');
  assert.equal(detectError({ ok: false, status: 0, error: 'timeout' }).code, 'upstream_error');
});

test('항목 후보와 상태 분류', () => {
  assert.equal(pick({ vslNm: 'X' }, 'ship'), 'X');
  assert.equal(classifyStatus('통제'), 'controlled');
  assert.equal(classifyStatus('정상운항'), 'ran');
  assert.equal(classifyForecast('통제예정'), 'controlled');
  assert.equal(classifyForecast('운항'), 'ran');
  assert.equal(normTime('0830'), '08:30');
  assert.equal(normTime('20261217143000'), '14:30');
});

test('판단 기준값 [가정]', () => {
  assert.equal(waveLevel(3.0), LEVEL.LOW);
  assert.equal(waveLevel(2.5), LEVEL.UNSURE);
  assert.equal(waveLevel(1.0), LEVEL.HIGH);
  assert.equal(worse(LEVEL.HIGH, LEVEL.UNSURE), LEVEL.UNSURE);
  assert.equal(worse(LEVEL.NA, LEVEL.LOW), LEVEL.LOW);
  assert.equal(warningLevel({ warning: true }).level, LEVEL.LOW);
  assert.equal(warningLevel({ advisory: true }, 2000).level, LEVEL.UNSURE);
  assert.equal(warningLevel({ advisory: true }).level, LEVEL.LOW);
});

test('격자 변환(서울 60,127)', () => {
  assert.deepEqual(toGrid(37.5665, 126.978), { nx: 60, ny: 127 });
});

test('중기해상 항목 풀기와 특보 글 풀기', () => {
  const d = parseMidSea({ regId: '12A20000', wh4AAm: '1', wh4BAm: '2', wh4APm: '1.5', wh4BPm: '3', wh8A: '1', wh8B: '2' }, '202612171800');
  assert.equal(d['2026-12-21'].pm.max, 3);
  assert.equal(d['2026-12-25'].all.max, 2);
  const t = 'o 풍랑주의보 : 서해중부앞바다, 서해남부앞바다\no 강풍주의보 : 울릉도';
  assert.deepEqual(zonesFor(t, '풍랑주의보'), ['서해중부앞바다', '서해남부앞바다']);
  assert.equal(waveWarningFor(['인천·경기남부앞바다', '서해중부앞바다'], t, '').advisory, true);
  assert.match(shortBase(new Date('2026-12-17T07:40:00Z')).base_time, /^1[47]00$/);
});

test('키가 없으면 지어내지 않고 이유를 낸다', async () => {
  const r = await callTool('get_sailing_status', { island_id: '287201008' }, {});
  assert.ok(r.error || /서비스키/.test(r.summary));
  const a = await callTool('assess_departure', { island_id: '287201008', go_date: addDays(todayKst(), 4) }, {});
  assert.equal(a.overall, LEVEL.NA);
  const b = await callTool('assess_departure', { island_id: '287101001', go_date: todayKst() }, {});
  assert.match(b.summary, /다리/);
});

test('가짜 응답으로 운항 전망과 출발 판단', async () => {
  clearMemCache();
  const today = todayKst();
  const d4 = addDays(today, 4), d5 = addDays(today, 5);
  const fetchImpl = async (url) => {
    const u = new URL(url);
    if (u.pathname.includes('getMidSeaFcst')) {
      const tmFc = u.searchParams.get('tmFc');
      const base = `${tmFc.slice(0, 4)}-${tmFc.slice(4, 6)}-${tmFc.slice(6, 8)}`;
      const item = { regId: '12A20000' };
      for (let n = 3; n <= 7; n++) {
        const date = addDays(base, n);
        const v = date === d5 ? 3.5 : date === d4 ? 1.0 : 2.5;
        item[`wh${n}AAm`] = 0.5; item[`wh${n}BAm`] = v; item[`wh${n}APm`] = 0.5; item[`wh${n}BPm`] = v;
      }
      return { ok: true, status: 200, json: { response: { header: { resultCode: '00' }, body: { items: { item: [item] }, totalCount: 1 } } }, text: '{}', ms: 5 };
    }
    if (u.pathname.includes('ferry-route-info')) {
      return { ok: true, status: 200, json: { response: { header: { resultCode: '00' }, body: { items: { item: [{ psnshpNm: '코리아익스프레스', oprtRtNm: '인천-덕적', dptrePortNm: '인천', sailTm: '0830', oprtStts: '운항' }] }, totalCount: 1 } } }, text: '{}', ms: 5 };
    }
    return { ok: true, status: 200, json: { response: { header: { resultCode: '03', resultMsg: 'NODATA_ERROR' } } }, text: '{}', ms: 5 };
  };
  const env = { DATA_GO_KR_KEY: 'test' };
  const o = await callTool('get_sailing_outlook', { island_id: '287201008', from_date: d4, to_date: d5 }, env, fetchImpl);
  assert.equal(o.days[0].level, LEVEL.HIGH);
  assert.equal(o.days[1].level, LEVEL.LOW);
  const a = await callTool('assess_departure', { island_id: '287201008', go_date: d4, return_date: d5 }, env, fetchImpl);
  assert.equal(a.overall, LEVEL.LOW);
  assert.ok(a.advice.length >= 3);
  assert.doesNotMatch(a.summary, /결항이에요|뜹니다/);
  const s = await callTool('get_sailing_status', { island_id: '287201008' }, env, fetchImpl);
  assert.equal(s.sailings[0].status, '운항');
});

test('MCP 초기화, 목록, 알림', async () => {
  const i = await handleRpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } }, { env: {} });
  assert.equal(i.result.protocolVersion, '2025-06-18');
  const l = await handleRpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, { env: {} });
  assert.equal(l.result.tools.length, 6);
  assert.equal(await handleRpc({ jsonrpc: '2.0', method: 'notifications/initialized' }, { env: {} }), null);
});
