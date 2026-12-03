#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';

const file = process.argv[2] || 'data/questions.json';
const data = JSON.parse(fs.readFileSync(path.resolve(file), 'utf8'));
const expectedLevels = [10, 10, 25, 40, 55, 70, 85];
const errors = [];
if (!Array.isArray(data)) errors.push('题库根节点必须是数组');
if (data.length < 50) errors.push(`题目数量不足：${data.length}（至少50道）`);
const ids = new Set(); const answers = new Set();
for (const [idx, q] of (data || []).entries()) {
  const where = `第 ${idx + 1} 题`;
  for (const k of ['id','answer','category','difficulty','hints','synonyms']) if (!q?.[k]) errors.push(`${where}缺少字段 ${k}`);
  if (ids.has(q.id)) errors.push(`${where}题目ID重复：${q.id}`); ids.add(q.id);
  if (answers.has(q.answer)) errors.push(`${where}答案重复：${q.answer}`); answers.add(q.answer);
  if (!Array.isArray(q.synonyms)) errors.push(`${where} synonyms 必须是数组`);
  if (!Array.isArray(q.hints) || q.hints.length !== 7) { errors.push(`${where}必须有7个提示词`); continue; }
  const levels = q.hints.map((h) => h.targetPercent);
  if (levels.some((v,i) => v !== expectedLevels[i])) errors.push(`${where}提示词梯度应为 ${expectedLevels.join('/')}，实际 ${levels.join('/')}`);
  const actualScores = q.hints.map((h) => h.score).filter((v) => v !== undefined);
  if (actualScores.length && (actualScores.some((v) => !Number.isFinite(v) || v < 0 || v > 99) || actualScores.some((v, i) => i > 0 && v < actualScores[i - 1]))) errors.push(`${where}真实模型提示分数必须在0-99且递增`);
  if (q.hints.some(h => !h.word || typeof h.word !== 'string')) errors.push(`${where}存在空提示词`);
  const forbidden = [q.answer, ...(q.synonyms || [])].filter(Boolean).map(s => s.toLowerCase());
  for (const h of q.hints) {
    if (forbidden.includes(h.word.toLowerCase())) errors.push(`${where}提示词直接泄露答案：${h.word}`);
  }
  if (!['easy','medium','hard'].includes(q.difficulty)) errors.push(`${where}难度非法：${q.difficulty}`);
  if (!q.modelVersion || !q.scoringVersion) errors.push(`${where}缺少模型/评分规则版本`);
}
if (errors.length) { console.error(`题库校验失败（${errors.length}项）：`); for (const e of errors) console.error(`- ${e}`); process.exit(1); }
console.log(`题库校验通过：${data.length} 道题，${ids.size} 个唯一ID，提示词梯度正确。`);
