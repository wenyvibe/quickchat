#!/usr/bin/env node
// =============================================================================
// Quick-Chat — 本地数据一键迁移到 Cloudflare Workers（D1 + R2）CLI 工具
// =============================================================================
// 用法：
//   node scripts/migrate-to-cloud.mjs --url https://quick-chat-api.<sub >.workers.dev --token <AUTH_TOKEN>
//   node scripts/migrate-to-cloud.mjs --url http://127.0.0.1:8787 --token dev-secret --dry-run
// 可选参数：
//   --db <path>        手动指定 quick_chat.db 路径（默认自动探测 Electron userData 目录）
//   --memory <dir>     手动指定记忆目录（默认 ~/.chat/memory）
//   --skills <dir>     手动指定 Skills 目录（默认 ~/.chat/skills）
//   --dry-run          仅统计本地数据量，不向云端发送请求
// =============================================================================

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import * as yaml from 'js-yaml';

function parseArgs(argv) {
  const args = {
    url: process.env.CLOUD_API_URL || '',
    token: process.env.CLOUD_AUTH_TOKEN || '',
    db: '',
    memory: path.join(os.homedir(), '.chat', 'memory'),
    skills: path.join(os.homedir(), '.chat', 'skills'),
    dryRun: false,
  };

  for (let i = 2; i < argv.length; i++) {
    const flag = argv[i];
    if (flag === '--dry-run') {
      args.dryRun = true;
    } else if (flag === '--url' && argv[i + 1]) {
      args.url = argv[++i];
    } else if (flag === '--token' && argv[i + 1]) {
      args.token = argv[++i];
    } else if (flag === '--db' && argv[i + 1]) {
      args.db = argv[++i];
    } else if (flag === '--memory' && argv[i + 1]) {
      args.memory = argv[++i];
    } else if (flag === '--skills' && argv[i + 1]) {
      args.skills = argv[++i];
    } else if (flag === '--help' || flag === '-h') {
      console.log(`用法:
  node scripts/migrate-to-cloud.mjs --url <WORKER_URL> --token <AUTH_TOKEN> [--db <PATH>] [--dry-run]`);
      process.exit(0);
    }
  }

  return args;
}

function detectDefaultDbPath() {
  const home = os.homedir();
  const candidates = [
    path.join(home, '.config', 'quick-chat', 'quick_chat.db'),
    path.join(home, 'Library', 'Application Support', 'quick-chat', 'quick_chat.db'),
    path.join(process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'quick-chat', 'quick_chat.db'),
  ];
  return candidates.find((p) => fs.existsSync(p)) || candidates[0];
}

function parseFrontmatter(raw) {
  const normalized = raw.replace(/\r\n/g, '\n');
  const trimmed = normalized.trimStart();
  if (!trimmed.startsWith('---\n') && trimmed !== '---') {
    return { data: {}, body: normalized.trim() };
  }
  const lines = trimmed.split('\n');
  const endIdx = lines.findIndex((l, idx) => idx > 0 && l.trim() === '---');
  if (endIdx < 0) return { data: {}, body: normalized.trim() };
  const fm = lines.slice(1, endIdx).join('\n');
  const body = lines.slice(endIdx + 1).join('\n').trim();
  try {
    const loaded = yaml.load(fm);
    if (loaded && typeof loaded === 'object' && !Array.isArray(loaded)) {
      return { data: loaded, body };
    }
  } catch {
    // 忽略损坏 frontmatter
  }
  return { data: {}, body };
}

