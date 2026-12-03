import { allowRequest, clientIdentifier, makeGuess } from '../_lib/game.mjs';
import { body, json, method, withCors } from '../_lib/http.mjs';

export default async function handler(req, res) {
  withCors(res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (!method(req, res)) return;
  if (!allowRequest(`${clientIdentifier(req)}:guess`, 60)) return json(res, 429, { message: '请求太频繁，请稍后再试' });
  const input = await body(req);
  const token = input.gameId || input.token;
  try {
    const result = await makeGuess(token, input.guess ?? input.word);
    if (result.error) return json(res, result.code || 400, { message: result.error });
    return json(res, 200, result);
  } catch (error) {
    return json(res, 502, { message: error.message || 'AI 计算失败，请重试' });
  }
}
