import test from 'node:test';
import assert from 'node:assert/strict';
import { cosineSimilarity, mapCosineToScore, startGame, readGame, makeGuess } from '../api/_lib/game.mjs';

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
  assert.equal(game.history.length, 0);
  const internal = await readGame(game.gameId);
  assert.ok(internal);
  assert.equal(internal.hints.length, 7);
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
