// 하루 한 번(23:00 KST). 놓치거나 두 번 돌아도 괜찮게 "아직 안 채운 것만" 채운다(설계 10.1).
import { authorized, send } from '../../lib/web.js';
import { runDaily } from '../../lib/jobs.js';

export default async function handler(req, res) {
  if (!authorized(req)) return send(res, 401, { error: 'unauthorized' });
  const out = await runDaily({ trigger: 'cron' });
  return send(res, 200, out);
}
