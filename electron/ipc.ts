// =============================================================================
// Quick-Chat — Electron 主进程 IPC 分发层
// =============================================================================
// 前端统一经 preload 桥 `window.__QC_BRIDGE__.invoke(cmd, args)` 调用，
// 本模块按 cmd 路由到 handler 表。命令命名约定：
//   db:*         SQLite 数据访问
//   ai:*         AI 管线
//   window:*     窗口控制
//   clipboard:*  剪贴板
//   opener:*     外部打开
//   shortcut:*   全局快捷键
//   fetch_url / search_web / parse_document / skills
// =============================================================================

import { BrowserWindow, clipboard, globalShortcut, ipcMain, shell } from "electron";

import { fetchUrl, parseDocument, searchWeb } from "./commands.js";
import * as clientSettings from "./client-settings.js";
import * as skills from "./skills.js";
import * as dbs from "./db-service.js";
import * as memory from "./memory.js";
import * as memoryService from "./memory-service.js";
import { describeImage, fetchModelThinkingEfforts, generateConversationTitle, generateThinkingSummary } from "./ai.js";
import { runChatLoop, type ChatLoopOutcome } from "./chat.js";
import { createQuickOpenHandler } from "./window-toggle.js";
import { restoreKdeGlobalShortcuts } from "./kde-shortcuts.js";

type InvokeArgs = Record<string, unknown> | undefined;

type InvokeHandler = (
  args: InvokeArgs,
  event: Electron.IpcMainInvokeEvent,
  getMainWindow: () => BrowserWindow | null,
) => unknown;

const handlers = new Map<string, InvokeHandler>();

function handle(cmd: string, fn: InvokeHandler): void {
  handlers.set(cmd, fn);
}

// send window qc:event:<name>
export function sendEventTo(window: BrowserWindow | null, name: string, payload?: unknown): void {
  if (window && !window.isDestroyed()) {
    window.webContents.send(`qc:event:${name}`, payload);
  }
}

// ---------------------------------------------------------------------------
// SQLite
// ---------------------------------------------------------------------------

let stopMemoryScheduler: (() => void) | null = null;

export function stopBackgroundSchedulers(): void {
  stopMemoryScheduler?.();
  stopMemoryScheduler = null;
}

handle("db:init", (args, _event, getMainWindow) => {
  dbs.initDatabase();
  const shouldStartScheduler = args?.startMemoryScheduler !== false;
  if (shouldStartScheduler) {
    if (!stopMemoryScheduler) {
      stopMemoryScheduler = memoryService.startMemoryMaintenanceScheduler(() => {
        sendEventTo(getMainWindow(), "memory:updated");
      });
    }
  } else {
    stopBackgroundSchedulers();
  }
  return null;
});
handle("db:maintenance", () => { dbs.runDatabaseMaintenance(); return null; });

handle("db:get_conversations", (args) => dbs.getConversations(Number(args?.limit ?? 100), Number(args?.offset ?? 0)));
handle("db:search_conversations", (args) => dbs.searchConversations(String(args?.query ?? ""), Number(args?.limit ?? 100), Number(args?.offset ?? 0)));
handle("db:get_conversation", (args) => dbs.getConversation(String(args?.id ?? "")));
handle("db:create_conversation", (args) => { dbs.createConversation(args?.conv as dbs.Conversation); return null; });
handle("db:update_conversation", (args) => { dbs.updateConversation(String(args?.id ?? ""), (args?.updates ?? {}) as never); return null; });
handle("db:delete_conversation", (args) => { dbs.deleteConversation(String(args?.id ?? "")); return null; });

handle("db:get_messages", (args) => dbs.getMessages(String(args?.conversationId ?? ""), Number(args?.limit ?? 200), (args?.beforeTimestamp ?? null) as number | null));
handle("db:save_message", (args) => { dbs.saveMessage(args?.msg as dbs.Message); return null; });
handle("db:update_message", (args) => { dbs.updateMessage(String(args?.id ?? ""), (args?.updates ?? {}) as never); return null; });
handle("db:delete_message", (args) => { dbs.deleteMessage(String(args?.id ?? "")); return null; });
handle("db:search_messages", (args) => dbs.searchMessages(String(args?.query ?? ""), (args?.conversationId ?? null) as string | null, Number(args?.limit ?? 50), Number(args?.offset ?? 0)));

handle("db:get_model_configs", () => dbs.getModelConfigs());
handle("db:save_model_config", (args) => { dbs.saveModelConfig(args?.config as dbs.ModelConfig); return null; });
handle("db:update_model_config", (args) => { dbs.updateModelConfig(String(args?.id ?? ""), (args?.updates ?? {}) as never); return null; });
handle("db:delete_model_config", (args) => { dbs.deleteModelConfig(String(args?.id ?? "")); return null; });

