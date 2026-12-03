import { allowRequest, clientIdentifier, startGame } from '../_lib/game.mjs';
import { json, method, withCors } from '../_lib/http.mjs';

export default async function handler(req, res) {
  withCors(res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (!method(req, res)) return;
  if (!allowRequest(`${clientIdentifier(req)}:new`, 20)) return json(res, 429, { message: '请求太频繁，请稍后再试' });
  try { return json(res, 200, await startGame()); } catch (error) { return json(res, 500, { message: error.message || '无法开始游戏' }); }
}
