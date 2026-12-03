import { json, withCors } from './_lib/http.mjs';

export default function handler(req, res) {
  withCors(res);
  return json(res, 200, { ok: true, service: 'secret-bomb', model: process.env.EMBEDDING_MODEL || 'text-embedding-v3', configured: Boolean(process.env.DASHSCOPE_API_KEY || process.env.BAILIAN_API_KEY) });
}
