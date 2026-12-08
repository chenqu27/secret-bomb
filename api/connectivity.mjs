import dns from 'node:dns/promises';
import https from 'node:https';
import { performance } from 'node:perf_hooks';
import { Agent } from 'undici';

const TIMEOUT_MS = 6000;
const BODY = JSON.stringify({ model: 'text-embedding-v3', input: ['connectivity check'] });
const elapsed = (started) => Math.round(performance.now() - started);

// Return diagnostic codes only: exception messages can contain configured URLs.
function safeError(error) {
  const safeCode = (value) => typeof value === 'string' && /^[A-Za-z0-9_]{1,80}$/.test(value) ? value : undefined;
  return {
    error: safeCode(error?.name) || 'Error',
    code: safeCode(error?.code),
    causeCode: safeCode(error?.cause?.code),
    rootCauseCode: safeCode(error?.cause?.cause?.code),
    message: error?.name === 'TimeoutError' ? 'Probe timed out' : 'Connection probe failed',
  };
}

async function dnsProbe(hostname) {
  const started = performance.now();
  let timer;
  try {
    const addresses = await Promise.race([
      dns.lookup(hostname, { all: true }),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(Object.assign(new Error(), { name: 'TimeoutError' })), TIMEOUT_MS);
      }),
    ]);
    return { addresses, elapsedMs: elapsed(started) };
  } catch (error) {
    return { ...safeError(error), elapsedMs: elapsed(started) };
  } finally {
    clearTimeout(timer);
  }
}

function upstreamError(payload, apiKey) {
  const code = payload?.code || payload?.error?.code;
  let message = payload?.message || payload?.error?.message;
  if (typeof message === 'string') {
    if (apiKey) message = message.split(apiKey).join('[redacted]');
    message = message.replace(/Bearer\s+\S+/gi, 'Bearer [redacted]')
      .replace(/sk-[A-Za-z0-9_-]+/g, '[redacted]')
      .replace(/https?:\/\/\S+/g, '[url]').slice(0, 240);
  }
  return {
    upstreamCode: typeof code === 'string' && code !== apiKey && !code.startsWith('sk-') && /^[A-Za-z0-9_.-]{1,100}$/.test(code) ? code : undefined,
    upstreamMessage: typeof message === 'string' ? message : undefined,
  };
}

async function fetchProbe(target, dispatcher, authenticated = false) {
  const started = performance.now();
  const apiKey = authenticated ? process.env.DASHSCOPE_API_KEY || process.env.BAILIAN_API_KEY : undefined;
  if (authenticated && !apiKey) {
    if (dispatcher) void dispatcher.destroy();
    return { error: 'MissingApiKey', elapsedMs: elapsed(started) };
  }
  try {
    const response = await fetch(target, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}) },
      body: authenticated ? JSON.stringify({ model: process.env.EMBEDDING_MODEL || 'text-embedding-v3', input: ['connectivity check'] }) : BODY,
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
      ...(dispatcher ? { dispatcher } : {}),
    });
    if (authenticated) {
      const payload = await response.json();
      const rows = payload?.data || payload?.output?.embeddings || payload?.output?.data;
      return {
        status: response.status,
        elapsedMs: elapsed(started),
        vectorCount: Array.isArray(rows) ? rows.length : 0,
        ...(!response.ok ? upstreamError(payload, apiKey) : {}),
      };
    }
    void response.body?.cancel().catch(() => {});
    return { status: response.status, elapsedMs: elapsed(started) };
  } catch (error) {
    return { ...safeError(error), elapsedMs: elapsed(started) };
  } finally {
    if (dispatcher) void dispatcher.destroy();
  }
}

async function pipelineProbe() {
  const started = performance.now();
  try {
    const { debugScore } = await import('./_lib/game.mjs');
    const result = await debugScore('测试目标', ['电话']);
    return { resultCount: result.results.length, score: result.results[0]?.score, elapsedMs: elapsed(started) };
  } catch (error) {
    return { ...safeError(error), elapsedMs: elapsed(started) };
  }
}

function httpsProbe(target) {
  const started = performance.now();
  const timings = {};
  return new Promise((resolve) => {
    let settled = false;
    let timer;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ...result, timings, elapsedMs: elapsed(started) });
    };
    const request = https.request(target, {
      method: 'POST',
      family: 4,
      agent: false,
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(BODY) },
    }, (response) => {
      finish({ status: response.statusCode });
      response.destroy();
    });
    request.on('socket', (socket) => {
      socket.once('lookup', (error, address, family) => {
        timings.dnsMs = elapsed(started);
        if (!error) { timings.address = address; timings.family = family; }
      });
      socket.once('connect', () => { timings.tcpMs = elapsed(started); });
      socket.once('secureConnect', () => { timings.tlsMs = elapsed(started); });
    });
    request.once('error', (error) => finish(safeError(error)));
    timer = setTimeout(() => {
      finish({ error: 'TimeoutError', message: 'Probe timed out' });
      request.destroy();
    }, TIMEOUT_MS);
    request.end(BODY);
  });
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ error: 'Method not allowed' });
  }
  let target;
  try {
    target = new URL(process.env.DASHSCOPE_BASE_URL || 'https://dashscope.aliyuncs.com/compatible-mode/v1');
    if (target.protocol !== 'https:') throw new Error();
    target.username = '';
    target.password = '';
    target.search = '';
    target.hash = '';
    target.pathname = `${target.pathname.replace(/\/$/, '')}/embeddings`;
  } catch {
    return res.status(500).json({ error: 'Invalid diagnostic target configuration' });
  }
  const query = new URL(req.url || '/', 'https://diagnostic.invalid').searchParams;
  const authenticated = query.get('authenticated') === '1';
  const [lookup, defaultFetch, ipv4Fetch, nodeHttps, authenticatedDefaultFetch, authenticatedIpv4Fetch, realPipeline] = await Promise.all([
    dnsProbe(target.hostname),
    fetchProbe(target),
    fetchProbe(target, new Agent({ connect: { family: 4, timeout: 5000 } })),
    httpsProbe(target),
    authenticated ? fetchProbe(target, undefined, true) : undefined,
    authenticated ? fetchProbe(target, new Agent({ connect: { family: 4, timeout: 5000 } }), true) : undefined,
    authenticated && query.get('pipeline') === '1' ? pipelineProbe() : undefined,
  ]);
  return res.status(200).json({
    hostname: target.hostname,
    region: process.env.VERCEL_REGION || 'unknown',
    lookup, defaultFetch, ipv4Fetch, nodeHttps,
    ...(authenticated ? { authenticatedDefaultFetch, authenticatedIpv4Fetch } : {}),
    ...(realPipeline ? { realPipeline } : {}),
  });
}
