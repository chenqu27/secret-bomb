import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { cosineSimilarity, mapCosineToScore, startGame, readGame, makeGuess, debugScore } from '../api/_lib/game.mjs';

function configureNetworkTest(t, model) {
  const values = {
    DASHSCOPE_API_KEY: 'test-only-key',
    DASHSCOPE_BASE_URL: 'https://embedding.example.test/v1',
    EMBEDDING_MODEL: model,
    GAME_STATE_SECRET: 'test-only-game-state-secret',
    VERCEL: undefined,
    KV_REST_API_URL: undefined,
    KV_REST_API_TOKEN: undefined,
    UPSTASH_REDIS_REST_URL: undefined,
    UPSTASH_REDIS_REST_TOKEN: undefined,
  };
  const previous = Object.fromEntries(Object.keys(values).map((key) => [key, process.env[key]]));
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
}

function embeddingResponse(options) {
  const { input } = JSON.parse(options.body);
  return Response.json({
    data: input.map((word, index) => ({ index, embedding: word === '测试目标' ? [1, 0] : [0, 1] })),
  });
}

test('cosine similarity and score mapping are bounded', () => {
  assert.equal(cosineSimilarity([1, 0], [1, 0]), 1);
  assert.equal(cosineSimilarity([1, 0], [0, 1]), 0);
  assert.equal(mapCosineToScore(1), 99);
  assert.equal(mapCosineToScore(-1), 0);
});

test('game state is sealed and only reveals two initial hints', async () => {
  const game = await startGame();
  assert.ok(game.gameId);
  assert.equal(game.tips.length, 2);
  assert.deepEqual(game.tips.map((tip) => tip.score), [10, 10]);
  assert.equal(game.history.length, 0);
  const internal = await readGame(game.gameId);
  assert.ok(internal);
  assert.equal(internal.hints.length, 7);
});

test('an incorrect guess unlocks exactly one higher-level hint', async (t) => {
  configureNetworkTest(t, 'test-progressive-hints-model');
  t.mock.method(globalThis, 'fetch', async (_url, options) => embeddingResponse(options));
  const game = await startGame();
  const internal = await readGame(game.gameId);
  const result = await makeGuess(game.gameId, `${internal.answer}的猜测`);
  assert.equal(result.correct, false);
  assert.equal(result.tips.length, 3);
  assert.equal(result.tips.at(-1).score, 25);
  assert.equal(result.newTip.score, 25);
  let finalResult = result;
  for (let attempt = 1; attempt < 6; attempt += 1) {
    finalResult = await makeGuess(finalResult.gameId, `${internal.answer}的猜测${attempt}`);
  }
  assert.equal(finalResult.status, 'lost');
  assert.equal(finalResult.tips.length, 7);
  assert.equal(finalResult.newTip, null);
});

test('empty and repeated guesses do not consume attempts', async () => {
  const game = await startGame();
  const blank = await makeGuess(game.gameId, '');
  assert.equal(blank.code, 400);
  const tooLong = await makeGuess(game.gameId, '超'.repeat(31));
  assert.equal(tooLong.code, 400);
  const unchanged = await readGame(game.gameId);
  assert.equal(unchanged.remainingGuesses, 6);
  assert.equal(unchanged.history.length, 0);
});

test('embedding requests retry a transient network failure and preserve real scores', async (t) => {
  configureNetworkTest(t, 'test-retry-model');
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    assert.ok(options.signal instanceof AbortSignal);
    calls += 1;
    if (calls === 1) throw new TypeError('fetch failed', { cause: { code: 'ECONNRESET' } });
    return embeddingResponse(options);
  });
  const result = await debugScore('测试目标', ['测试词']);
  assert.equal(calls, 3);
  assert.equal(result.results[0].rawCosine, 0);
  assert.equal(result.results[0].score, 0);
});

test('a failed embedding cache entry is removed so a later retry can recover', async (t) => {
  configureNetworkTest(t, 'test-cache-recovery-model');
  let unavailable = true;
  let calls = 0;
  const logs = [];
  t.mock.method(console, 'error', (entry) => logs.push(entry));
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    calls += 1;
    if (unavailable) throw new TypeError('fetch failed', { cause: { code: 'ECONNRESET' } });
    return embeddingResponse(options);
  });
  await assert.rejects(debugScore('测试目标', ['测试词']), /AI 语义评分服务暂时连接失败/);
  assert.equal(calls, 2);
  assert.deepEqual(logs, [{ service: 'embedding', causeCode: 'ECONNRESET' }]);
  unavailable = false;
  const result = await debugScore('测试目标', ['测试词']);
  assert.equal(calls, 4);
  assert.equal(result.results[0].rawCosine, 0);
});

test('Redis reads retry transient failures without confusing them with embedding failures', async (t) => {
  configureNetworkTest(t, 'test-redis-read-model');
  process.env.KV_REST_API_URL = 'https://redis.example.test';
  process.env.KV_REST_API_TOKEN = 'test-only-redis-token';
  let reads = 0;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url !== process.env.KV_REST_API_URL) return embeddingResponse(options);
    const [command] = JSON.parse(options.body);
    if (command === 'GET') {
      reads += 1;
      if (reads === 1) throw new TypeError('fetch failed', { cause: { code: 'ECONNRESET' } });
      return Response.json({ result: null });
    }
    return Response.json({ result: command === 'INCR' ? 2 : 'OK' });
  });
  const result = await debugScore('测试目标', ['测试词']);
  assert.equal(reads, 3);
  assert.equal(result.results[0].rawCosine, 0);
});

test('Redis writes are not retried after an uncertain network failure', async (t) => {
  configureNetworkTest(t, 'test-redis-write-model');
  process.env.KV_REST_API_URL = 'https://redis.example.test';
  process.env.KV_REST_API_TOKEN = 'test-only-redis-token';
  let writes = 0;
  const logs = [];
  t.mock.method(console, 'error', (entry) => logs.push(entry));
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    assert.equal(JSON.parse(options.body)[0], 'SET');
    writes += 1;
    throw new TypeError('fetch failed', { cause: { code: 'ECONNRESET' } });
  });
  await assert.rejects(startGame(), /游戏状态存储暂时连接失败/);
  assert.equal(writes, 1);
  assert.deepEqual(logs, [{ service: 'redis', causeCode: 'ECONNRESET' }]);
});

test('embedding requests reach an IPv4-only upstream using the native fetch dispatcher', async (t) => {
  configureNetworkTest(t, 'test-ipv4-upstream-model');
  const addresses = [];
  const server = createServer(async (request, response) => {
    addresses.push(request.socket.remoteAddress);
    assert.equal(request.url, '/v1/embeddings');
    let body = '';
    for await (const chunk of request) body += chunk;
    const payload = await embeddingResponse({ body }).json();
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify(payload));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  });
  process.env.DASHSCOPE_BASE_URL = `http://localhost:${server.address().port}/v1`;
  const result = await debugScore('测试目标', ['测试词']);
  assert.deepEqual(addresses, ['127.0.0.1', '127.0.0.1']);
  assert.equal(result.results[0].rawCosine, 0);
});