function toTimestamp(val, fallback) {
  if (val instanceof Date) return val.getTime();
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string' && val.trim()) {
    const n = Number(val);
    if (Number.isFinite(n) && /^\d+$/.test(val.trim())) return n;
    const parsed = Date.parse(val);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

function readSqliteBundle(dbPath) {
  if (!fs.existsSync(dbPath)) {
    console.warn(`[migrate] 未找到本地数据库文件: ${dbPath}，跳过 SQLite 导出`);
    return {
      models: [],
      systemPrompts: [],
      appSettings: [],
      thinkingEffortsCache: {},
      conversations: [],
      messages: [],
    };
  }

  const db = new Database(dbPath, { readonly: true });
  try {
    const tableExists = (name) =>
      Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name));

    const models = tableExists('model_configs')
      ? db
          .prepare('SELECT * FROM model_configs ORDER BY created_at ASC')
          .all()
          .map((r) => ({
            ...r,
            supports_vision: Boolean(r.supports_vision),
            is_default: Boolean(r.is_default),
          }))
      : [];

    const systemPrompts = tableExists('system_prompts')
      ? db.prepare('SELECT * FROM system_prompts ORDER BY updated_at DESC').all()
      : [];

    const appSettings = tableExists('app_settings')
      ? db.prepare('SELECT key, value FROM app_settings').all()
      : [];

    const thinkingEffortsCache = {};
    if (tableExists('thinking_efforts_cache')) {
      for (const row of db.prepare('SELECT model_key, efforts, default_effort FROM thinking_efforts_cache').all()) {
        try {
          const efforts = JSON.parse(row.efforts);
          if (Array.isArray(efforts)) {
            thinkingEffortsCache[row.model_key] = {
              efforts,
              defaultEffort: row.default_effort || null,
            };
          }
        } catch {
          // skip
        }
      }
    }

    const conversations = tableExists('conversations')
      ? db
          .prepare('SELECT * FROM conversations ORDER BY created_at ASC')
          .all()
          .map((row) => {
            let loadedTopics = [];
            if (row.loaded_memory_topics) {
              try {
                const parsed = JSON.parse(row.loaded_memory_topics);
                if (Array.isArray(parsed)) loadedTopics = parsed;
              } catch {
                // skip
              }
            }
            return {
              id: row.id,
              title: row.title,
              model_id: row.model_id,
              system_prompt: row.system_prompt,
              thinking_level: row.thinking_level || null,
              last_viewed_message_id: row.last_viewed_message_id ?? null,
              pinned: row.pinned ?? 0,
              created_at: row.created_at,
              updated_at: row.updated_at,
              loaded_memory_topics: loadedTopics,
              memory_extracted_at: row.memory_extracted_at ?? null,
            };
          })
      : [];

    const messages = tableExists('messages')
      ? db.prepare('SELECT * FROM messages ORDER BY created_at ASC').all()
      : [];

    return { models, systemPrompts, appSettings, thinkingEffortsCache, conversations, messages };
  } finally {
    db.close();
  }
}

async function readMemoryBundle(memoryDir) {
  let memoryGlobal = null;
  const globalPath = path.join(memoryDir, 'global.md');
  if (fs.existsSync(globalPath)) {
    const [raw, stat] = await Promise.all([fsp.readFile(globalPath, 'utf8'), fsp.stat(globalPath)]);
    const { data, body } = parseFrontmatter(raw);
    memoryGlobal = {
      content: body,
      updated_at: toTimestamp(data.updated_at, Math.round(stat.mtimeMs)),
    };
  }

  const memoryTopics = [];
  const topicsDir = path.join(memoryDir, 'topics');
  if (fs.existsSync(topicsDir)) {
    const entries = await fsp.readdir(topicsDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.md') || entry.name.startsWith('.')) continue;
      const id = entry.name.slice(0, -3);
      const filePath = path.join(topicsDir, entry.name);
      const [raw, stat] = await Promise.all([fsp.readFile(filePath, 'utf8'), fsp.stat(filePath)]);
      const { data, body } = parseFrontmatter(raw);
      const mtime = Math.round(stat.mtimeMs);
      const createdAt = toTimestamp(data.created_at, mtime);
      const updatedAt = toTimestamp(data.updated_at, mtime);
      const lastUsedAt = toTimestamp(data.last_used_at, updatedAt);
      const shortTerm = Array.isArray(data.short_term)
        ? data.short_term
            .filter((item) => item && typeof item === 'object' && item.id)
            .map((item) => ({
              id: String(item.id),
              title: String(item.title || item.id),
              summary: String(item.summary || ''),
              session_count: Math.max(1, Number(item.session_count) || 1),
              conversation_ids: Array.isArray(item.conversation_ids)
                ? item.conversation_ids.map((v) => String(v))
                : [],
              turn_count: Math.max(1, Number(item.turn_count) || 1),
              effective_chars: Math.max(0, Number(item.effective_chars) || 0),
              score: Number.isFinite(Number(item.score)) ? Number(item.score) : 1.0,
              first_seen_at: toTimestamp(item.first_seen_at, updatedAt),
              last_seen_at: toTimestamp(item.last_seen_at, updatedAt),
            }))
        : [];
      memoryTopics.push({
        id,
        name: String(data.name || id),
        description: String(data.description || ''),
        tier: data.tier === 'short_term' ? 'short_term' : 'long_term',
        reinforce_count: Math.max(0, Number(data.reinforce_count) || 0),
        short_term_count: shortTerm.length,
        short_term: shortTerm,
        content: body,
        created_at: createdAt,
        updated_at: updatedAt,
        last_used_at: lastUsedAt,
        compression_stage: Number(data.compression_stage) === 2 ? 2 : Number(data.compression_stage) === 1 ? 1 : 0,
        compressed_at: data.compressed_at ? toTimestamp(data.compressed_at, null) : null,
        path: `cloud://memory/topics/${id}.md`,
      });
    }
  }

  return { memoryGlobal, memoryTopics };
}

