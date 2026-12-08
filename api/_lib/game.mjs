import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Agent } from 'undici';

const MAX_GUESSES = 6;
const HINT_LEVELS = [10, 10, 25, 40, 55, 70, 85];
const DEFAULT_SCORE_RULE = {
  version: 'cosine-map-v1',
  minCosine: 0.15,
  maxCosine: 0.86,
  exponent: 0.72,
};
const embeddingCache = new Map();
const embeddingDispatcher = new Agent({ connect: { family: 4, timeout: 5000 } });
const rateBuckets = new Map();
const sessions = new Map();
let localDailyEmbeddings = { day: new Date().toISOString().slice(0, 10), count: 0 };

function scoreRule(overrides = {}) {
  return {
    version: process.env.SCORING_RULE_VERSION || DEFAULT_SCORE_RULE.version,
    minCosine: Number(process.env.SCORE_MIN_COSINE ?? DEFAULT_SCORE_RULE.minCosine),
    maxCosine: Number(process.env.SCORE_MAX_COSINE ?? DEFAULT_SCORE_RULE.maxCosine),
    exponent: Number(process.env.SCORE_EXPONENT ?? DEFAULT_SCORE_RULE.exponent),
    ...Object.fromEntries(Object.entries(overrides).filter(([, value]) => Number.isFinite(value))),
  };
}

function redisConfig() {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  return url && token ? { url: url.replace(/\/$/, ''), token } : null;
}

async function upstreamJson(service, url, options, { timeoutMs, retry = false }) {
  const attempts = retry ? 2 : 1;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      const response = await fetch(url, { ...options, signal: AbortSignal.timeout(timeoutMs) });
      const payload = await response.json();
      if (attempt + 1 < attempts && (response.status === 429 || response.status >= 500)) continue;
      return { response, payload };
    } catch (error) {
      if (attempt + 1 < attempts) continue;
      const causeCode = error?.name === 'TimeoutError' || error?.name === 'AbortError'
        ? 'TIMEOUT'
        : String(error?.cause?.code || error?.code || 'NETWORK_ERROR');
      const causeCodes = (error?.cause?.errors || []).map((cause) => cause?.code).filter((code) => typeof code === 'string');
      const causeMessage = error?.cause?.message;
      console.error({ service, causeCode, ...(causeCodes.length ? { causeCodes } : {}), ...(causeMessage ? { causeMessage: String(causeMessage).slice(0, 500) } : {}) });
      const label = service === 'redis' ? '游戏状态存储' : 'AI 语义评分服务';
      throw new Error(`${label}暂时连接失败，请重试`, { cause: error });
    }
  }
}

async function redisCommand(command) {
  const config = redisConfig();
  if (!config) return null;
  const { response, payload } = await upstreamJson('redis', config.url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${config.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(command),
  }, { timeoutMs: 3000, retry: command[0] === 'GET' });
  if (!response.ok) throw new Error(`Redis 状态存储请求失败（${response.status}）`);
  if (payload.error) throw new Error('游戏状态存储执行失败，请重试');
  return payload.result;
}

async function saveSession(state) {
  const value = JSON.stringify(state);
  sessions.set(state.id, value);
  if (redisConfig()) await redisCommand(['SET', `secret-bomb:session:${state.id}`, value, 'EX', 21600]);
}

async function loadSession(id) {
  if (redisConfig()) {
    const value = await redisCommand(['GET', `secret-bomb:session:${id}`]);
    if (value) return JSON.parse(value);
    return null;
  }
  const value = sessions.get(id);
  return value ? JSON.parse(value) : null;
}

function loadQuestions() {
  const candidates = [
    path.join(process.cwd(), 'data', 'questions.json'),
    path.join(process.cwd(), '..', 'data', 'questions.json'),
  ];
  const file = candidates.find((candidate) => fs.existsSync(candidate));
  if (!file) throw new Error('题库文件不存在');
  const questions = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!Array.isArray(questions) || questions.length < 1) throw new Error('题库为空');
  return questions;
}

const questions = loadQuestions();

function secretKey() {
  const configured = process.env.GAME_STATE_SECRET || process.env.SESSION_SECRET;
  if (configured && configured.length >= 16) return crypto.createHash('sha256').update(configured).digest();
  if (process.env.VERCEL) throw new Error('生产环境必须配置至少 16 位的 GAME_STATE_SECRET');
  // A per-process key means a locally running process remains safe while making an
  // accidental production deployment fail closed when tokens are rotated.
  if (!globalThis.__secretBombRuntimeKey) globalThis.__secretBombRuntimeKey = crypto.randomBytes(32);
  return globalThis.__secretBombRuntimeKey;
}

function seal(value) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', secretKey(), iv);
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [iv, tag, encrypted].map((part) => part.toString('base64url')).join('.');
}

function unseal(token) {
  try {
    const [ivText, tagText, encryptedText] = String(token || '').split('.');
    if (!ivText || !tagText || !encryptedText) return null;
    const decipher = crypto.createDecipheriv('aes-256-gcm', secretKey(), Buffer.from(ivText, 'base64url'));
    decipher.setAuthTag(Buffer.from(tagText, 'base64url'));
    const plain = Buffer.concat([decipher.update(Buffer.from(encryptedText, 'base64url')), decipher.final()]);
    return JSON.parse(plain.toString('utf8'));
  } catch { return null; }
}

