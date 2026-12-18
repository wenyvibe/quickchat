# Quick-Chat Cloudflare Worker API 契约

本文档供**桌面端**与**未来独立的移动端 UI**共同对接使用。

## 鉴权与基础约定

- **Base URL**：`https://quick-chat-api.<your-subdomain>.workers.dev`（本地开发为 `http://127.0.0.1:8787`）
- **鉴权方式**：除 `GET /api/health` 与带 HMAC 签名的 `GET /api/attachments/:id?exp=...&sig=...` 外，所有接口均需携带请求头：
  ```http
  Authorization: Bearer <AUTH_TOKEN>
  ```
- **时间戳**：统一为毫秒级 Unix Epoch（`number`）。
- **ID 格式**：UUIDv4 字符串（支持客户端生成传入以实现乐观更新与幂等重试）。

---

## 1. 健康检查与鉴权

| 方法 | 路径 | 说明 |
| :--- | :--- | :--- |
| `GET` | `/api/health` | 免鉴权，返回 `{ ok, version, d1, r2, authConfigured, timestamp }` |
| `GET` | `/api/auth/verify` | 验证 Bearer Token 是否有效 |

---

## 2. 移动端推荐：一站式服务端对话回合（ChatGPT 风格）

### `POST /api/conversations/:id/runs`

移动端无需自行编排写库、调工具、生成标题或提取记忆——只需发一次请求，Worker 会：
1. 若会话不存在自动创建，写入 `user` 消息与占位 `assistant` 消息（内嵌图片自动转存 R2）；
2. 自动展开 `/skill-id` 斜杠命令、为非视觉模型自动解析图片；
3. 自动注入云端全局记忆 + 同会话主题记忆，执行 `web_search` / `read_url` / `use_skill` / `load_memory` 工具循环；
4. 实时推送 SSE 流；**即使手机切后台或网络断连，Worker 仍通过 `ctx.waitUntil()` 完成完整落库、标题生成与后台记忆提取**。

**请求体（JSON）：**
```json
{
  "content": "你好，帮我查一下今天的 Cloudflare Workers 价格",
  "modelId": "<可选，未传则使用会话模型或默认模型>",
  "thinkingLevel": "MEDIUM",
  "systemPrompt": null,
  "visionModelId": null
}
```

`thinkingLevel` 省略时继承会话档位（新会话继承模型上次选择），显式传 `null` 时使用模型默认值，不向上游传 `reasoning_effort`。

**响应（`text/event-stream`）：**
- `event: meta` → `{ type: "meta", conversationId, userMessageId, assistantMessageId, modelId }`
- `event: reasoning` → `{ type: "reasoning", delta, accumulated }`
- `event: text` → `{ type: "text", delta, accumulated }`
- `event: tool_start` → `{ type: "tool_start", names: ["web_search"] }`
- `event: round_reset` → `{ type: "round_reset" }`
- `event: title` → `{ type: "title", title: "Cloudflare 价格查询" }`
- `event: thinking_summary` → `{ type: "thinking_summary", summary: "方案分析和成本概览" }`
- `event: done` → `{ type: "done", outcome, message }`
- `event: error` → `{ type: "error", errorMessage }`

**超时与撤回：**
- 上游模型连续 **120 秒**没有任何输出（工具执行期间暂停计时）时，Worker 终止该回合，`done.outcome` 为失败并带超时说明。
- 客户端若在回合进行中通过 `DELETE /api/messages/:id` 撤回本回合的 `user` / `assistant` 消息，Worker 会在写库前后与最终落库前检查删除墓碑；命中后放弃该回合：删除已写入的消息与转存附件（若会话是本回合新建且已为空，一并删除），并推送 `event: error`，**不会把已撤回的消息写回**。

---

## 3. 会话与消息（REST）

| 方法 | 路径 | 说明 |
| :--- | :--- | :--- |
| `GET` | `/api/conversations?limit=100&offset=0` | 会话摘要列表（置顶优先 + 最新消息降序） |
| `GET` | `/api/conversations/search?q=...&limit=100&offset=0` | 全文检索会话（英文 FTS5 + 中文子串兼容） |
| `POST` | `/api/conversations` | 创建会话 |
| `GET` | `/api/conversations/:id` | 获取单个会话详情 |
| `PATCH` | `/api/conversations/:id` | 更新标题、置顶、模型、系统提示词、思考强度等 |
| `DELETE` | `/api/conversations/:id` | 删除会话并异步清理关联的 R2 附件 |
| `GET` | `/api/conversations/:id/messages?limit=200&before=<ms>` | 分页获取消息（自动把 `qc-attachment://` 替换为 24h 有效签名 URL） |
| `POST` | `/api/conversations/:id/messages` | 写入单条消息（内嵌 base64 自动转存 R2） |
| `PATCH` | `/api/messages/:id` | 更新消息内容/状态/Token 用量 |
| `DELETE` | `/api/messages/:id` | 删除消息并清理 R2 附件；同时记录 24h 删除墓碑，防止仍在运行的服务端回合把该消息写回 |
| `GET` | `/api/messages/search?q=...&conversationId=...` | 消息级全文检索 |

