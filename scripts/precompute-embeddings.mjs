#!/usr/bin/env node
/**
 * 使用阿里云百炼 text-embedding-v3 为题库答案预计算向量。
 * 用法：DASHSCOPE_API_KEY=... node scripts/precompute-embeddings.mjs
 */
import fs from 'node:fs/promises'
import path from 'node:path'

const file = path.resolve(process.argv[2] || 'data/questions.json')
const key = process.env.DASHSCOPE_API_KEY || process.env.BAILIAN_API_KEY
if (!key) throw new Error('请先配置 DASHSCOPE_API_KEY')
const base = (process.env.DASHSCOPE_BASE_URL || 'https://dashscope.aliyuncs.com/compatible-mode/v1').replace(/\/$/, '')
const model = process.env.EMBEDDING_MODEL || 'text-embedding-v3'
const questions = JSON.parse(await fs.readFile(file, 'utf8'))
const missing = questions.filter((q) => !Array.isArray(q.targetVector) || !q.targetVector.length)
if (!missing.length) { console.log('所有题目已有目标向量，无需处理。'); process.exit(0) }

for (let i = 0; i < missing.length; i += 20) {
  const batch = missing.slice(i, i + 20)
  const response = await fetch(`${base}/embeddings`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, input: batch.map((q) => ({ text: q.answer })) }),
  })
  const payload = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(payload?.message || payload?.error?.message || `Embedding 请求失败（${response.status}）`)
  const rows = [...(payload.data || [])].sort((a, b) => Number(a.index || 0) - Number(b.index || 0))
  if (rows.length !== batch.length) throw new Error('Embedding 返回数量与题目数量不一致')
  rows.forEach((row, index) => {
    const vector = row.embedding || row.embeddings
    if (!Array.isArray(vector) || !vector.length) throw new Error(`第 ${i + index + 1} 题向量为空`)
    batch[index].targetVector = vector
    batch[index].modelVersion = model
  })
  console.log(`已处理 ${Math.min(i + 20, missing.length)}/${missing.length}`)
}
await fs.writeFile(file, `${JSON.stringify(questions, null, 2)}\n`)
console.log(`已写入目标向量：${file}`)
