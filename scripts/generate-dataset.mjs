#!/usr/bin/env node
/**
 * 题库生成/整理入口。
 * 生产环境可将大语言模型产出的 seed JSON 传入，脚本会规范化字段并执行严格校验：
 *   node scripts/generate-dataset.mjs seed.json data/questions.json
 * 默认会校验现有题库。Embedding 向量由服务端首次使用时按模型版本生成并缓存，
 * 这样不会把 API Key 或不完整向量写入仓库。
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const input = process.argv[2] || 'data/questions.json';
const output = process.argv[3] || 'data/questions.json';
const resolvedInput = path.resolve(input); const resolvedOutput = path.resolve(output);
const parsed = JSON.parse(fs.readFileSync(resolvedInput, 'utf8'));
if (!Array.isArray(parsed)) throw new Error('输入必须是 JSON 数组');
const levels = [10,10,25,40,55,70,85];
const normalized = parsed.map((q, i) => ({
  id: q.id || `CN-${String(i + 1).padStart(3, '0')}`,
  answer: String(q.answer || '').trim(),
  synonyms: [...new Set((q.synonyms || []).map(String).map(s => s.trim()).filter(Boolean))],
  category: q.category || '日常生活',
  difficulty: q.difficulty || 'easy',
  hints: (q.hints || []).slice(0, 7).map((h, j) => ({ word: String(h.word || '').trim(), targetPercent: levels[j] })),
  targetVector: Array.isArray(q.targetVector) ? q.targetVector : null,
  modelVersion: q.modelVersion || 'text-embedding-v3',
  scoringVersion: q.scoringVersion || 'cosine-map-v1'
}));
fs.mkdirSync(path.dirname(resolvedOutput), { recursive: true });
fs.writeFileSync(resolvedOutput, JSON.stringify(normalized, null, 2) + '\n', 'utf8');
const result = spawnSync(process.execPath, [path.resolve('scripts/validate-dataset.mjs'), resolvedOutput], { stdio: 'inherit' });
if (result.status !== 0) process.exit(result.status ?? 1);
console.log(`已写入 ${resolvedOutput}。向量字段保留为 null 时，服务端会在首次使用时生成并缓存。`);
