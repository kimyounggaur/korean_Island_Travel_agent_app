// MCP(원격, Streamable HTTP) 처리. 상태를 두지 않는 JSON 응답 방식.
import { createHash } from 'node:crypto';
import { toolList, callTool } from './tools/index.js';
import { rpc, canWrite } from './db.js';

export const SERVER_INFO = { name: 'island-travel-agent', title: '한국 섬 여행 에이전트', version: '0.1.0' };
const PROTOCOLS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
export const INSTRUCTIONS = '한국 섬 여행의 출발 판단을 돕는 도구입니다. 먼저 find_island로 섬을 찾고 island_id를 쓰세요. '
  + '판단은 "가능성 높음/불확실/가능성 낮음/판단 불가"로만 말하고, 당일 공단 운항상태의 통제 사실이 아니면 "배가 뜹니다"나 "결항이에요"처럼 단정하지 마세요. '
  + '답마다 근거 값, 기준 시각, 다시 확인할 때와 곳(전날 오후 공단 내일의 운항예보, 당일 아침 공단 운항상태와 선사 안내)을 함께 전하세요. '
  + 'v1의 섬 대장은 인천 197곳이고, 예약은 하지 않습니다.';

const RATE = { windowS: 60, limit: 30 };
const memRate = new Map();

export function ipBucket(ip, salt = '') {
  return createHash('sha256').update(`${salt}:${ip || 'unknown'}`).digest('hex').slice(0, 16);
}

async function allowRate(bucket, env) {
  if (canWrite(env)) {
    const r = await rpc('ia_rate_hit', { p_bucket: bucket, p_window_s: RATE.windowS, p_limit: RATE.limit }, { env, write: true });
    if (r.ok && typeof r.data === 'boolean') return r.data;
  }
  const w = Math.floor(Date.now() / (RATE.windowS * 1000));
  const k = `${bucket}:${w}`;
  const n = (memRate.get(k) || 0) + 1;
  memRate.set(k, n);
  if (memRate.size > 5000) memRate.clear();
  return n <= RATE.limit;
}

function ok(id, result) { return { jsonrpc: '2.0', id, result }; }
function fail(id, code, message) { return { jsonrpc: '2.0', id: id ?? null, error: { code, message } }; }

export async function handleRpc(msg, { env = process.env, ip, fetchImpl } = {}) {
  if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return fail(msg?.id, -32600, 'Invalid Request');
  const isNotification = msg.id === undefined || msg.id === null;
  const p = msg.params || {};
  switch (msg.method) {
    case 'initialize': {
      const v = PROTOCOLS.includes(p.protocolVersion) ? p.protocolVersion : PROTOCOLS[0];
      return ok(msg.id, { protocolVersion: v, capabilities: { tools: { listChanged: false } }, serverInfo: SERVER_INFO, instructions: INSTRUCTIONS });
    }
    case 'ping': return ok(msg.id, {});
    case 'tools/list': return ok(msg.id, { tools: toolList() });
    case 'tools/call': {
      const bucket = ipBucket(ip, env.IA_WRITE_SECRET || '');
      if (!(await allowRate(bucket, env))) return ok(msg.id, { isError: true, content: [{ type: 'text', text: '잠시 뒤에 다시 물어봐 주세요. 1분에 30번까지 받아요.' }] });
      try {
        const out = await callTool(p.name, p.arguments, env, fetchImpl);
        if (!out) return fail(msg.id, -32602, `Unknown tool: ${p.name}`);
        const text = out.summary || out.error?.message || '결과가 있어요';
        return ok(msg.id, { content: [{ type: 'text', text: `${text}\n\n${JSON.stringify(out)}` }], structuredContent: out, isError: Boolean(out.error && !out.summary) });
      } catch (e) {
        return ok(msg.id, { isError: true, content: [{ type: 'text', text: `도구 실행 중 오류가 났어요: ${String(e.message || e).slice(0, 200)}` }] });
      }
    }
    case 'resources/list': return ok(msg.id, { resources: [] });
    case 'prompts/list': return ok(msg.id, { prompts: [] });
    default:
      if (isNotification || msg.method.startsWith('notifications/')) return null;
      return fail(msg.id, -32601, `Method not found: ${msg.method}`);
  }
}
