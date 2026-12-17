import { handleRpc } from '../lib/mcp.js';
import { clientIp, readJson, send } from '../lib/web.js';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, GET, OPTIONS, DELETE',
  'Access-Control-Allow-Headers': 'Content-Type, Accept, Authorization, Mcp-Session-Id, Mcp-Protocol-Version, Last-Event-ID',
  'Access-Control-Expose-Headers': 'Mcp-Session-Id',
};

export default async function handler(req, res) {
  for (const [k, v] of Object.entries(CORS)) res.setHeader(k, v);
  if (req.method === 'OPTIONS') { res.statusCode = 204; return res.end(); }
  if (req.method === 'GET' || req.method === 'DELETE') { res.statusCode = 405; res.setHeader('Allow', 'POST'); return res.end(); }
  if (req.method !== 'POST') return send(res, 405, { error: 'POST only' });
  let body;
  try { body = await readJson(req); } catch { return send(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); }
  const ip = clientIp(req);
  if (Array.isArray(body)) {
    const out = (await Promise.all(body.map((m) => handleRpc(m, { ip })))).filter(Boolean);
    if (!out.length) { res.statusCode = 202; return res.end(); }
    return send(res, 200, out);
  }
  const out = await handleRpc(body, { ip });
  if (!out) { res.statusCode = 202; return res.end(); }
  return send(res, 200, out);
}