handle("db:get_app_setting", (args) => dbs.getAppSetting(String(args?.key ?? "")));
handle("db:set_app_setting", (args) => { dbs.setAppSetting(String(args?.key ?? ""), String(args?.value ?? "")); return null; });

handle("db:get_system_prompts", () => dbs.getSystemPrompts());
handle("db:save_system_prompt", (args) => { dbs.saveSystemPrompt(args?.prompt as dbs.SystemPrompt); return null; });
handle("db:delete_system_prompt", (args) => { dbs.deleteSystemPrompt(String(args?.id ?? "")); return null; });

handle("db:get_thinking_efforts_cache", () => dbs.getThinkingEffortsCache());
handle("db:save_thinking_efforts_cache", (args) => { dbs.saveThinkingEffortsCache(String(args?.modelKey ?? ""), args?.efforts as dbs.ThinkingEfforts); return null; });

handle("db:get_mermaid_svg", (args) => dbs.getMermaidSvgCache(String(args?.cacheKey ?? "")));
handle("db:set_mermaid_svg", (args) => { dbs.setMermaidSvgCache(String(args?.cacheKey ?? ""), String(args?.svg ?? "")); return null; });

// ---------------------------------------------------------------------------
// AI
// ---------------------------------------------------------------------------

const chatAbortControllers = new Map<string, AbortController>();

handle("ai:chat", async (args, event, getMainWindow) => {
  const requestId = String(args?.requestId ?? "");
  const conversationId =
    typeof args?.conversationId === "string" && args.conversationId.trim()
      ? args.conversationId.trim()
      : null;
  const win = targetWindow(event, getMainWindow);
  const abortController = new AbortController();
  chatAbortControllers.set(requestId, abortController);
  const notifyMemoryUpdated = () => sendEventTo(win, "memory:updated");

  if (conversationId) {
    memoryService.markConversationStreaming(conversationId);
    memoryService.notifyConversationMessageStarted(conversationId, notifyMemoryUpdated);
  }

  const memoryContext = memoryService.createChatMemoryContext(conversationId, notifyMemoryUpdated);

  try {
    const outcome: ChatLoopOutcome = await runChatLoop(
      {
        model: args?.model as never,
        messages: (args?.messages ?? []) as never,
        thinkingLevel: (args?.thinkingLevel ?? null) as string | null,
        signal: abortController.signal,
        memoryContext,
      },
      (streamEvent) => {
        sendEventTo(win, "ai:stream", { requestId, ...streamEvent });
      },
    );
    return outcome;
  } finally {
    if (conversationId) {
      memoryService.unmarkConversationStreaming(conversationId);
    }
    chatAbortControllers.delete(requestId);
  }
});

handle("ai:abort", (args) => {
  chatAbortControllers.get(String(args?.requestId ?? ""))?.abort();
  return null;
});

handle("ai:generate_title", (args) => {
  return generateConversationTitle((args?.messages ?? []) as never, args?.model as never);
});

handle("ai:generate_thinking_summary", (args) => {
  return generateThinkingSummary(String(args?.reasoning ?? ""), args?.model as never);
});

handle("ai:describe_image", (args) => {
  return describeImage(String(args?.imageDataUrl ?? ""), args?.model as never);
});

handle("ai:thinking_efforts", (args) => {
  return fetchModelThinkingEfforts(args?.model as never);
});

// ---------------------------------------------------------------------------
// Window control
// ---------------------------------------------------------------------------

function targetWindow(event: Electron.IpcMainInvokeEvent, getMainWindow: () => BrowserWindow | null): BrowserWindow | null {
  return BrowserWindow.fromWebContents(event.sender) ?? getMainWindow();
}

handle("window:minimize", (_args, event, getMainWindow) => {
  targetWindow(event, getMainWindow)?.minimize();
  return null;
});

handle("window:maximize", (_args, event, getMainWindow) => {
  targetWindow(event, getMainWindow)?.maximize();
  return null;
});

handle("window:unmaximize", (_args, event, getMainWindow) => {
  targetWindow(event, getMainWindow)?.unmaximize();
  return null;
});

handle("window:toggle-maximize", (_args, event, getMainWindow) => {
  const win = targetWindow(event, getMainWindow);
  if (win) {
    if (win.isMaximized()) win.unmaximize();
    else win.maximize();
  }
  return null;
});

handle("window:close", (_args, event, getMainWindow) => {
  targetWindow(event, getMainWindow)?.close();
  return null;
});

handle("window:hide", (_args, event, getMainWindow) => {
  targetWindow(event, getMainWindow)?.hide();
  return null;
});

handle("window:show", (_args, event, getMainWindow) => {
  const win = targetWindow(event, getMainWindow);
  if (win) {
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  }
  return null;
});