---

### 多端同步：`GET /api/sync/state`

轻量同步探针，供桌面端与移动端轮询（客户端在前台/窗口可见时每 3 秒请求一次），只有版本号变化时才拉取对应数据，无需重启即可看到其他设备的改动。

**响应：**
```json
{
  "revisions": { "conversations": 42, "models": 7 },
  "serverTime": 1765353600000
}
```

- `revisions.conversations`：会话/消息版本号。任何成功的写请求（`POST/PUT/PATCH/DELETE`，响应状态 < 400）命中 `/api/conversations*`、`/api/messages/*` 时递增；`POST /api/conversations/:id/runs` 不按请求递增，而是在服务端回合写入消息、生成标题、完成/失败落库时由 Worker 内部递增。
- `revisions.models`：模型与系统提示词版本号。命中 `/api/models*`、`/api/system-prompts*` 的成功写请求时递增（包括切换默认模型）。
- `POST /api/admin/import` 会同时递增两者。
- 版本号只保证单调递增，不保证连续；客户端首次请求只记录基线，之后比较数值是否变化。
- 版本号存放在 `app_settings` 的保留键 `__sync_rev:*` 中（删除墓碑使用 `__deleted_msg:*`），无需数据库迁移；`PUT /api/settings/:key` 写入这些保留键会返回 `400`。

---

## 4. 附件（Cloudflare R2）

| 方法 | 路径 | 说明 |
| :--- | :--- | :--- |
| `POST` | `/api/attachments` | 支持 `multipart/form-data`（字段 `file`）或 JSON `{ name, type, data(base64), textContent? }`；返回 `{ id, name, type, size, url, ref }` |
| `GET` | `/api/attachments/:id` | 流式读取附件；支持 `Authorization: Bearer` 或签名参数 `?exp=...&sig=...`（可直接放进 `<img src>`） |
| `POST` | `/api/attachments/:id/sign` | 重新签发短时访问 URL |
| `DELETE` | `/api/attachments/:id` | 删除 D1 记录与 R2 对象 |

> 在消息中引用附件时，直接写入 `![image](qc-attachment://<id>)` 或 `POST /api/attachments` 返回的签名 `url` 均可——服务端落库时会自动归一化为永久稳定的 `qc-attachment://<id>`，拉取消息时再动态生成新的签名 URL。

---

## 5. 长期记忆（D1 + Cron）

| 方法 | 路径 | 说明 |
| :--- | :--- | :--- |
| `GET` | `/api/memory/overview` | 获取全局记忆正文 + 全部主题元数据 |
| `GET` | `/api/memory/topics/:id` | 读取单个主题记忆完整正文 |
| `PUT` | `/api/memory/global` | 保存全局记忆 `{ content }`（自动脱敏敏感凭据） |
| `PUT` | `/api/memory/topics` | 创建或更新主题 `{ id?, name, description, content }` |
| `DELETE` | `/api/memory/topics/:id` | 删除主题记忆 |
| `GET` | `/api/memory/settings` | 获取 `{ enabled, modelId, lastMaintenanceAt }` |
| `PATCH` | `/api/memory/settings` | 更新 `{ enabled?, modelId? }` |
| `POST` | `/api/memory/maintenance` | 手动立即执行 30/90/180 天压缩与清理 |
| `POST` | `/api/memory/notify-turn-completed` | 通知某会话回合完成，补触发跨会话增量提取 |

---

## 6. 模型、系统提示词、设置与 Skills

| 方法 | 路径 | 说明 |
| :--- | :--- | :--- |
| `GET / POST` | `/api/models` | 列出模型（API Key 脱敏 + `has_api_key`） / 创建或更新模型（服务端 AES-GCM 加密存库） |
| `PATCH / DELETE` | `/api/models/:id` | 局部更新 / 删除模型 |
| `GET / POST / DELETE` | `/api/system-prompts` / `/:id` | 系统提示词预设 CRUD |
| `GET / PUT` | `/api/settings/:key` | 应用键值设置（`tavily_api_key` 自动加密存储与脱敏返回） |
| `GET / PUT` | `/api/thinking-efforts` | OpenRouter 思考档位缓存 |
| `GET / POST` | `/api/skills` | 列出 / 保存云端 Skills |
| `GET / DELETE` | `/api/skills/:id` | 读取 / 删除指定 Skill |
| `POST` | `/api/ai/chat` | 桌面端兼容底层 SSE 对话流接口 |
| `POST` | `/api/ai/title` | 生成会话标题 |
| `POST` | `/api/ai/thinking-summary` | 为思考与工具调用过程生成一行简短概括 |
| `POST` | `/api/ai/describe-image` | 调用视觉模型描述图片（支持 `qc-attachment://` 自动从 R2 读取） |
| `POST` | `/api/ai/thinking-efforts` | 拉取上游模型思考强度元数据 |
| `POST` | `/api/admin/import` | 幂等批量导入（用于本地数据迁上云端） |
