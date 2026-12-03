export function json(res, status, payload) {
  res.status(status).setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(payload));
}

export async function body(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  let text = '';
  for await (const chunk of req) text += chunk;
  try { return text ? JSON.parse(text) : {}; } catch { return {}; }
}

export function method(req, res, allowed = 'POST') {
  if (req.method === allowed) return true;
  res.setHeader('Allow', allowed);
  json(res, 405, { message: '请求方法不支持' });
  return false;
}

export function withCors(res) {
  res.setHeader('Access-Control-Allow-Origin', process.env.ALLOWED_ORIGIN || '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
}
