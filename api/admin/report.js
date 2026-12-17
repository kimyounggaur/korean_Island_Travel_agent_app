// 자료 시험 기록과 검증 기록 보기(관리용).
import { authorized, send } from '../../lib/web.js';
import { rpc, canWrite } from '../../lib/db.js';

export default async function handler(req, res) {
  if (!authorized(req)) return send(res, 401, { error: 'unauthorized' });
  if (!canWrite()) return send(res, 200, { error: '데이터베이스 설정이 없어요' });
  const r = await rpc('ia_report', { p_limit: 60 }, { write: true, timeoutMs: 15000 });
  return send(res, 200, r.ok ? r.data : { error: r.error });
}
