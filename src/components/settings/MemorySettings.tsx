import React, { useCallback, useEffect, useMemo, useState } from 'react';
import type { ModelConfig } from '@/types/types';
import {
  deleteMemoryTopic,
  getMemoryOverview,
  getMemorySettings,
  openMemoryDir,
  readMemoryTopic,
  runMemoryMaintenance,
  saveGlobalMemory,
  saveMemoryTopic,
  setMemoryEnabled,
  subscribeMemoryUpdated,
  type CompressionStage,
  type MemoryOverview,
  type MemoryTopic,
  type MemoryTopicMeta,
} from '@/services/memory';
import { isCloudModeEnabled } from '@/services/cloud';
import { Card, Row, SectionTitle } from './controls';
import MemoryModelSelector from './MemoryModelSelector';

interface MemorySettingsProps {
  models: ModelConfig[];
  memoryModelId: string | null;
  onSelectMemoryModel: (id: string | null) => void;
}

const STAGE_META: Record<CompressionStage, { label: string; className: string }> = {
  0: {
    label: '活跃',
    className: 'bg-emerald-500/12 text-emerald-600 dark:text-emerald-400 border-emerald-500/20',
  },
  1: {
    label: '1月轻度压缩',
    className: 'bg-amber-500/12 text-amber-600 dark:text-amber-400 border-amber-500/20',
  },
  2: {
    label: '3月深度压缩',
    className: 'bg-orange-500/12 text-orange-600 dark:text-orange-400 border-orange-500/20',
  },
};

function formatIdleAge(timestamp: number): string {
  const diffMs = Math.max(0, Date.now() - timestamp);
  const minutes = Math.floor(diffMs / 60_000);
  if (minutes < 1) return '刚刚使用';
  if (minutes < 60) return `${minutes} 分钟前使用`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时前使用`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days} 天前使用`;
  const months = Math.floor(days / 30);
  return `${months} 个月前使用（${days} 天）`;
}