function clamp(value, low, high) { return Math.min(high, Math.max(low, value)); }

/** Convert cosine similarity to the game's rounded 0..99 score. */
export function mapCosineToScore(cosine, rule = scoreRule()) {
  if (!(rule.maxCosine > rule.minCosine) || !(rule.exponent > 0)) throw new Error('评分映射参数无效');
  const normalized = clamp((Number(cosine) - rule.minCosine) / (rule.maxCosine - rule.minCosine), 0, 1);
  const shaped = Math.pow(normalized, rule.exponent);
  return Math.min(99, Math.max(0, Math.round(shaped * 99)));
}

export function cosineSimilarity(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length || a.length === 0) {
    throw new Error('Embedding 向量无效');
  }
  let dot = 0; let left = 0; let right = 0;
  for (let i = 0; i < a.length; i += 1) {
    const x = Number(a[i]); const y = Number(b[i]);
    dot += x * y; left += x * x; right += y * y;
  }
  if (!left || !right) return 0;
  return dot / (Math.sqrt(left) * Math.sqrt(right));
}

async function embeddings(inputs) {
  const apiKey = process.env.DASHSCOPE_API_KEY || process.env.BAILIAN_API_KEY;
  if (!apiKey) throw new Error('未配置 DASHSCOPE_API_KEY，请在环境变量中配置阿里云百炼 API Key');
  const base = (process.env.DASHSCOPE_BASE_URL || 'https://dashscope.aliyuncs.com/compatible-mode/v1').replace(/\/$/, '');
  const model = process.env.EMBEDDING_MODEL || 'text-embedding-v3';
  const { response, payload } = await upstreamJson('embedding', `${base}/embeddings`, {
    method: 'POST',
    dispatcher: embeddingDispatcher,
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, input: inputs }),
  }, { timeoutMs: 6000, retry: true });
  if (!response.ok) {
    const message = payload?.message || payload?.error?.message || `Embedding 请求失败（${response.status}）`;
    throw new Error(message);
  }
  const rows = payload?.data || payload?.output?.embeddings || payload?.output?.data;
  if (!Array.isArray(rows)) throw new Error('Embedding 响应格式异常');
  const sorted = [...rows].sort((a, b) => Number(a.index || 0) - Number(b.index || 0));
  const vectors = sorted.map((row) => row.embedding || row.embeddings);
  if (vectors.length !== inputs.length || vectors.some((vector) => !Array.isArray(vector))) throw new Error('Embedding 向量缺失');
  return vectors;
}

async function getEmbedding(text) {
  const model = process.env.EMBEDDING_MODEL || 'text-embedding-v3';
  const key = `${model}:${text}`;
  if (!embeddingCache.has(key)) {
    const pending = (async () => {
        const cacheKey = `secret-bomb:embedding:${crypto.createHash('sha256').update(key).digest('hex')}`;
        if (redisConfig()) {
          const cached = await redisCommand(['GET', cacheKey]);
          if (cached) return JSON.parse(cached);
        }
        if (process.env.VERCEL && !redisConfig()) throw new Error('生产环境必须配置 KV_REST_API_URL 与 KV_REST_API_TOKEN，以共享状态并保护 API 预算');
        const day = new Date().toISOString().slice(0, 10);
        if (localDailyEmbeddings.day !== day) localDailyEmbeddings = { day, count: 0 };
        if (redisConfig()) {
          const used = Number(await redisCommand(['INCR', `secret-bomb:budget:${day}`]));
          if (used === 1) await redisCommand(['EXPIRE', `secret-bomb:budget:${day}`, 172800]);
          const limit = Number(process.env.MAX_EMBEDDING_REQUESTS_DAILY || 10000);
          if (used > limit) throw new Error('今日 AI 评分额度已用完，请明天再来');
        } else {
          localDailyEmbeddings.count += 1;
          if (localDailyEmbeddings.count > Number(process.env.MAX_EMBEDDING_REQUESTS_DAILY || 10000)) throw new Error('今日 AI 评分额度已用完，请明天再来');
        }
        const vector = (await embeddings([text]))[0];
        if (redisConfig()) await redisCommand(['SET', cacheKey, JSON.stringify(vector), 'EX', 2592000]);
        return vector;
    })();
    embeddingCache.set(key, pending);
    pending.catch(() => {
      if (embeddingCache.get(key) === pending) embeddingCache.delete(key);
    });
  }
  return embeddingCache.get(key);
}

async function scoreWord(question, word) {
  const answerWords = [question.answer, ...(question.synonyms || [])];
  if (answerWords.includes(word)) return { cosine: 1, score: 100, exact: true };
  const [target, candidate] = await Promise.all([getEmbedding(question.answer), getEmbedding(word)]);
  const cosine = cosineSimilarity(target, candidate);
  return { cosine, score: mapCosineToScore(cosine), exact: false };
}

