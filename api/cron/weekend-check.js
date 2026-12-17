// 매주 금요일 오후(15:00 KST): 인천 항로 몇 곳의 토·일 배를 자동 판단해 기록(설계 12장).
import { authorized, send } from '../../lib/web.js';
import { runWeekendCheck } from '../../lib/jobs.js';

export default async function handler(req, res) {
  if (!authorized(req)) return send(res, 401, { error: 'unauthorized' });
  return send(res, 200, await runWeekendCheck());
}
