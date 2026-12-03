import { allowRequest, clientIdentifier, debugScore } from '../_lib/game.mjs';
import { body, json, method, withCors } from '../_lib/http.mjs';

export default async function handler(req, res) {
  withCors(res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (!method(req, res)) return;
  if (process.env.DEBUG_SCORE_ENABLED !== 'true') return json(res, 404, { message: '调试评分工具未启用' });
  const configuredSecret = process.env.DEBUG_SCORE_SECRET;
  if (configuredSecret && req.headers.authorization !== `Bearer ${configuredSecret}`) return json(res, 401, { message: '未授权' });
  if (!allowRequest(`${clientIdentifier(req)}:debug`, 10)) return json(res, 429, { message: '调试接口请求太频繁' });
  try {
    const input = await body(req);
    const result = await debugScore(input.target, input.words, { minCosine: input.minCosine, maxCosine: input.maxCosine, exponent: input.exponent });
    return json(res, 200, result);
  } catch (error) { return json(res, 502, { message: error.message || '评分失败' }); }
}