function formatDateTime(timestamp: number | null): string {
  if (!timestamp) return '尚未记录';
  try {
    return new Date(timestamp).toLocaleString('zh-CN', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return String(timestamp);
  }
}

export const MemorySettings: React.FC<MemorySettingsProps> = ({
  models,
  memoryModelId,
  onSelectMemoryModel,
}) => {
  const [enabled, setEnabled] = useState(true);
  const [overview, setOverview] = useState<MemoryOverview | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [isRunningMaintenance, setIsRunningMaintenance] = useState(false);

  // 全局记忆编辑态
  const [isEditingGlobal, setIsEditingGlobal] = useState(false);
  const [globalDraft, setGlobalDraft] = useState('');
  const [isSavingGlobal, setIsSavingGlobal] = useState(false);

  // 主题展开与编辑态
  const [expandedTopicId, setExpandedTopicId] = useState<string | null>(null);
  const [loadedTopicCache, setLoadedTopicCache] = useState<Record<string, MemoryTopic>>({});
  const [loadingTopicId, setLoadingTopicId] = useState<string | null>(null);
  const [editingTopicId, setEditingTopicId] = useState<string | null>(null);
  const [topicNameDraft, setTopicNameDraft] = useState('');
  const [topicDescDraft, setTopicDescDraft] = useState('');
  const [topicContentDraft, setTopicContentDraft] = useState('');
  const [isSavingTopic, setIsSavingTopic] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  // 新建主题表单
  const [showNewTopicForm, setShowNewTopicForm] = useState(false);
  const [newName, setNewName] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [newContent, setNewContent] = useState('');

  const refresh = useCallback(async () => {
    try {
      const [settings, data] = await Promise.all([
        getMemorySettings(),
        getMemoryOverview(),
      ]);
      setEnabled(settings.enabled);
      setOverview(data);
      setError(null);
      // 同步刷新当前已展开主题的最新正文
      setExpandedTopicId((currentId) => {
        if (currentId && !data.topics.some((t) => t.id === currentId)) {
          return null;
        }
        return currentId;
      });
    } catch (e) {
      setError(`读取记忆失败：${String(e)}`);
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    const unsub = subscribeMemoryUpdated(() => {
      void refresh();
    });
    return () => unsub();
  }, [refresh]);

  useEffect(() => {
    if (!expandedTopicId) return;
    let cancelled = false;
    setLoadingTopicId(expandedTopicId);
    readMemoryTopic(expandedTopicId)
      .then((topic) => {
        if (cancelled || !topic) return;
        setLoadedTopicCache((prev) => ({ ...prev, [topic.id]: topic }));
      })
      .catch((e) => {
        if (!cancelled) setError(`读取主题详情失败：${String(e)}`);
      })
      .finally(() => {
        if (!cancelled) setLoadingTopicId(null);
      });
    return () => {
      cancelled = true;
    };
  }, [expandedTopicId, overview]);

  const stats = useMemo(() => {
    const topics = overview?.topics ?? [];
    const active = topics.filter((t) => t.compression_stage === 0).length;
    const stage1 = topics.filter((t) => t.compression_stage === 1).length;
    const stage2 = topics.filter((t) => t.compression_stage === 2).length;
    return { total: topics.length, active, stage1, stage2 };
  }, [overview]);

  const handleToggleEnabled = async () => {
    const next = !enabled;
    setEnabled(next);
    setError(null);
    try {
      await setMemoryEnabled(next);
      setStatusMessage(next ? '已启用长期记忆' : '已暂停长期记忆（不注入也不自动提取）');
    } catch (e) {
      setEnabled(!next);
      setError(`更新开关失败：${String(e)}`);
    }
  };

  const handleOpenDir = async () => {
    setError(null);
    try {
      await openMemoryDir();
    } catch (e) {
      setError(`打开目录失败：${String(e)}`);
    }
  };

  const handleRunMaintenance = async () => {
    setIsRunningMaintenance(true);
    setError(null);
    setStatusMessage(null);
    try {
      const report = await runMemoryMaintenance();
      await refresh();
      if (!report) {
        setStatusMessage('已完成检查，无需变更');
        return;
      }
      const parts: string[] = [];
      if (report.compressed_stage1.length > 0) parts.push(`轻度压缩 ${report.compressed_stage1.length} 项`);
      if (report.compressed_stage2.length > 0) parts.push(`深度压缩 ${report.compressed_stage2.length} 项`);
      if (report.deleted.length > 0) parts.push(`删除到期 ${report.deleted.length} 项`);
      if (report.failed.length > 0) parts.push(`失败 ${report.failed.length} 项`);
      setStatusMessage(parts.length > 0 ? `整理完成：${parts.join('，')}` : '全部主题均处于有效状态，无需压缩或删除');
    } catch (e) {
      setError(`执行记忆整理失败：${String(e)}`);
    } finally {
      setIsRunningMaintenance(false);
    }
  };

  const handleStartEditGlobal = () => {
    setGlobalDraft(overview?.global.content ?? '');
    setIsEditingGlobal(true);
    setError(null);
  };

  const handleSaveGlobal = async () => {
    setIsSavingGlobal(true);
    setError(null);
    try {
      await saveGlobalMemory(globalDraft);
      setIsEditingGlobal(false);
      setStatusMessage('全局记忆已保存');
      await refresh();
    } catch (e) {
      setError(`保存全局记忆失败：${String(e)}`);
    } finally {
      setIsSavingGlobal(false);
    }
  };

  const handleToggleExpandTopic = (topic: MemoryTopicMeta) => {
    if (expandedTopicId === topic.id) {
      setExpandedTopicId(null);
      if (editingTopicId === topic.id) setEditingTopicId(null);
      return;
    }
    setExpandedTopicId(topic.id);
    setEditingTopicId(null);
    setConfirmDeleteId(null);
  };

  const handleStartEditTopic = async (topic: MemoryTopicMeta) => {
    setError(null);
    setExpandedTopicId(topic.id);
    let full: MemoryTopic | null = loadedTopicCache[topic.id] ?? null;
    if (!full) {
      try {
        full = await readMemoryTopic(topic.id);
        if (full) {
          setLoadedTopicCache((prev) => ({ ...prev, [full!.id]: full! }));
        }
      } catch (e) {
        setError(`读取主题失败：${String(e)}`);
        return;
      }
    }
    setEditingTopicId(topic.id);
    setTopicNameDraft(full?.name ?? topic.name);
    setTopicDescDraft(full?.description ?? topic.description);
    setTopicContentDraft(full?.content ?? '');
  };

  const handleSaveTopicEdit = async (topicId: string) => {
    if (!topicNameDraft.trim()) {
      setError('主题名称不能为空');
      return;
    }
    setIsSavingTopic(true);
    setError(null);
    try {
      const saved = await saveMemoryTopic({
        id: topicId,
        name: topicNameDraft.trim(),
        description: topicDescDraft.trim(),
        content: topicContentDraft,
      });
      setLoadedTopicCache((prev) => ({ ...prev, [saved.id]: saved }));
      setEditingTopicId(null);
      setStatusMessage(`主题「${saved.name}」已更新`);
      await refresh();
    } catch (e) {
      setError(`保存主题失败：${String(e)}`);
    } finally {
      setIsSavingTopic(false);
    }
  };

  const handleCreateTopic = async () => {
    if (!newName.trim() || !newContent.trim()) {
      setError('请填写主题名称与记忆内容');
      return;
    }
    setIsSavingTopic(true);
    setError(null);
    try {
      const created = await saveMemoryTopic({
        name: newName.trim(),
        description: newDesc.trim(),
        content: newContent,
      });
      setLoadedTopicCache((prev) => ({ ...prev, [created.id]: created }));
      setShowNewTopicForm(false);
      setNewName('');
      setNewDesc('');
      setNewContent('');
      setExpandedTopicId(created.id);
      setStatusMessage(`已创建主题「${created.name}」`);
      await refresh();
    } catch (e) {
      setError(`创建主题失败：${String(e)}`);
    } finally {
      setIsSavingTopic(false);
    }
  };

  const handleDeleteTopic = async (topic: MemoryTopicMeta) => {
    setError(null);
    try {
      await deleteMemoryTopic(topic.id);
      setConfirmDeleteId(null);
      if (expandedTopicId === topic.id) setExpandedTopicId(null);
      if (editingTopicId === topic.id) setEditingTopicId(null);
      setLoadedTopicCache((prev) => {
        const next = { ...prev };
        delete next[topic.id];
        return next;
      });
      setStatusMessage(`已删除主题「${topic.name}」`);
      await refresh();
    } catch (e) {
      setError(`删除主题失败：${String(e)}`);
    }
  };

  return (
    <div className="space-y-6">
      {/* 1. 基础配置与模型 */}
      <div>
        <SectionTitle>记忆配置</SectionTitle>
        <Card>
          <Row title="启用长期记忆">
            <button
              type="button"
              role="switch"
              aria-checked={enabled}
              onClick={handleToggleEnabled}
              className={`relative inline-flex h-6 w-11 items-center rounded-full border transition-colors cursor-pointer ${
                enabled
                  ? 'border-accent bg-accent'
                  : 'border-border bg-bg'
              }`}
            >
              <span
                className={`inline-block h-4 w-4 transform rounded-full transition-transform ${
                  enabled
                    ? 'translate-x-5.5 bg-on-accent'
                    : 'translate-x-1 bg-text-tertiary'
                }`}
              />
            </button>
          </Row>

          {models.length > 0 && (
            <Row title="记忆模型">
              <div className="w-72">
                <MemoryModelSelector
                  models={models}
                  value={memoryModelId}
                  onChange={onSelectMemoryModel}
                />
              </div>
            </Row>
          )}

          <div className="px-4 py-3.5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-semibold text-text-primary">存储与生命周期</span>
                  {isCloudModeEnabled() && (
                    <span className="rounded-md border border-emerald-500/20 bg-emerald-500/10 px-1.5 py-0.5 text-[10px] font-medium text-emerald-600 dark:text-emerald-400">
                      Cloudflare D1
                    </span>
                  )}
                </div>
                <p className="text-xs text-text-tertiary">
                  共 {stats.total} 个主题（活跃 {stats.active} · 1月压缩 {stats.stage1} · 3月压缩 {stats.stage2}）
                </p>
                <p className="text-[11px] text-text-muted">
                  新对话开始时自动静默整理上一个对话 · 30天未用轻度压缩 · 90天深度压缩 · 180天直接删除
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {!isCloudModeEnabled() && (
                  <button
                    type="button"
                    onClick={handleOpenDir}
                    className="rounded-lg border border-border bg-bg px-3 py-1.5 text-xs font-medium text-text-secondary transition-colors hover:border-border-hover hover:bg-surface-hover hover:text-text-primary cursor-pointer"
                  >
                    打开目录
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleRunMaintenance}
                  disabled={isRunningMaintenance}
                  className="rounded-lg border border-border bg-bg px-3 py-1.5 text-xs font-medium text-text-secondary transition-colors hover:border-border-hover hover:bg-surface-hover hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
                >
                  {isRunningMaintenance ? '整理中…' : '立即整理'}
                </button>
              </div>
            </div>
            {(error || statusMessage) && (
              <p
                className={`mt-2 text-xs ${error ? 'text-danger' : 'text-success'}`}
                aria-live="polite"
              >
                {error ?? statusMessage}
              </p>
            )}
          </div>
        </Card>
      </div>

      {/* 2. 全局记忆（global.md） */}
      <div>
        <div className="mb-2 flex items-center justify-between px-1">
          <h2 className="text-xs font-bold text-text-tertiary">全局记忆（始终加载）</h2>
          {!isEditingGlobal && (
            <button
              type="button"
              onClick={handleStartEditGlobal}
              className="text-xs font-medium text-text-secondary transition-colors hover:text-text-primary cursor-pointer"
            >
              编辑
            </button>
          )}
        </div>
        <Card>
          <div className="px-4 py-3.5 space-y-2.5">
            <div className="flex items-center justify-between gap-2 text-[11px] text-text-muted">
              <span>仅包含回复风格偏好与用户基础信息，不参与过期衰减</span>
              {overview?.global.updated_at && (
                <span>更新于 {formatDateTime(overview.global.updated_at)}</span>
              )}
            </div>

            {isEditingGlobal ? (
              <div className="space-y-2.5">
                <textarea
                  value={globalDraft}
                  onChange={(e) => setGlobalDraft(e.target.value)}
                  rows={7}
                  placeholder={'## 用户基础信息\n- ...\n\n## 回复风格偏好\n- ...'}
                  className="w-full rounded-lg border border-border bg-bg p-3 font-mono text-xs leading-relaxed text-text-primary placeholder:text-text-muted outline-none focus:border-border-hover custom-scrollbar"
                />
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setIsEditingGlobal(false)}
                    disabled={isSavingGlobal}
                    className="rounded-lg border border-border bg-bg px-3 py-1.5 text-xs font-medium text-text-secondary transition-colors hover:bg-surface-hover hover:text-text-primary cursor-pointer"
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    onClick={handleSaveGlobal}
                    disabled={isSavingGlobal}
                    className="rounded-lg bg-accent px-3.5 py-1.5 text-xs font-semibold text-on-accent transition-colors hover:bg-accent-hover disabled:opacity-50 cursor-pointer"
                  >
                    {isSavingGlobal ? '保存中…' : '保存'}
                  </button>
                </div>
              </div>
            ) : isLoading ? (
              <div className="py-4 text-center text-xs text-text-muted">读取中…</div>
            ) : overview?.global.content ? (
              <pre className="whitespace-pre-wrap break-words rounded-lg border border-border/60 bg-bg/70 p-3 font-sans text-xs leading-relaxed text-text-secondary">
                {overview.global.content}
              </pre>
            ) : (
              <div className="rounded-lg border border-dashed border-border/80 bg-bg/40 px-3.5 py-4 text-xs leading-relaxed text-text-muted">
                暂无全局记忆。开始新对话后，系统会在后台静默提炼你的基础信息与回复偏好，也可以点击右上角「编辑」手动填写。
              </div>
            )}
          </div>
        </Card>
      </div>

      {/* 3. 主题记忆（topics/*.md） */}
      <div>
        <div className="mb-2 flex items-center justify-between px-1">
          <h2 className="text-xs font-bold text-text-tertiary">
            主题记忆（按需动态加载 · {stats.total}）
          </h2>
          <button
            type="button"
            onClick={() => {
              setShowNewTopicForm((prev) => !prev);
              setError(null);
            }}
            className="text-xs font-medium text-text-secondary transition-colors hover:text-text-primary cursor-pointer"
          >
            {showNewTopicForm ? '收起新建' : '+ 新建主题'}
          </button>
        </div>

        <Card>
          {showNewTopicForm && (
            <div className="space-y-2.5 bg-bg/40 px-4 py-3.5">
              <div className="text-xs font-semibold text-text-primary">新建主题记忆</div>
              <input
                type="text"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="主题名称（如：艾尔登法环 / Fedora 桌面环境）"
                className="w-full rounded-lg border border-border bg-bg px-3 py-2 text-xs text-text-primary placeholder:text-text-muted outline-none focus:border-border-hover"
              />
              <input
                type="text"
                value={newDesc}
                onChange={(e) => setNewDesc(e.target.value)}
                placeholder="一句话摘要（供 AI 按需判断是否加载此主题）"
                className="w-full rounded-lg border border-border bg-bg px-3 py-2 text-xs text-text-primary placeholder:text-text-muted outline-none focus:border-border-hover"
              />
              <textarea
                value={newContent}
                onChange={(e) => setNewContent(e.target.value)}
                rows={4}
                placeholder="Markdown 正文内容（要点列表）"
                className="w-full rounded-lg border border-border bg-bg p-3 font-mono text-xs leading-relaxed text-text-primary placeholder:text-text-muted outline-none focus:border-border-hover custom-scrollbar"
              />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowNewTopicForm(false)}
                  disabled={isSavingTopic}
                  className="rounded-lg border border-border bg-bg px-3 py-1.5 text-xs font-medium text-text-secondary transition-colors hover:bg-surface-hover hover:text-text-primary cursor-pointer"
                >
                  取消
                </button>
                <button
                  type="button"
                  onClick={handleCreateTopic}
                  disabled={isSavingTopic}
                  className="rounded-lg bg-accent px-3.5 py-1.5 text-xs font-semibold text-on-accent transition-colors hover:bg-accent-hover disabled:opacity-50 cursor-pointer"
                >
                  {isSavingTopic ? '创建中…' : '创建'}
                </button>
              </div>
            </div>
          )}

          {isLoading ? (
            <div className="px-4 py-6 text-center text-xs text-text-muted">加载主题列表…</div>
          ) : (overview?.topics.length ?? 0) === 0 ? (
            <div className="px-4 py-6 text-center text-xs text-text-muted">
              暂无主题记忆。对话中涉及持续性主题（如某款游戏攻略、项目或环境配置）时，会在开启新对话后自动沉淀到这里。
            </div>
          ) : (
            overview!.topics.map((topic) => {
              const isExpanded = expandedTopicId === topic.id;
              const isEditing = editingTopicId === topic.id;
              const isConfirmingDelete = confirmDeleteId === topic.id;
              const stageInfo = STAGE_META[topic.compression_stage];
              const fullTopic = loadedTopicCache[topic.id];

              return (
                <div key={topic.id} className="px-4 py-3.5">
                  <div className="flex items-start justify-between gap-3">
                    <button
                      type="button"
                      onClick={() => handleToggleExpandTopic(topic)}
                      className="min-w-0 flex-1 text-left cursor-pointer"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="truncate text-sm font-semibold text-text-primary">
                          {topic.name}
                        </span>
                        <span
                          className={`rounded-md border px-1.5 py-0.5 text-[10px] font-medium ${stageInfo.className}`}
                        >
                          {stageInfo.label}
                        </span>
                        <span className="text-[11px] text-text-muted">
                          {formatIdleAge(topic.last_used_at)}
                        </span>
                      </div>
                      {topic.description && (
                        <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-text-tertiary">
                          {topic.description}
                        </p>
                      )}
                    </button>

                    <div className="flex shrink-0 items-center gap-1.5">
                      {isConfirmingDelete ? (
                        <>
                          <button
                            type="button"
                            onClick={() => handleDeleteTopic(topic)}
                            className="rounded-md bg-danger/15 px-2.5 py-1 text-[11px] font-semibold text-danger transition-colors hover:bg-danger/25 cursor-pointer"
                          >
                            确认删除
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(null)}
                            className="rounded-md px-2 py-1 text-[11px] text-text-tertiary transition-colors hover:bg-surface-hover hover:text-text-primary cursor-pointer"
                          >
                            取消
                          </button>
                        </>
                      ) : (
                        <>
                          <button
                            type="button"
                            onClick={() => handleStartEditTopic(topic)}
                            className="rounded-md px-2 py-1 text-[11px] font-medium text-text-secondary transition-colors hover:bg-surface-hover hover:text-text-primary cursor-pointer"
                          >
                            编辑
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(topic.id)}
                            className="rounded-md px-2 py-1 text-[11px] font-medium text-text-tertiary transition-colors hover:bg-danger/10 hover:text-danger cursor-pointer"
                          >
                            删除
                          </button>
                        </>
                      )}
                    </div>
                  </div>

                  {isExpanded && (
                    <div className="mt-3 space-y-2.5 border-t border-border/60 pt-3">
                      {isEditing ? (
                        <div className="space-y-2.5">
                          <input
                            type="text"
                            value={topicNameDraft}
                            onChange={(e) => setTopicNameDraft(e.target.value)}
                            placeholder="主题名称"
                            className="w-full rounded-lg border border-border bg-bg px-3 py-2 text-xs text-text-primary outline-none focus:border-border-hover"
                          />
                          <input
                            type="text"
                            value={topicDescDraft}
                            onChange={(e) => setTopicDescDraft(e.target.value)}
                            placeholder="一句话摘要"
                            className="w-full rounded-lg border border-border bg-bg px-3 py-2 text-xs text-text-primary outline-none focus:border-border-hover"
                          />
                          <textarea
                            value={topicContentDraft}
                            onChange={(e) => setTopicContentDraft(e.target.value)}
                            rows={6}
                            className="w-full rounded-lg border border-border bg-bg p-3 font-mono text-xs leading-relaxed text-text-primary outline-none focus:border-border-hover custom-scrollbar"
                          />
                          <div className="flex justify-end gap-2">
                            <button
                              type="button"
                              onClick={() => setEditingTopicId(null)}
                              disabled={isSavingTopic}
                              className="rounded-lg border border-border bg-bg px-3 py-1.5 text-xs font-medium text-text-secondary transition-colors hover:bg-surface-hover hover:text-text-primary cursor-pointer"
                            >
                              取消
                            </button>
                            <button
                              type="button"
                              onClick={() => handleSaveTopicEdit(topic.id)}
                              disabled={isSavingTopic}
                              className="rounded-lg bg-accent px-3.5 py-1.5 text-xs font-semibold text-on-accent transition-colors hover:bg-accent-hover disabled:opacity-50 cursor-pointer"
                            >
                              {isSavingTopic ? '保存中…' : '保存'}
                            </button>
                          </div>
                        </div>
                      ) : loadingTopicId === topic.id && !fullTopic ? (
                        <div className="py-2 text-xs text-text-muted">读取正文…</div>
                      ) : (
                        <>
                          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-[11px] text-text-muted">
                            <span>ID: {topic.id}</span>
                            <span>更新：{formatDateTime(topic.updated_at)}</span>
                            <span>上次使用：{formatDateTime(topic.last_used_at)}</span>
                          </div>
                          <pre className="whitespace-pre-wrap break-words rounded-lg border border-border/60 bg-bg/70 p-3 font-sans text-xs leading-relaxed text-text-secondary">
                            {fullTopic?.content || '(正文为空)'}
                          </pre>
                        </>
                      )}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </Card>
      </div>
    </div>
  );
};

export default React.memo(MemorySettings);
