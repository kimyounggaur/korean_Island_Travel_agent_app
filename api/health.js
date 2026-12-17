import { send } from '../lib/web.js';
import { hasKey } from '../lib/datago.js';
import { dbReady, canWrite } from '../lib/db.js';
import { REGISTRY_META } from '../lib/registry.js';
import { RULES_VERSION } from '../lib/rules.js';
import { isoKst } from '../lib/time.js';

// 상태만 알려 준다. 키 값은 절대 내지 않는다.
export default function handler(req, res) {
  send(res, 200, {
    ok: true, service: 'island-travel-agent', version: '0.1.0', now: isoKst(),
    data_go_kr_key: hasKey() ? '설정됨' : '없음', database: canWrite() ? '연결 설정됨' : dbReady() ? '읽기만' : '없음',
    registry: REGISTRY_META, rules_version: RULES_VERSION,
  });
}
