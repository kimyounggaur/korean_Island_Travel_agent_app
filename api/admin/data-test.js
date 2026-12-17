// 자료 시험을 바로 돌리는 주소(관리용). CRON_SECRET 이 있어야 한다.
import { authorized, send } from '../../lib/web.js';
import { runDataTest } from '../../lib/datatest.js';

export default async function handler(req, res) {
  if (!authorized(req)) return send(res, 401, { error: 'unauthorized' });
  return send(res, 200, await runDataTest({ trigger: 'manual' }));
}