handle("window:focus", (_args, event, getMainWindow) => {
  targetWindow(event, getMainWindow)?.focus();
  return null;
});

handle("window:is-maximized", (_args, event, getMainWindow) => {
  return targetWindow(event, getMainWindow)?.isMaximized() ?? false;
});

handle("window:is-visible", (_args, event, getMainWindow) => {
  return targetWindow(event, getMainWindow)?.isVisible() ?? false;
});

// ---------------------------------------------------------------------------
// Clipborad
// ---------------------------------------------------------------------------
handle("clipboard:read-image", async () => {
  const items = await clipboard.read();
  for (const item of items) {
    const imageType = item.types.find((t) => t.startsWith("image/"));
    if (!imageType) continue;
    const blob = (await item.getType(imageType)) as Blob;
    const buffer = Buffer.from(await blob.arrayBuffer());
    return buffer.toString("base64");
  }
  return null;
});

handle("opener:open", (args) => {
  return shell.openExternal(String(args?.url ?? ""));
});

handle("opener:open-path", (args) => {
  return shell.openPath(String(args?.path ?? ""));
});

// ---------------------------------------------------------------------------
// Global shortcut
// ---------------------------------------------------------------------------

handle("shortcut:register", async (args, _event, getMainWindow) => {
  const accelerator = String(args?.accelerator ?? "");
  globalShortcut.unregister(accelerator);
  const ok = globalShortcut.register(accelerator, createQuickOpenHandler(getMainWindow));
  if (!ok) {
    throw new Error(`无法注册全局快捷键: ${accelerator}`);
  }
  if (process.platform === "linux") {
    try {
      await restoreKdeGlobalShortcuts({
        pid: process.pid,
        isRegistered: (key) => globalShortcut.isRegistered(key),
      });
    } catch (error) {
      globalShortcut.unregister(accelerator);
      throw error;
    }
  }
  return null;
});

handle("shortcut:unregister", (args) => {
  globalShortcut.unregister(String(args?.accelerator ?? ""));
  return null;
});

handle("shortcut:unregister-all", () => {
  globalShortcut.unregisterAll();
  return null;
});

// ---------------------------------------------------------------------------
// fetch_url / search_web / parse_document
// ---------------------------------------------------------------------------

handle("fetch_url", (args) => {
  return fetchUrl(String(args?.url ?? ""));
});

handle("search_web", (args) => {
  return searchWeb(String(args?.query ?? ""));
});

handle("parse_document", (args) => {
  return parseDocument(String(args?.data ?? ""), String(args?.ext ?? ""));
});

// ---------------------------------------------------------------------------
// skills
// ---------------------------------------------------------------------------

handle("list_skills", () => {
  return skills.listSkills();
});

handle("read_skill", (args) => {
  return skills.readSkill(String(args?.id ?? ""));
});

handle("create_skill", (args) => {
  return skills.createSkill(
    String(args?.name ?? ""),
    String(args?.description ?? ""),
    String(args?.content ?? ""),
    Boolean(args?.disableModelInvocation),
  );
});

handle("delete_skill", (args) => {
  return skills.deleteSkill(String(args?.id ?? ""));
});

handle("import_external_skills", () => {
  return skills.importExternalSkills();
});

handle("ensure_builtin_skill", () => {
  return skills.ensureBuiltinSkill();
});

// ---------------------------------------------------------------------------
// memory
// ---------------------------------------------------------------------------

handle("memory:get_overview", () => {
  return memory.getMemoryOverview();
});

handle("memory:read_topic", (args) => {
  return memory.readMemoryTopic(String(args?.id ?? ""));
});

handle("memory:save_global", async (args, event, getMainWindow) => {
  const win = targetWindow(event, getMainWindow);
  const saved = await memoryService.enqueueMemoryJob(() =>
    memory.writeGlobalMemory(String(args?.content ?? ""))
  );
  sendEventTo(win, "memory:updated");
  return saved;
});

handle("memory:save_topic", async (args, event, getMainWindow) => {
  const win = targetWindow(event, getMainWindow);
  const saved = await memoryService.enqueueMemoryJob(() =>
    memory.saveMemoryTopic({
      id: typeof args?.id === "string" && args.id.trim() ? args.id.trim() : undefined,
      name: String(args?.name ?? ""),
      description: String(args?.description ?? ""),
      content: String(args?.content ?? ""),
    })
  );
  sendEventTo(win, "memory:updated");
  return saved;
});

handle("memory:delete_topic", async (args, event, getMainWindow) => {
  const win = targetWindow(event, getMainWindow);
  const deleted = await memoryService.enqueueMemoryJob(() =>
    memory.deleteMemoryTopic(String(args?.id ?? ""))
  );
  sendEventTo(win, "memory:updated");
  return deleted;
});

