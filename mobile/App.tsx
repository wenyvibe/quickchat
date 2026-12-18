import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, AppState, BackHandler, Keyboard, StyleSheet, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import {
  Camera,
  Copy,
  FileText,
  Image as ImageIcon,
  Pencil,
  Pin,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react-native';
import { KeyboardInsetProvider } from './src/hooks/useKeyboardInset';
import { ThemeProvider, useAppTheme } from './src/theme/ThemeContext';
import {
  deleteConversationApi,
  deleteMessageApi,
  deleteModelApi,
  deleteSystemPromptApi,
  fetchConversation,
  fetchConversations,
  fetchMemorySettings,
  fetchMessages,
  fetchModels,
  fetchRemoteThinkingEfforts,
  fetchSkills,
  fetchSyncState,
  fetchSystemPrompts,
  fetchThinkingEffortsCache,
  patchMemorySettings,
  saveModelApi,
  saveSystemPromptApi,
  saveThinkingEffortsCache,
  searchConversationsApi,
  setActiveCloudConfig,
  streamConversationRun,
  updateConversationApi,
  updateModelApi,
  type StreamHandle,
} from './src/services/cloud';
import {
  loadCloudConfig,
  loadVisionModelId,
  saveCloudConfig,
  saveVisionModelId,
} from './src/services/storage';
import { pickFileAttachment, pickImageAttachment } from './src/services/attachments';
import {
  effortLabel,
  formatToolActivityLabel,
  isOpenRouterModel,
  resolveModelThinkingEfforts,
  resolveThinkingLevel,
  thinkingEffortsKey,
} from './src/utils/thinking';
import { createUuid } from './src/utils/uuid';
import {
  SYNC_POLL_INTERVAL_MS,
  diffSyncRevisions,
  findRemovedConversationIds,
  mergeConversationSummaries,
  mergeRemoteMessages,
  type SyncRevisions,
} from './src/utils/syncMerge';
import { createStreamWatchdog } from './src/utils/streamWatchdog';

const STALL_ACTIVITY_LABEL = '响应较慢，仍在等待模型输出…';
import { DrawerShell } from './src/components/DrawerShell';
import { DrawerPanel } from './src/components/DrawerPanel';
import {
  ContextMenu,
  type ContextMenuAnchor,
  type ContextMenuOption,
} from './src/components/ContextMenu';
import {
  DropdownOptionList,
  DropdownPanel,
  type DropdownOption,
} from './src/components/DropdownPanel';
import { SystemPromptPanel } from './src/components/SystemPromptPanel';
import { ImageLightbox } from './src/components/ImageLightbox';
import { RenameModal } from './src/components/RenameModal';
import { Toast, type ToastMessage } from './src/components/Toast';
import type { PendingImageItem } from './src/components/ChatInputBar';
import { ChatScreen } from './src/screens/ChatScreen';
import { SetupScreen } from './src/screens/SetupScreen';
import { SettingsScreen } from './src/screens/SettingsScreen';
import { ModelsScreen } from './src/screens/ModelsScreen';
import { MemoryScreen } from './src/screens/MemoryScreen';
import { SkillsScreen } from './src/screens/SkillsScreen';
import type {
  AppScreen,
  CloudConfig,
  Conversation,
  ConversationSummary,
  FileAttachment,
  Message,
  ModelConfig,
  SkillMeta,
  SystemPrompt,
  ThinkingEfforts,
  UUID,
} from './src/types';

type MainPage = 'chat' | 'skills' | 'memory' | 'models';

type ChatPopover =
  | null
  | { kind: 'model' }
  | { kind: 'thinking' }
  | { kind: 'chatMore' }
  | { kind: 'systemPrompt' }
  | { kind: 'attach' };

function sortConversations(list: ConversationSummary[]): ConversationSummary[] {
  return [...list].sort((a, b) => {
    if ((b.pinned ?? 0) !== (a.pinned ?? 0)) {
      return (b.pinned ?? 0) - (a.pinned ?? 0);
    }
    return b.last_message_at - a.last_message_at;
  });
}

function QuickChatApp() {
  const { theme } = useAppTheme();
  const insets = useSafeAreaInsets();

  // Bootstrap & cloud config
  const [booting, setBooting] = useState(true);
  const [cloudConfig, setCloudConfig] = useState<CloudConfig>({ baseUrl: '', authToken: '' });

  // Navigation & overlay state
  const [screen, setScreen] = useState<AppScreen>('chat');
  const [lastMainScreen, setLastMainScreen] = useState<MainPage>('chat');
  const [inSubView, setInSubView] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerSearchMode, setDrawerSearchMode] = useState(false);
  const [composerHeight, setComposerHeight] = useState(Math.max(insets.bottom, 10) + 74);
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const [lightboxUri, setLightboxUri] = useState<string | null>(null);

  // Domain state
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<ConversationSummary[]>([]);
  const [searchResultsQuery, setSearchResultsQuery] = useState('');
  const [isLoadingConversations, setIsLoadingConversations] = useState(false);
  const [isSearching, setIsSearching] = useState(false);

  const [activeConversation, setActiveConversation] = useState<Conversation | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [isLoadingMessages, setIsLoadingMessages] = useState(false);

  const [models, setModels] = useState<ModelConfig[]>([]);
  const [activeModelId, setActiveModelId] = useState<UUID>('');
  const [visionModelId, setVisionModelId] = useState<string | null>(null);
  const [memoryModelId, setMemoryModelId] = useState<string | null>(null);
  const [systemPrompts, setSystemPrompts] = useState<SystemPrompt[]>([]);
  const [skills, setSkills] = useState<SkillMeta[]>([]);
  const [thinkingEffortsCache, setThinkingEffortsCache] = useState<Record<string, ThinkingEfforts>>({});
  const [activeThinkingLevel, setActiveThinkingLevel] = useState<string | null>(null);

  // Composer attachment state
  const [pendingImages, setPendingImages] = useState<PendingImageItem[]>([]);
  const [pendingFiles, setPendingFiles] = useState<FileAttachment[]>([]);
  const [isUploading, setIsUploading] = useState(false);

  // Streaming state
  const [isSending, setIsSending] = useState(false);
  const streamRef = useRef<StreamHandle | null>(null);
  // 用户主动停止 / 切换会话中断的流（不算失败，不撤回）
  const userAbortedStreamsRef = useRef(new WeakSet<StreamHandle>());
  const activeConversationIdRef = useRef<UUID | null>(null);
  // 发送失败撤回后待回填输入框的文本（图片 / 附件直接恢复到 pending 列表）
  const [composerRestore, setComposerRestore] = useState<{ id: number; text: string } | null>(null);
  // 多端同步状态
  const syncRevisionsRef = useRef<SyncRevisions | null>(null);
  const lastServerConversationIdsRef = useRef<Set<string> | null>(null);
  const syncInFlightRef = useRef(false);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const modelsRef = useRef<ModelConfig[]>([]);
  modelsRef.current = models;

  // Anchored chat popovers (top bar & composer) vs contextual long-press sheet
  const [chatPopover, setChatPopover] = useState<ChatPopover>(null);
  const [contextSheet, setContextSheet] = useState<
    | null
    | { kind: 'convMenu'; conv: ConversationSummary; anchor: ContextMenuAnchor | null }
    | { kind: 'msgMenu'; message: Message; anchor: ContextMenuAnchor | null }
  >(null);
  const [renameTarget, setRenameTarget] = useState<{ id: UUID; title: string } | null>(null);

  const notify = useCallback((text: string, kind: 'info' | 'error' | 'success' = 'info') => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    setToast({ id: Date.now(), text, kind });
    toastTimerRef.current = setTimeout(() => setToast(null), 2600);
  }, []);

  useEffect(() => {
    activeConversationIdRef.current = activeConversation?.id ?? null;
  }, [activeConversation?.id]);

  const handleDrawerOpenChange = useCallback((open: boolean) => {
    setDrawerOpen(open);
    if (!open) {
      Keyboard.dismiss();
      setDrawerSearchMode(false);
      setSearchQuery('');
    }
  }, []);

  const switchMainPage = useCallback((next: MainPage) => {
    Keyboard.dismiss();
    setChatPopover(null);
    setInSubView(false);
    setDrawerSearchMode(false);
    setSearchQuery('');
    setDrawerOpen(false);
    setLastMainScreen(next);
    setScreen(next);
  }, []);

  const openSettings = useCallback(() => {
    Keyboard.dismiss();
    setChatPopover(null);
    setDrawerSearchMode(false);
    setSearchQuery('');
    setDrawerOpen(false);
    setScreen('settings');
  }, []);

  const startNewDraftConversation = useCallback((modelList?: ModelConfig[]) => {
    const list = modelList ?? modelsRef.current;
    const def = list.find((m) => m.is_default) ?? list[0];
    const now = Date.now();
    const draft: Conversation = {
      id: createUuid(),
      title: 'New Chat',
      model_id: def?.id ?? '',
      system_prompt: null,
      thinking_level: def?.thinking_level ?? null,
      last_viewed_message_id: null,
      created_at: now,
      updated_at: now,
      pinned: 0,
    };
    setActiveConversation(draft);
    setActiveModelId(draft.model_id);
    setActiveThinkingLevel(draft.thinking_level);
    setMessages([]);
    setPendingImages([]);
    setPendingFiles([]);
    setIsLoadingMessages(false);
  }, []);

  const loadAllCloudData = useCallback(async () => {
    setIsLoadingConversations(true);
    try {
      const [convs, mods, prompts, effortsCache, memSettings, skillList] = await Promise.all([
        fetchConversations(100, 0),
        fetchModels(),
        fetchSystemPrompts(),
        fetchThinkingEffortsCache().catch(() => ({})),
        fetchMemorySettings().catch(() => ({ enabled: true, modelId: null, lastMaintenanceAt: null })),
        fetchSkills().catch(() => []),
      ]);
      setConversations(sortConversations(convs));
      setModels(mods);
      modelsRef.current = mods;
      setSystemPrompts(prompts);
      setThinkingEffortsCache(effortsCache);
      setMemoryModelId(memSettings.modelId);
      setSkills(skillList);
      startNewDraftConversation(mods);
    } catch (e) {
      notify(e instanceof Error ? e.message : String(e), 'error');
    } finally {
      setIsLoadingConversations(false);
    }
  }, [notify, startNewDraftConversation]);

  // Initial load from AsyncStorage
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [cfg, savedVision] = await Promise.all([loadCloudConfig(), loadVisionModelId()]);
        if (cancelled) return;
        setCloudConfig(cfg);
        setActiveCloudConfig(cfg);
        setVisionModelId(savedVision);
        if (cfg.baseUrl && cfg.authToken) {
          await loadAllCloudData();
        }
      } finally {
        if (!cancelled) setBooting(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [loadAllCloudData]);

  // Android hardware back handling
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (lightboxUri) {
        setLightboxUri(null);
        return true;
      }
      if (renameTarget) {
        Keyboard.dismiss();
        setRenameTarget(null);
        return true;
      }
      if (chatPopover) {
        setChatPopover(null);
        return true;
      }
      if (contextSheet) {
        setContextSheet(null);
        return true;
      }
      if (screen === 'settings') {
        setScreen(lastMainScreen);
        return true;
      }
      if (drawerSearchMode) {
        Keyboard.dismiss();
        setSearchQuery('');
        setDrawerSearchMode(false);
        return true;
      }
      if (drawerOpen) {
        handleDrawerOpenChange(false);
        return true;
      }
      if (screen !== 'chat' && !inSubView) {
        switchMainPage('chat');
        return true;
      }
      return false;
    });
    return () => sub.remove();
  }, [
    lightboxUri,
    renameTarget,
    chatPopover,
    contextSheet,
    screen,
    lastMainScreen,
    drawerSearchMode,
    drawerOpen,
    handleDrawerOpenChange,
    inSubView,
    switchMainPage,
  ]);

  // Debounced conversation full-text search
  useEffect(() => {
    const q = searchQuery.trim();
    if (!q) {
      setSearchResults([]);
      setSearchResultsQuery('');
      setIsSearching(false);
      return;
    }
    let cancelled = false;
    setIsSearching(true);
    const timer = setTimeout(() => {
      searchConversationsApi(q, 100, 0)
        .then((res) => {
          if (!cancelled) {
            setSearchResults(res);
            setSearchResultsQuery(q);
          }
        })
        .catch(() => {
          if (!cancelled) {
            setSearchResults([]);
            setSearchResultsQuery(q);
          }
        })
        .finally(() => {
          if (!cancelled) setIsSearching(false);
        });
    }, 220);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [searchQuery]);

  // Lazy-fetch OpenRouter thinking efforts metadata when switching to an uncached model
  const activeModel = useMemo(
    () => models.find((m) => m.id === activeModelId) ?? models.find((m) => m.is_default) ?? models[0],
    [models, activeModelId],
  );

  useEffect(() => {
    if (!activeModel || !isOpenRouterModel(activeModel)) return;
    const key = thinkingEffortsKey(activeModel);
    if (thinkingEffortsCache[key] !== undefined) return;
    let cancelled = false;
    fetchRemoteThinkingEfforts(activeModel.id)
      .then((efforts) => {
        if (cancelled || !efforts) return;
        setThinkingEffortsCache((prev) => ({ ...prev, [key]: efforts }));
        void saveThinkingEffortsCache(key, efforts).catch(() => {});
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [activeModel, thinkingEffortsCache]);

  const resolvedThinking = useMemo(
    () => resolveModelThinkingEfforts(activeModel, thinkingEffortsCache),
    [activeModel, thinkingEffortsCache],
  );

  const effectiveThinkingLevel = resolveThinkingLevel(resolvedThinking, activeThinkingLevel);

  // Handlers
  const handleSaveCloud = useCallback(
    async (next: CloudConfig) => {
      const saved = await saveCloudConfig(next);
      setCloudConfig(saved);
      setActiveCloudConfig(saved);
      await loadAllCloudData();
    },
    [loadAllCloudData],
  );

  const handleSelectConversation = useCallback(
    async (id: UUID) => {
      if (streamRef.current) {
        userAbortedStreamsRef.current.add(streamRef.current);
        streamRef.current.abort();
        streamRef.current = null;
        setIsSending(false);
      }
      switchMainPage('chat');
      setIsLoadingMessages(true);
      setMessages([]);
      try {
        const [conv, msgs] = await Promise.all([fetchConversation(id), fetchMessages(id, 120)]);
        if (conv) {
          setActiveConversation(conv);
          const modelExists = modelsRef.current.some((m) => m.id === conv.model_id);
          const fallback = modelsRef.current.find((m) => m.is_default) ?? modelsRef.current[0];
          setActiveModelId(modelExists ? conv.model_id : (fallback?.id ?? ''));
          setActiveThinkingLevel(conv.thinking_level);
        }
        setMessages(msgs);
      } catch (e) {
        notify(e instanceof Error ? e.message : String(e), 'error');
      } finally {
        setIsLoadingMessages(false);
      }
    },
    [notify, switchMainPage],
  );

  const handleNewChat = useCallback(() => {
    if (streamRef.current) {
      userAbortedStreamsRef.current.add(streamRef.current);
      streamRef.current.abort();
      streamRef.current = null;
      setIsSending(false);
    }
    switchMainPage('chat');
    startNewDraftConversation();
  }, [startNewDraftConversation, switchMainPage]);

  const handleModelSelect = useCallback(
    async (modelId: UUID) => {
      setActiveModelId(modelId);
      const selected = modelsRef.current.find((m) => m.id === modelId);
      const nextThinking = selected?.thinking_level ?? null;
      setActiveThinkingLevel(nextThinking);
      if (activeConversation) {
        setActiveConversation((prev) =>
          prev ? { ...prev, model_id: modelId, thinking_level: nextThinking } : prev,
        );
        if (conversations.some((c) => c.id === activeConversation.id)) {
          void updateConversationApi(activeConversation.id, {
            model_id: modelId,
            thinking_level: nextThinking,
          }).catch(() => {});
        }
      }
    },
    [activeConversation, conversations],
  );

  const handleThinkingSelect = useCallback(
    async (level: string | null) => {
      setActiveThinkingLevel(level);
      if (activeConversation) {
        setActiveConversation((prev) => (prev ? { ...prev, thinking_level: level } : prev));
        if (conversations.some((c) => c.id === activeConversation.id)) {
          void updateConversationApi(activeConversation.id, { thinking_level: level }).catch(
            () => {},
          );
        }
      }
      if (activeModelId) {
        setModels(prev => prev.map(m => m.id === activeModelId ? { ...m, thinking_level: level } : m));
        void updateModelApi(activeModelId, { thinking_level: level }).catch(() => {});
      }
    },
    [activeConversation, activeModelId, conversations],
  );

  const handleSendMessage = useCallback(
    async (finalContent: string, rawText: string) => {
      if (!activeConversation) return;
      if (!activeModel) {
        notify('请先添加模型', 'error');
        switchMainPage('models');
        return;
      }

      const convId = activeConversation.id;
      const wasSaved = conversations.some((c) => c.id === convId);
      // 失败撤回时需要原样放回输入框的图片 / 附件
      const sentImages = pendingImages;
      const sentFiles = pendingFiles;
      const now = Date.now();
      const userMsgId = createUuid();
      const assistantMsgId = createUuid();

      const optimisticUser: Message = {
        id: userMsgId,
        conversation_id: convId,
        role: 'user',
        content: finalContent,
        status: 'completed',
        token_count: null,
        input_tokens: null,
        output_tokens: null,
        model_id: null,
        created_at: now,
        updated_at: now,
      };

      const optimisticAssistant: Message = {
        id: assistantMsgId,
        conversation_id: convId,
        role: 'assistant',
        content: '',
        reasoning_content: null,
        thinking_ms: null,
        thinking_summary: null,
        status: 'streaming',
        token_count: null,
        input_tokens: null,
        output_tokens: null,
        model_id: activeModel.id,
        created_at: now + 1,
        updated_at: now + 1,
        activity: { kind: 'thinking', label: '正在思考中' },
      };

      setComposerRestore(null);
      setPendingImages([]);
      setPendingFiles([]);
      setMessages((prev) => [...prev, optimisticUser, optimisticAssistant]);
      setIsSending(true);

      let latestText = '';
      let latestReasoning = '';
      let latestActivity: Message['activity'] = { kind: 'thinking', label: '正在思考中' };
      let flushTimer: ReturnType<typeof setTimeout> | null = null;
      let dirty = false;
      let receivedDone = false;
      let failureReason: string | null = null;
      let timedOut = false;
      let handle: StreamHandle | null = null;

      const applyStreamState = () => {
        flushTimer = null;
        if (!dirty) return;
        dirty = false;
        const textSnapshot = latestText;
        const reasoningSnapshot = latestReasoning;
        const activitySnapshot = latestActivity;
        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantMsgId
              ? {
                  ...m,
                  content: textSnapshot,
                  reasoning_content: reasoningSnapshot || null,
                  activity: activitySnapshot,
                  status: 'streaming',
                }
              : m,
          ),
        );
      };

      const scheduleFlush = () => {
        dirty = true;
        if (!flushTimer) {
          flushTimer = setTimeout(applyStreamState, 70);
        }
      };

      // 超时看门狗：20s 无任何流事件 → 思考区提示「响应较慢」；模型阶段 60s / 工具阶段 120s
      // 无事件 → 中断请求并按失败处理（撤回 + 回填输入框），与桌面端一致
      const watchdog = createStreamWatchdog({
        onStall: () => {
          if (latestText.trim()) return;
          latestActivity = { kind: 'thinking', label: STALL_ACTIVITY_LABEL };
          scheduleFlush();
        },
        onTimeout: () => {
          timedOut = true;
          handle?.abort();
        },
      });
      const noteStreamActivity = (phase: 'model' | 'tool' = 'model') => {
        const wasStalled = watchdog.touch(phase);
        if (wasStalled && latestActivity?.label === STALL_ACTIVITY_LABEL) {
          latestActivity = { kind: 'thinking', label: '正在思考中' };
          scheduleFlush();
        }
      };

      const retractFailedTurn = async (title: string, reason: string) => {
        dirty = false;
        if (flushTimer) {
          clearTimeout(flushTimer);
          flushTimer = null;
        }
        setMessages((prev) => prev.filter((m) => m.id !== userMsgId && m.id !== assistantMsgId));
        // 删除会在服务端留下墓碑：即使回合仍在后台运行，也不会再把这两条消息写回
        await Promise.allSettled([deleteMessageApi(assistantMsgId), deleteMessageApi(userMsgId)]);
        if (!wasSaved) {
          await deleteConversationApi(convId).catch(() => {});
        }
        fetchConversations(100, 0)
          .then((list) => setConversations(sortConversations(list)))
          .catch(() => {});
        if (activeConversationIdRef.current === convId) {
          setPendingImages((prev) => [...sentImages, ...prev]);
          setPendingFiles((prev) => [...sentFiles, ...prev]);
          setComposerRestore({ id: Date.now(), text: rawText });
        }
        notify(`${title}：${reason}`, 'error');
      };

      handle = streamConversationRun(
        convId,
        {
          content: finalContent,
          modelId: activeModel.id,
          thinkingLevel: effectiveThinkingLevel,
          systemPrompt: activeConversation.system_prompt,
          userMessageId: userMsgId,
          assistantMessageId: assistantMsgId,
          visionModelId,
        },
        (evt) => {
          if (evt.type === 'meta') {
            noteStreamActivity();
          } else if (evt.type === 'reasoning') {
            noteStreamActivity();
            latestReasoning = evt.accumulated;
            if (latestActivity?.kind !== 'tool') {
              latestActivity = { kind: 'thinking', label: '正在思考中' };
            }
            scheduleFlush();
          } else if (evt.type === 'text') {
            noteStreamActivity();
            latestText = evt.accumulated;
            // 工具调用前流出的过渡前言被服务端重置清空时，保留当前活动状态
            if (evt.delta || evt.accumulated.trim()) {
              latestActivity = null;
            }
            scheduleFlush();
          } else if (evt.type === 'tool_start') {
            noteStreamActivity('tool');
            latestActivity = { kind: 'tool', label: formatToolActivityLabel(evt.names) };
            scheduleFlush();
          } else if (evt.type === 'round_reset') {
            noteStreamActivity();
            latestActivity = { kind: 'thinking', label: '正在思考中' };
            scheduleFlush();
          } else if (evt.type === 'title') {
            setActiveConversation((prev) =>
              prev && prev.id === convId ? { ...prev, title: evt.title } : prev,
            );
            setConversations((prev) =>
              prev.map((c) => (c.id === convId ? { ...c, title: evt.title } : c)),
            );
          } else if (evt.type === 'thinking_summary') {
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantMsgId ? { ...m, thinking_summary: evt.summary } : m,
              ),
            );
          } else if (evt.type === 'done') {
            watchdog.stop();
            receivedDone = true;
            dirty = false;
            if (flushTimer) {
              clearTimeout(flushTimer);
              flushTimer = null;
            }
            if (!evt.outcome.ok && evt.outcome.errorCode !== 'aborted') {
              // 空回复 / 上游错误：交给下方统一撤回
              failureReason = evt.outcome.errorMessage || '模型未返回有效回复';
              return;
            }
            const finalMsg: Message = {
              ...evt.message,
              activity: null,
            };
            setMessages((prev) => prev.map((m) => (m.id === assistantMsgId ? finalMsg : m)));
            setIsSending(false);
          } else if (evt.type === 'error') {
            watchdog.stop();
            failureReason = evt.errorMessage || '服务端回合失败';
          }
        },
      );

      const activeHandle = handle;
      streamRef.current = activeHandle;
      watchdog.touch();

      try {
        await activeHandle.promise;
      } catch (err) {
        if (!receivedDone && !failureReason) {
          failureReason = err instanceof Error ? err.message : String(err);
        }
      } finally {
        watchdog.stop();
        if (flushTimer) clearTimeout(flushTimer);
      }

      const userAborted = userAbortedStreamsRef.current.has(activeHandle);
      if (timedOut) {
        await retractFailedTurn('AI 响应超时', '模型长时间没有任何输出，已撤回这条消息，内容已放回输入框');
      } else if (!userAborted && (failureReason || !receivedDone)) {
        await retractFailedTurn(
          'AI 回复失败',
          `${failureReason ?? '连接提前结束，未收到完整回复'}（消息已撤回并放回输入框）`,
        );
      } else if (receivedDone) {
        fetchConversations(100, 0)
          .then((list) => setConversations(sortConversations(list)))
          .catch(() => {});
      }

      if (streamRef.current === activeHandle) {
        streamRef.current = null;
        setIsSending(false);
      }
    },
    [
      activeConversation,
      activeModel,
      effectiveThinkingLevel,
      conversations,
      notify,
      pendingFiles,
      pendingImages,
      switchMainPage,
      visionModelId,
    ],
  );

  const handleStopGeneration = useCallback(() => {
    if (streamRef.current) {
      userAbortedStreamsRef.current.add(streamRef.current);
      streamRef.current.abort();
      streamRef.current = null;
    }
    setIsSending(false);
    setMessages((prev) =>
      prev.map((m) => (m.status === 'streaming' ? { ...m, status: 'completed', activity: null } : m)),
    );
  }, []);

  const handleDeleteMessage = useCallback(
    async (msgId: UUID) => {
      try {
        await deleteMessageApi(msgId);
        setMessages((prev) => prev.filter((m) => m.id !== msgId));
      } catch (e) {
        notify(e instanceof Error ? e.message : String(e), 'error');
      }
    },
    [notify],
  );

  const handleDeleteConversation = useCallback(
    (id: UUID) => {
      Alert.alert('删除对话', '确定删除该历史会话？', [
        { text: '取消', style: 'cancel' },
        {
          text: '删除',
          style: 'destructive',
          onPress: async () => {
            try {
              await deleteConversationApi(id);
              const next = conversations.filter((c) => c.id !== id);
              setConversations(next);
              if (activeConversation?.id === id) {
                startNewDraftConversation();
              }
              notify('已删除', 'success');
            } catch (e) {
              notify(e instanceof Error ? e.message : String(e), 'error');
            }
          },
        },
      ]);
    },
    [activeConversation?.id, conversations, notify, startNewDraftConversation],
  );

  const handlePinConversation = useCallback(
    async (conv: { id: UUID; pinned?: number | null }) => {
      const nextPinned = conv.pinned ? 0 : 1;
      try {
        await updateConversationApi(conv.id, { pinned: nextPinned });
        setConversations((prev) =>
          sortConversations(prev.map((c) => (c.id === conv.id ? { ...c, pinned: nextPinned } : c))),
        );
        if (activeConversation?.id === conv.id) {
          setActiveConversation((prev) => (prev ? { ...prev, pinned: nextPinned } : prev));
        }
      } catch (e) {
        notify(e instanceof Error ? e.message : String(e), 'error');
      }
    },
    [activeConversation?.id, notify],
  );

  const handleRenameConversation = useCallback(
    async (id: UUID, nextTitle: string) => {
      try {
        await updateConversationApi(id, { title: nextTitle });
        setConversations((prev) =>
          prev.map((c) => (c.id === id ? { ...c, title: nextTitle } : c)),
        );
        if (activeConversation?.id === id) {
          setActiveConversation((prev) => (prev ? { ...prev, title: nextTitle } : prev));
        }
      } catch (e) {
        notify(e instanceof Error ? e.message : String(e), 'error');
      }
    },
    [activeConversation?.id, notify],
  );

  const handleUpdateSystemPrompt = useCallback(
    async (prompt: string | null) => {
      if (!activeConversation) return;
      setActiveConversation((prev) => (prev ? { ...prev, system_prompt: prompt } : prev));
      if (conversations.some((c) => c.id === activeConversation.id)) {
        try {
          await updateConversationApi(activeConversation.id, { system_prompt: prompt });
        } catch (e) {
          notify(e instanceof Error ? e.message : String(e), 'error');
        }
      }
    },
    [activeConversation, conversations, notify],
  );

  const handleSaveSystemPromptPreset = useCallback(
    async (title: string, content: string) => {
      const now = Date.now();
      const existing = systemPrompts.find((p) => p.title === title);
      const preset: SystemPrompt = {
        id: existing?.id ?? createUuid(),
        title,
        content,
        created_at: existing?.created_at ?? now,
        updated_at: now,
      };
      try {
        await saveSystemPromptApi(preset);
        const refreshed = await fetchSystemPrompts();
        setSystemPrompts(refreshed);
        notify('预设已保存', 'success');
      } catch (e) {
        notify(e instanceof Error ? e.message : String(e), 'error');
      }
    },
    [notify, systemPrompts],
  );

  const handleDeleteSystemPromptPreset = useCallback(
    async (id: UUID) => {
      try {
        await deleteSystemPromptApi(id);
        setSystemPrompts((prev) => prev.filter((p) => p.id !== id));
      } catch (e) {
        notify(e instanceof Error ? e.message : String(e), 'error');
      }
    },
    [notify],
  );

  const handlePickImage = useCallback(
    async (fromCamera: boolean) => {
      setIsUploading(true);
      try {
        const picked = await pickImageAttachment(fromCamera);
        if (picked) {
          setPendingImages((prev) => [...prev, picked]);
        }
      } catch (e) {
        notify(e instanceof Error ? e.message : String(e), 'error');
      } finally {
        setIsUploading(false);
      }
    },
    [notify],
  );

  const handlePickFile = useCallback(async () => {
    setIsUploading(true);
    try {
      const file = await pickFileAttachment();
      if (file) {
        setPendingFiles((prev) => [...prev, file]);
      }
    } catch (e) {
      notify(e instanceof Error ? e.message : String(e), 'error');
    } finally {
      setIsUploading(false);
    }
  }, [notify]);

  const handleSaveModel = useCallback(
    async (model: ModelConfig) => {
      await saveModelApi(model);
      const refreshed = await fetchModels();
      setModels(refreshed);
      modelsRef.current = refreshed;
      const switching = !activeModelId || (model.is_default && activeModelId !== model.id);
      const replaced = activeModelId === model.id && (
        activeModel?.model_id !== model.model_id || activeModel.api_endpoint !== model.api_endpoint
      );
      if (switching || replaced) await handleModelSelect(model.id);
    },
    [activeModel, activeModelId, handleModelSelect],
  );

  const handleDeleteModel = useCallback(
    async (id: UUID) => {
      await deleteModelApi(id);
      const refreshed = await fetchModels();
      setModels(refreshed);
      modelsRef.current = refreshed;
      if (activeModelId === id) {
        const next = refreshed.find((m) => m.is_default) ?? refreshed[0];
        await handleModelSelect(next?.id ?? '');
      }
    },
    [activeModelId, handleModelSelect],
  );

  const handleSelectVisionModel = useCallback((id: string | null) => {
    setVisionModelId(id);
    void saveVisionModelId(id);
  }, []);

  const handleSelectMemoryModel = useCallback(
    (id: string | null) => {
      setMemoryModelId(id);
      void patchMemorySettings({ modelId: id }).catch((e) => {
        notify(e instanceof Error ? e.message : String(e), 'error');
      });
    },
    [notify],
  );

  const handleUseSkill = useCallback(
    (skill: SkillMeta, skillContent: string) => {
      const def = modelsRef.current.find((m) => m.is_default) ?? modelsRef.current[0];
      const now = Date.now();
      const conv: Conversation = {
        id: createUuid(),
        title: `Skill: ${skill.name}`,
        model_id: def?.id ?? '',
        system_prompt: `# Skill: ${skill.name}\n\n${skillContent}`,
        thinking_level: def?.thinking_level ?? null,
        last_viewed_message_id: null,
        created_at: now,
        updated_at: now,
        pinned: 0,
      };
      setActiveConversation(conv);
      setActiveModelId(conv.model_id);
      setActiveThinkingLevel(conv.thinking_level);
      setMessages([]);
      switchMainPage('chat');
      notify(`已启用 ${skill.name}`, 'success');
    },
    [notify, switchMainPage],
  );

  // Build anchored chat popovers rendered inside ChatScreen's BlurTargetProvider
  const renderChatPopoverOverlay = () => {
    if (!chatPopover) return null;

    const topOffset = insets.top + 56;

    if (chatPopover.kind === 'model') {
      const options: DropdownOption[] = models.map((m) => ({
        key: m.id,
        label: m.display_name,
        selected: m.id === activeModel?.id,
        onPress: () => void handleModelSelect(m.id),
      }));
      return (
        <DropdownPanel
          visible
          onClose={() => setChatPopover(null)}
          anchorStyle={{ top: topOffset, left: 66, width: 230 }}
        >
          <DropdownOptionList options={options} onClose={() => setChatPopover(null)} />
        </DropdownPanel>
      );
    }

    if (chatPopover.kind === 'thinking') {
      const options: DropdownOption[] = [null, ...(resolvedThinking?.efforts ?? [])].map((effort) => ({
        key: effort ?? 'model-default',
        label: effort === null && resolvedThinking?.defaultEffort
          ? `默认（${effortLabel(resolvedThinking.defaultEffort)}）`
          : effortLabel(effort),
        selected: effectiveThinkingLevel === effort,
        onPress: () => void handleThinkingSelect(effort),
      }));
      return (
        <DropdownPanel
          visible
          onClose={() => setChatPopover(null)}
          anchorStyle={{ top: topOffset, left: 108, width: 152 }}
        >
          <DropdownOptionList options={options} onClose={() => setChatPopover(null)} />
        </DropdownPanel>
      );
    }

    if (chatPopover.kind === 'chatMore') {
      const isSaved = activeConversation
        ? conversations.some((c) => c.id === activeConversation.id)
        : false;
      const options: DropdownOption[] = [
        {
          key: 'sysprompt',
          label: '系统提示词',
          icon: <SlidersHorizontal size={17} color={theme.iconPrimary} strokeWidth={1.9} />,
          onPress: () => setChatPopover({ kind: 'systemPrompt' }),
        },
      ];
      if (activeConversation && isSaved) {
        options.push(
          {
            key: 'rename',
            label: '重命名',
            icon: <Pencil size={17} color={theme.iconPrimary} strokeWidth={1.9} />,
            onPress: () =>
              setRenameTarget({
                id: activeConversation.id,
                title: activeConversation.title,
              }),
          },
          {
            key: 'pin',
            label: activeConversation.pinned ? '取消置顶' : '置顶对话',
            icon: <Pin size={17} color={theme.iconPrimary} strokeWidth={1.9} />,
            onPress: () => void handlePinConversation(activeConversation),
          },
          {
            key: 'delete',
            label: '删除对话',
            destructive: true,
            icon: <Trash2 size={17} color={theme.danger} strokeWidth={1.9} />,
            onPress: () => handleDeleteConversation(activeConversation.id),
          },
        );
      }
      return (
        <DropdownPanel
          visible
          onClose={() => setChatPopover(null)}
          anchorStyle={{ top: topOffset, right: 14, width: 186 }}
        >
          <DropdownOptionList
            options={options}
            onClose={() => setChatPopover(null)}
          />
        </DropdownPanel>
      );
    }

    if (chatPopover.kind === 'systemPrompt') {
      return (
        <SystemPromptPanel
          visible
          currentPrompt={activeConversation?.system_prompt ?? null}
          presets={systemPrompts}
          onClose={() => setChatPopover(null)}
          onApply={handleUpdateSystemPrompt}
          onSavePreset={handleSaveSystemPromptPreset}
          onDeletePreset={handleDeleteSystemPromptPreset}
        />
      );
    }

    if (chatPopover.kind === 'attach') {
      const options: DropdownOption[] = [
        {
          key: 'gallery',
          label: '相册图片',
          icon: <ImageIcon size={17} color={theme.iconPrimary} strokeWidth={1.9} />,
          onPress: () => void handlePickImage(false),
        },
        {
          key: 'camera',
          label: '拍照',
          icon: <Camera size={17} color={theme.iconPrimary} strokeWidth={1.9} />,
          onPress: () => void handlePickImage(true),
        },
        {
          key: 'file',
          label: '选择文件',
          icon: <FileText size={17} color={theme.iconPrimary} strokeWidth={1.9} />,
          onPress: () => void handlePickFile(),
        },
      ];
      return (
        <DropdownPanel
          visible
          fromBottom
          onClose={() => setChatPopover(null)}
          anchorStyle={{ bottom: composerHeight + 8, left: 14, width: 170 }}
        >
          <DropdownOptionList options={options} onClose={() => setChatPopover(null)} />
        </DropdownPanel>
      );
    }

    return null;
  };


  // ── 多端同步（App 在前台时轮询 /api/sync/state，版本号变化再按需拉取） ──
  const syncModelsFromRemote = async () => {
    const [mods, prompts] = await Promise.all([fetchModels(), fetchSystemPrompts().catch(() => null)]);
    const prevDefault = modelsRef.current.find((m) => m.is_default) ?? modelsRef.current[0];
    modelsRef.current = mods;
    setModels(mods);
    if (prompts) setSystemPrompts(prompts);
    const nextDefault = mods.find((m) => m.is_default) ?? mods[0];
    const conv = activeConversation;
    // 尚未发送的空草稿会话：跟随新的默认模型
    const isUnsentDraft =
      conv !== null && messages.length === 0 && !conversations.some((c) => c.id === conv.id);
    if (conv && nextDefault && nextDefault.id !== prevDefault?.id && isUnsentDraft) {
      const nextThinking = nextDefault.thinking_level ?? null;
      setActiveModelId(nextDefault.id);
      setActiveThinkingLevel(nextThinking);
      setActiveConversation((prev) =>
        prev && prev.id === conv.id
          ? { ...prev, model_id: nextDefault.id, thinking_level: nextThinking }
          : prev,
      );
      return;
    }
    // 当前模型已在其他端被删除：回退到默认模型
    if (activeModelId && !mods.some((m) => m.id === activeModelId)) {
      setActiveModelId(nextDefault?.id ?? '');
    }
  };

  const syncConversationsFromRemote = async () => {
    const serverList = await fetchConversations(100, 0);
    const prevServerIds = lastServerConversationIdsRef.current;
    lastServerConversationIdsRef.current = new Set(serverList.map((c) => c.id));
    setConversations((prev) =>
      sortConversations(mergeConversationSummaries(prev, serverList, prevServerIds)),
    );

    const activeId = activeConversation?.id ?? null;
    if (!activeId || streamRef.current) return;

    if (findRemovedConversationIds(prevServerIds, serverList).includes(activeId)) {
      if (messages.length > 0) {
        startNewDraftConversation();
        notify('当前对话已在其他设备删除');
      }
      return;
    }

    const summary = serverList.find((c) => c.id === activeId);
    if (!summary) return;
    setActiveConversation((prev) =>
      prev &&
      prev.id === activeId &&
      (prev.title !== summary.title || (prev.pinned ?? 0) !== (summary.pinned ?? 0))
        ? { ...prev, title: summary.title, pinned: summary.pinned ?? 0 }
        : prev,
    );

    const limit = 120;
    const remote = await fetchMessages(activeId, limit);
    if (activeConversationIdRef.current !== activeId || streamRef.current) return;
    setMessages((prev) => mergeRemoteMessages(prev, remote, remote.length < limit));
  };

  const syncHandlersRef = useRef({
    models: syncModelsFromRemote,
    conversations: syncConversationsFromRemote,
  });
  useEffect(() => {
    syncHandlersRef.current = {
      models: syncModelsFromRemote,
      conversations: syncConversationsFromRemote,
    };
  });

  const isCloudReady = !booting && Boolean(cloudConfig.baseUrl && cloudConfig.authToken);
  useEffect(() => {
    if (!isCloudReady) return;
    syncRevisionsRef.current = null;
    lastServerConversationIdsRef.current = null;
    let disposed = false;
    let appActive = AppState.currentState === 'active';

    const tick = async () => {
      if (disposed || !appActive || syncInFlightRef.current) return;
      syncInFlightRef.current = true;
      try {
        const state = await fetchSyncState();
        if (disposed) return;
        const prev = syncRevisionsRef.current;
        syncRevisionsRef.current = state.revisions;
        if (!prev) {
          // 首次只记录基线与服务端会话 ID（用于识别其他端的删除）
          if (!lastServerConversationIdsRef.current) {
            const list = await fetchConversations(100, 0);
            if (!disposed) lastServerConversationIdsRef.current = new Set(list.map((c) => c.id));
          }
          return;
        }
        const changed = diffSyncRevisions(prev, state.revisions);
        try {
          if (changed.models) await syncHandlersRef.current.models();
          if (changed.conversations) await syncHandlersRef.current.conversations();
        } catch (e) {
          // 刷新失败回退版本号，下次轮询重试
          syncRevisionsRef.current = prev;
          throw e;
        }
      } catch {
        // 网络抖动时静默重试
      } finally {
        syncInFlightRef.current = false;
      }
    };

    const timer = setInterval(() => {
      void tick();
    }, SYNC_POLL_INTERVAL_MS);
    const sub = AppState.addEventListener('change', (next) => {
      appActive = next === 'active';
      if (appActive) void tick();
    });
    void tick();
    return () => {
      disposed = true;
      clearInterval(timer);
      sub.remove();
    };
  }, [isCloudReady, cloudConfig.baseUrl, cloudConfig.authToken]);

  // Contextual long-press sheets (sidebar item & user message)
  const contextSheetProps = useMemo((): { title?: string; options: ContextMenuOption[] } => {
    if (!contextSheet) return { options: [] };
    if (contextSheet.kind === 'convMenu') {
      const { conv } = contextSheet;
      return {
        title: conv.title || '新对话',
        options: [
          {
            key: 'pin',
            label: conv.pinned ? '取消置顶' : '置顶',
            icon: <Pin size={18} color={theme.iconPrimary} strokeWidth={1.9} />,
            onPress: () => void handlePinConversation(conv),
          },
          {
            key: 'rename',
            label: '重命名',
            icon: <Pencil size={18} color={theme.iconPrimary} strokeWidth={1.9} />,
            onPress: () => setRenameTarget({ id: conv.id, title: conv.title }),
          },
          {
            key: 'delete',
            label: '删除',
            destructive: true,
            icon: <Trash2 size={18} color={theme.danger} strokeWidth={1.9} />,
            onPress: () => handleDeleteConversation(conv.id),
          },
        ],
      };
    }
    const { message } = contextSheet;
    return {
      options: [
        {
          key: 'copy',
          label: '复制',
          icon: <Copy size={18} color={theme.iconPrimary} strokeWidth={1.9} />,
          onPress: async () => {
            await Clipboard.setStringAsync(message.content);
            Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
            notify('已复制', 'success');
          },
        },
        {
          key: 'delete',
          label: '删除',
          destructive: true,
          icon: <Trash2 size={18} color={theme.danger} strokeWidth={1.9} />,
          onPress: () => void handleDeleteMessage(message.id),
        },
      ],
    };
  }, [
    contextSheet,
    handleDeleteConversation,
    handleDeleteMessage,
    handlePinConversation,
    notify,
    theme.danger,
    theme.iconPrimary,
  ]);

  const trimmedSearch = searchQuery.trim();
  const displayedConversations = useMemo(() => {
    if (!trimmedSearch) return conversations;
    if (searchResultsQuery === trimmedSearch) return searchResults;
    const lower = trimmedSearch.toLowerCase();
    return conversations.filter((c) => (c.title || '').toLowerCase().includes(lower));
  }, [trimmedSearch, conversations, searchResultsQuery, searchResults]);

  if (booting) {
    return (
      <View style={[styles.boot, { backgroundColor: theme.bg }]}>
        <StatusBar style={theme.isDark ? 'light' : 'dark'} />
        <ActivityIndicator size="small" color={theme.textTertiary} />
      </View>
    );
  }

  if (!cloudConfig.baseUrl || !cloudConfig.authToken) {
    return (
      <View style={styles.flex}>
        <StatusBar style={theme.isDark ? 'light' : 'dark'} />
        <SetupScreen initialConfig={cloudConfig} onConnected={handleSaveCloud} />
        <Toast toast={toast} />
      </View>
    );
  }

  const renderActiveScreen = () => {
    if (screen === 'settings') {
      return (
        <SettingsScreen
          cloudConfig={cloudConfig}
          models={models}
          visionModelId={visionModelId}
          memoryModelId={memoryModelId}
          onSaveCloudConfig={handleSaveCloud}
          onSelectVisionModel={handleSelectVisionModel}
          onSelectMemoryModel={handleSelectMemoryModel}
          onOpenModels={() => switchMainPage('models')}
          onNotify={notify}
          onBack={() => setScreen(lastMainScreen)}
        />
      );
    }
    if (screen === 'models') {
      return (
        <ModelsScreen
          models={models}
          onSaveModel={handleSaveModel}
          onDeleteModel={handleDeleteModel}
          onNotify={notify}
          onOpenDrawer={() => setDrawerOpen(true)}
          onSubViewChange={setInSubView}
        />
      );
    }
    if (screen === 'memory') {
      return (
        <MemoryScreen
          models={models}
          memoryModelId={memoryModelId}
          onSelectMemoryModel={handleSelectMemoryModel}
          onNotify={notify}
          onOpenDrawer={() => setDrawerOpen(true)}
          onSubViewChange={setInSubView}
        />
      );
    }
    if (screen === 'skills') {
      return (
        <SkillsScreen
          skills={skills}
          onRefreshSkills={async () => {
            const list = await fetchSkills();
            setSkills(list);
          }}
          onUseSkill={handleUseSkill}
          onNotify={notify}
          onOpenDrawer={() => setDrawerOpen(true)}
          onSubViewChange={setInSubView}
        />
      );
    }
    return (
      <ChatScreen
        conversationId={activeConversation?.id ?? null}
        messages={messages}
        isLoadingMessages={isLoadingMessages}
        isSending={isSending}
        modelLabel={activeModel?.display_name ?? '选择模型'}
        thinkingEfforts={resolvedThinking?.efforts ?? null}
        thinkingLevel={effectiveThinkingLevel}
        defaultThinkingEffort={resolvedThinking?.defaultEffort}
        skills={skills}
        pendingImages={pendingImages}
        pendingFiles={pendingFiles}
        isUploading={isUploading}
        onRemoveImage={(idx) => setPendingImages((prev) => prev.filter((_, i) => i !== idx))}
        onRemoveFile={(id) => setPendingFiles((prev) => prev.filter((f) => f.id !== id))}
        onOpenAttachSheet={() =>
          setChatPopover((prev) => (prev?.kind === 'attach' ? null : { kind: 'attach' }))
        }
        onSend={handleSendMessage}
        onStop={handleStopGeneration}
        onDeleteMessage={handleDeleteMessage}
        onLongPressMessage={(message, anchor) => setContextSheet({ kind: 'msgMenu', message, anchor })}
        onImagePress={setLightboxUri}
        onOpenDrawer={() => {
          setChatPopover(null);
          setDrawerOpen(true);
        }}
        onPressModel={() => {
          if (models.length === 0) {
            switchMainPage('models');
          } else {
            setChatPopover((prev) => (prev?.kind === 'model' ? null : { kind: 'model' }));
          }
        }}
        onPressThinking={() =>
          setChatPopover((prev) => (prev?.kind === 'thinking' ? null : { kind: 'thinking' }))
        }
        onNewChat={handleNewChat}
        onOpenMore={() =>
          setChatPopover((prev) => (prev?.kind === 'chatMore' ? null : { kind: 'chatMore' }))
        }
        onComposerHeightChange={setComposerHeight}
        restoreDraft={composerRestore}
        overlay={renderChatPopoverOverlay()}
      />
    );
  };

  return (
    <View style={styles.flex}>
      <StatusBar style={theme.isDark ? 'light' : 'dark'} />
      <DrawerShell
        isOpen={drawerOpen}
        isExpanded={drawerSearchMode}
        onOpenChange={handleDrawerOpenChange}
        gestureEnabled={screen !== 'settings' && !inSubView && chatPopover === null}
        drawerContent={
          <DrawerPanel
            activeScreen={screen}
            conversations={displayedConversations}
            activeConversationId={activeConversation?.id ?? null}
            searchQuery={searchQuery}
            isSearchMode={drawerSearchMode}
            isLoading={isLoadingConversations}
            isSearching={isSearching}
            onSearchChange={setSearchQuery}
            onSearchModeChange={setDrawerSearchMode}
            onSelectConversation={handleSelectConversation}
            onLongPressConversation={(conv, anchor) => setContextSheet({ kind: 'convMenu', conv, anchor })}
            onNewChat={handleNewChat}
            onSelectMainPage={switchMainPage}
            onOpenSettings={openSettings}
          />
        }
      >
        {renderActiveScreen()}
      </DrawerShell>

      <ContextMenu
        visible={contextSheet !== null}
        anchor={contextSheet?.anchor ?? null}
        align={contextSheet?.kind === 'msgMenu' ? 'right' : 'left'}
        options={contextSheetProps.options}
        onClose={() => setContextSheet(null)}
      />

      <RenameModal
        visible={renameTarget !== null}
        initialTitle={renameTarget?.title ?? ''}
        onClose={() => setRenameTarget(null)}
        onConfirm={(nextTitle) => {
          if (renameTarget) void handleRenameConversation(renameTarget.id, nextTitle);
        }}
      />

      <ImageLightbox uri={lightboxUri} onClose={() => setLightboxUri(null)} />
      <Toast toast={toast} />
    </View>
  );
}

export default function App() {
  return (
    <GestureHandlerRootView style={styles.flex}>
      <SafeAreaProvider>
        <KeyboardInsetProvider>
          <ThemeProvider>
            <QuickChatApp />
          </ThemeProvider>
        </KeyboardInsetProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({
  flex: {
    flex: 1,
  },
  boot: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