function publicState(state) {
  return {
    gameId: state.token,
    status: state.status,
    tips: (state.hints || []).slice(0, state.tipCount),
    history: state.history,
    remainingGuesses: state.remainingGuesses,
    ...(state.status !== 'playing' ? { answer: state.answer } : {}),
  };
}

export async function startGame() {
  if (process.env.VERCEL && !redisConfig()) throw new Error('请在 Vercel 配置 KV_REST_API_URL 和 KV_REST_API_TOKEN 后再开始游戏');
  const question = questions[crypto.randomInt(0, questions.length)];
  const state = {
    version: 1,
    id: crypto.randomUUID(),
    questionId: question.id,
    answer: question.answer,
    synonyms: question.synonyms || [],
    hints: (question.hints || []).slice(0, 7).map((hint, index) => {
      const targetPercent = Number(hint.targetPercent ?? HINT_LEVELS[index]);
      return { word: hint.word, score: targetPercent, targetPercent, rawCosine: hint.rawCosine };
    }),
    tipCount: 2,
    history: [],
    remainingGuesses: MAX_GUESSES,
    status: 'playing',
    createdAt: Date.now(),
  };
  state.token = seal(state);
  await saveSession(state);
  return publicState(state);
}

export async function readGame(token) {
  const payload = unseal(token);
  if (!payload || !payload.id || !payload.questionId || !questions.some((q) => q.id === payload.questionId)) return null;
  if (Date.now() - Number(payload.createdAt || 0) > 1000 * 60 * 60 * 6) return null;
  const state = await loadSession(payload.id);
  if (!state || state.id !== payload.id || state.status !== payload.status || state.remainingGuesses !== payload.remainingGuesses || state.history.length !== payload.history.length) return null;
  state.token = token;
  return state;
}

export async function makeGuess(token, rawWord) {
  const state = await readGame(token);
  if (!state) return { error: '游戏状态无效或已过期', code: 400 };
  if (state.status !== 'playing') return { error: '本局已经结束，请开始新游戏', code: 409 };
  const word = String(rawWord || '').trim().replace(/\s+/g, ' ');
  if (!word) return { error: '请输入一个中文词语', code: 400 };
  if (word.length > 30) return { error: '词语最多 30 个字', code: 400 };
  if (state.history.some((item) => item.word === word)) return { error: '这个词已经猜过了', code: 409 };
  const question = questions.find((item) => item.id === state.questionId);
  const result = await scoreWord(question, word);
  const entry = { word, score: result.score, rawCosine: Number(result.cosine.toFixed(6)), exact: result.exact, at: Date.now() };
  state.history.push(entry);
  const previousTipCount = state.tipCount;
  if (result.exact) state.status = 'won';
  else {
    state.remainingGuesses -= 1;
    state.tipCount = Math.min(7, state.tipCount + 1);
    if (state.remainingGuesses <= 0) state.status = 'lost';
  }
  await saveSession(state);
  state.token = seal(state);
  return {
    ...publicState(state),
    correct: result.exact,
    guess: word,
    score: result.score,
    rawCosine: entry.rawCosine,
    newTip: !result.exact && state.tipCount > previousTipCount ? state.hints[state.tipCount - 1] || null : null,
    message: result.exact ? '语义锁已解除，拆弹成功！' : state.status === 'lost' ? '引线燃尽了，答案已经揭晓' : '距离答案更近了一步',
  };
}

export async function debugScore(target, words, options = {}) {
  const cleanTarget = String(target || '').trim();
  const cleanWords = [...new Set((Array.isArray(words) ? words : []).map((word) => String(word).trim()).filter(Boolean))].slice(0, 100);
  if (!cleanTarget || !cleanWords.length) throw new Error('请提供目标词和至少一个测试词');
  const started = Date.now();
  const targetVector = await getEmbedding(cleanTarget);
  const rule = scoreRule(options);
  const results = await Promise.all(cleanWords.map(async (word) => {
    const vector = await getEmbedding(word);
    const cosine = cosineSimilarity(targetVector, vector);
    return { word, rawCosine: Number(cosine.toFixed(6)), score: mapCosineToScore(cosine, rule) };
  }));
  results.sort((a, b) => b.score - a.score || b.rawCosine - a.rawCosine);
  return { target: cleanTarget, model: process.env.EMBEDDING_MODEL || 'text-embedding-v3', scoring: rule, elapsedMs: Date.now() - started, results };
}

export function allowRequest(identifier, limit = 30, windowMs = 60_000) {
  const now = Date.now();
  const current = rateBuckets.get(identifier);
  if (!current || now - current.started >= windowMs) {
    rateBuckets.set(identifier, { started: now, count: 1 });
    return true;
  }
  current.count += 1;
  return current.count <= limit;
}

export function clientIdentifier(req) {
  const forwarded = req?.headers?.['x-forwarded-for'] || req?.headers?.['x-real-ip'];
  return String(Array.isArray(forwarded) ? forwarded[0] : forwarded || 'local').split(',')[0].trim();
}

export { DEFAULT_SCORE_RULE, MAX_GUESSES, redisConfig };