handle("memory:promote_short_term", async (args, event, getMainWindow) => {
  const win = targetWindow(event, getMainWindow);
  const topicId = String(args?.topicId ?? "").trim();
  const itemId = String(args?.itemId ?? "").trim();
  const updated = await memoryService.promoteShortTermMemoryItem(topicId, itemId);
  sendEventTo(win, "memory:updated");
  return updated;
});

handle("memory:delete_short_term", async (args, event, getMainWindow) => {
  const win = targetWindow(event, getMainWindow);
  const topicId = String(args?.topicId ?? "").trim();
  const itemId = String(args?.itemId ?? "").trim();
  const updated = await memoryService.deleteShortTermMemoryItem(topicId, itemId);
  sendEventTo(win, "memory:updated");
  return updated;
});

handle("memory:get_settings", () => {
  return memoryService.getMemorySettings();
});

handle("memory:set_enabled", (args) => {
  memoryService.setMemoryEnabled(Boolean(args?.enabled));
  return memoryService.getMemorySettings();
});

handle("memory:set_model_id", (args) => {
  const modelId =
    typeof args?.modelId === "string" && args.modelId.trim()
      ? args.modelId.trim()
      : null;
  memoryService.setMemoryModelId(modelId);
  return memoryService.getMemorySettings();
});

handle("memory:run_maintenance", (_args, event, getMainWindow) => {
  const win = targetWindow(event, getMainWindow);
  return memoryService.runMemoryMaintenanceTask({
    force: true,
    onUpdated: () => sendEventTo(win, "memory:updated"),
  });
});

handle("memory:open_dir", async () => {
  await memory.ensureMemoryDirs();
  return shell.openPath(memory.memoryRoot());
});

handle("memory:notify_turn_completed", (args, event, getMainWindow) => {
  const win = targetWindow(event, getMainWindow);
  const conversationId = typeof args?.conversationId === "string" ? args.conversationId.trim() : "";
  if (conversationId) {
    memoryService.notifyConversationTurnCompleted(conversationId, () => {
      sendEventTo(win, "memory:updated");
    });
  }
  return null;
});

// ---------------------------------------------------------------------------
// Cloud migration export (local SQLite + ~/.chat/memory + ~/.chat/skills)
// ---------------------------------------------------------------------------

handle("cloud:export_local_bundle", async () => {
  const dbExport = dbs.exportAllForCloudMigration();
  const [globalMem, topicMetas, skillMetas] = await Promise.all([
    memory.readGlobalMemory(),
    memory.listMemoryTopics(),
    skills.listSkills(),
  ]);

  const memoryTopics = (
    await Promise.all(topicMetas.map((meta) => memory.readMemoryTopic(meta.id)))
  ).filter((t): t is memory.MemoryTopic => t !== null);

  const exportedSkills: Array<{
    id: string;
    name: string;
    description: string;
    content: string;
    disable_model_invocation: boolean;
    source: string;
  }> = [];
  for (const meta of skillMetas) {
    try {
      const content = await skills.readSkill(meta.id);
      exportedSkills.push({
        id: meta.id,
        name: meta.name,
        description: meta.description,
        content,
        disable_model_invocation: meta.disable_model_invocation,
        source: meta.source,
      });
    } catch {
      // 跳过单个损坏或不可读 Skill
    }
  }

  return {
    ...dbExport,
    memoryGlobal: {
      content: globalMem.content,
      updated_at: globalMem.updated_at,
    },
    memoryTopics,
    skills: exportedSkills,
  };
});

// ---------------------------------------------------------------------------
// Register Entry
// ---------------------------------------------------------------------------

export function registerIpcHandlers(getMainWindow: () => BrowserWindow | null): void {
  ipcMain.handle("qc:invoke", async (event, cmd: string, args: InvokeArgs) => {
    const fn = handlers.get(cmd);
    if (!fn) {
      throw new Error(`unknown command: ${cmd}`);
    }
    return fn(args, event, getMainWindow);
  });

  ipcMain.on("qc:client-settings:get-all", (event) => {
    try {
      event.returnValue = clientSettings.getAllClientSettings();
    } catch (error) {
      console.error("[client-settings] 读取客户端配置失败:", error);
      event.returnValue = {};
    }
  });

  ipcMain.on("qc:client-settings:set", (event, key: unknown, value: unknown) => {
    try {
      clientSettings.setClientSetting(String(key ?? ""), String(value ?? ""));
      event.returnValue = true;
    } catch (error) {
      console.error("[client-settings] 写入客户端配置失败:", error);
      event.returnValue = false;
    }
  });

  ipcMain.on("qc:client-settings:remove", (event, key: unknown) => {
    try {
      clientSettings.removeClientSetting(String(key ?? ""));
      event.returnValue = true;
    } catch (error) {
      console.error("[client-settings] 删除客户端配置失败:", error);
      event.returnValue = false;
    }
  });
}
