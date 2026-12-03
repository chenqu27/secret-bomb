# 密语炸弹 Secret Bomb

一个单人中文 AI 语义猜词游戏。玩家根据逐步升温的提示词，在 6 次机会内猜出隐藏关键词。

## 技术栈

- 前端：React、Vite、TypeScript
- API：Vercel Serverless Functions（Node.js）
- 语义模型：阿里云百炼 `text-embedding-v3`
- 题库生成：阿里云百炼 `qwen-plus`（脚本扩展题库时使用）
- 题库：服务端 JSON，当前 54 道中文题

## 本地运行

1. 安装依赖：

   ```bash
   npm install
   ```

2. 复制环境变量文件并填写百炼 API Key：

   ```bash
   cp .env.example .env
   ```

   `DASHSCOPE_API_KEY` 必须是百炼 Model Studio 控制台创建的 API Key，不是阿里云 RAM 的 `LTAI...` AccessKey ID。

3. 启动前端：

   ```bash
   npm run dev
   ```

   本地 API 可使用 Vercel CLI 启动：

   ```bash
   npx vercel dev
   ```

## 校验与测试

```bash
npm run validate:data
npm run test:api
npm run build
```

拿到有效百炼 Key 后，可以把题库答案向量一次性写入 JSON：

```bash
DASHSCOPE_API_KEY=你的百炼Key npm run precompute:embeddings
```

## API

- `POST /api/game/new`：开始新局，只返回两个初始提示词
- `POST /api/game/guess`：提交猜测，返回语义相关度和下一条提示词
- `GET /api/health`：健康检查
- `POST /api/debug/score`：授权的本地评分调试接口

本地调试页面：启动开发服务器后访问 `/debug.html`。

游戏状态使用服务端加密令牌，并在生产环境使用 Vercel KV / Upstash 保存跨实例状态。生产部署需要配置：

- `DASHSCOPE_API_KEY`
- `GAME_STATE_SECRET`
- `KV_REST_API_URL`
- `KV_REST_API_TOKEN`

调试接口需要同时设置 `DEBUG_SCORE_ENABLED=true` 和 `DEBUG_SCORE_SECRET`。

## 部署到 Vercel

将仓库导入 Vercel，在 Project Settings → Environment Variables 中配置 `.env.example` 中的生产变量，再执行部署。API Key 只放在 Vercel 服务端环境变量中，不要写入前端或提交到 Git。