async function readSkillsBundle(skillsDir) {
  const skills = [];
  if (!fs.existsSync(skillsDir)) return skills;
  const entries = await fsp.readdir(skillsDir, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    const skillFile = path.join(skillsDir, entry.name, 'SKILL.md');
    if (!fs.existsSync(skillFile)) continue;
    const raw = await fsp.readFile(skillFile, 'utf8');
    const { data } = parseFrontmatter(raw);
    let source = 'local';
    const sourceFile = path.join(skillsDir, entry.name, '.source');
    if (fs.existsSync(sourceFile)) {
      source = (await fsp.readFile(sourceFile, 'utf8')).trim() || 'local';
    }
    const disableRaw = data['disable-model-invocation'] ?? data.disable_model_invocation;
    const disable = disableRaw === true || disableRaw === 1 || String(disableRaw).toLowerCase() === 'true';
    skills.push({
      id: entry.name,
      name: String(data.name || entry.name),
      description: String(data.description || ''),
      content: raw,
      disable_model_invocation: disable,
      source,
    });
  }
  return skills;
}

async function main() {
  const args = parseArgs(process.argv);
  const dbPath = args.db || detectDefaultDbPath();

  console.log(`[migrate] 读取本地数据:`);
  console.log(`  SQLite : ${dbPath}`);
  console.log(`  Memory : ${args.memory}`);
  console.log(`  Skills : ${args.skills}`);

  const dbBundle = readSqliteBundle(dbPath);
  const memoryBundle = await readMemoryBundle(args.memory);
  const skills = await readSkillsBundle(args.skills);

  const summary = {
    models: dbBundle.models.length,
    systemPrompts: dbBundle.systemPrompts.length,
    appSettings: dbBundle.appSettings.length,
    thinkingEfforts: Object.keys(dbBundle.thinkingEffortsCache).length,
    conversations: dbBundle.conversations.length,
    messages: dbBundle.messages.length,
    memoryGlobal: Boolean(memoryBundle.memoryGlobal?.content?.trim()),
    memoryTopics: memoryBundle.memoryTopics.length,
    skills: skills.length,
  };
  console.log('[migrate] 待迁移数据统计:', JSON.stringify(summary, null, 2));

  if (args.dryRun) {
    console.log('[migrate] --dry-run 模式结束，未发送任何网络请求。');
    return;
  }

  const baseUrl = args.url.trim().replace(/\/+$/, '');
  const token = args.token.trim();
  if (!baseUrl || !token) {
    console.error('[migrate] 缺少 --url 或 --token 参数（也可设置 CLOUD_API_URL / CLOUD_AUTH_TOKEN 环境变量）');
    process.exit(1);
  }

  const sendImport = async (payload) => {
    const res = await fetch(`${baseUrl}/api/admin/import`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => res.statusText);
      throw new Error(`HTTP ${res.status}: ${text}`);
    }
    return res.json();
  };

  // 先迁移配置、会话、记忆与 Skills
  console.log('[migrate] 正在上传配置、会话、记忆与 Skills...');
  await sendImport({
    models: dbBundle.models,
    systemPrompts: dbBundle.systemPrompts,
    appSettings: dbBundle.appSettings,
    thinkingEffortsCache: dbBundle.thinkingEffortsCache,
    conversations: dbBundle.conversations,
    memoryGlobal: memoryBundle.memoryGlobal,
    memoryTopics: memoryBundle.memoryTopics,
    skills,
  });

  // 消息按批上传（每批 20 条，避免内嵌 base64 图片导致单次请求体过大）
  const BATCH_SIZE = 20;
  let uploadedMessages = 0;
  for (let i = 0; i < dbBundle.messages.length; i += BATCH_SIZE) {
    const batch = dbBundle.messages.slice(i, i + BATCH_SIZE);
    await sendImport({ messages: batch });
    uploadedMessages += batch.length;
    console.log(`[migrate] 已上传消息 ${uploadedMessages}/${dbBundle.messages.length}`);
  }

  console.log('[migrate] 迁移完成！所有历史图片与附件已自动转存至 Cloudflare R2。');
}

main().catch((err) => {
  console.error('[migrate] 迁移失败:', err);
  process.exit(1);
});
