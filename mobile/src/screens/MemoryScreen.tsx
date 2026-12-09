import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Alert, BackHandler, Pressable, StyleSheet, Switch, Text } from 'react-native';
import { Check, Plus } from 'lucide-react-native';
import { useAppTheme } from '../theme/ThemeContext';
import { ActionSheet, type SheetOption } from '../components/ActionSheet';
import { GlassIconButton } from '../components/GlassSurface';
import { GroupSection, InputRow, ScreenShell, SettingRow } from '../components/ScreenChrome';
import {
  deleteMemoryTopicApi,
  deleteShortTermItemApi,
  fetchMemoryOverview,
  fetchMemorySettings,
  fetchMemoryTopic,
  patchMemorySettings,
  promoteShortTermItemApi,
  runMemoryMaintenanceApi,
  saveGlobalMemoryApi,
  saveMemoryTopicApi,
} from '../services/cloud';
import type { MemoryOverview, MemoryTopicMeta, ModelConfig, ShortTermMemoryItem } from '../types';

interface MemoryScreenProps {
  models: ModelConfig[];
  memoryModelId: string | null;
  onSelectMemoryModel: (id: string | null) => void;
  onNotify: (text: string, kind?: 'info' | 'error' | 'success') => void;
  onOpenDrawer: () => void;
  onSubViewChange?: (inSubView: boolean) => void;
}

type MemorySubView =
  | { kind: 'main' }
  | { kind: 'global' }
  | { kind: 'topic'; topicId?: string };

/**
 * Clean, single-title single-UI Memory screen — intentionally avoiding all subtitle/description clutter.
 */
export const MemoryScreen: React.FC<MemoryScreenProps> = ({
  models,
  memoryModelId,
  onSelectMemoryModel,
  onNotify,
  onOpenDrawer,
  onSubViewChange,
}) => {
  const { theme } = useAppTheme();
  const [subView, setSubView] = useState<MemorySubView>({ kind: 'main' });

  useEffect(() => {
    onSubViewChange?.(subView.kind !== 'main');
  }, [subView.kind, onSubViewChange]);

  useEffect(() => {
    if (subView.kind === 'main') return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      setSubView({ kind: 'main' });
      return true;
    });
    return () => sub.remove();
  }, [subView.kind]);
  const [enabled, setEnabled] = useState(true);
  const [overview, setOverview] = useState<MemoryOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [maintaining, setMaintaining] = useState(false);
  const [showModelPicker, setShowModelPicker] = useState(false);

  // Global editor state
  const [globalDraft, setGlobalDraft] = useState('');
  const [saving, setSaving] = useState(false);

  // Topic editor state
  const [topicName, setTopicName] = useState('');
  const [topicDesc, setTopicDesc] = useState('');
  const [topicContent, setTopicContent] = useState('');
  const [topicShortTerm, setTopicShortTerm] = useState<ShortTermMemoryItem[]>([]);
  const [loadingTopic, setLoadingTopic] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const [settings, data] = await Promise.all([
        fetchMemorySettings(),
        fetchMemoryOverview(),
      ]);
      setEnabled(settings.enabled);
      setOverview(data);
    } catch (e) {
      onNotify(e instanceof Error ? e.message : String(e), 'error');
    } finally {
      setLoading(false);
    }
  }, [onNotify]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const handleToggleEnabled = async (next: boolean) => {
    setEnabled(next);
    try {
      await patchMemorySettings({ enabled: next });
    } catch (e) {
      setEnabled(!next);
      onNotify(e instanceof Error ? e.message : String(e), 'error');
    }
  };

  const handleMaintenance = async () => {
    setMaintaining(true);
    try {
      await runMemoryMaintenanceApi();
      await refresh();
      onNotify('整理完成', 'success');
    } catch (e) {
      onNotify(e instanceof Error ? e.message : String(e), 'error');
    } finally {
      setMaintaining(false);
    }
  };

  const openGlobalEditor = () => {
    setGlobalDraft(overview?.global.content ?? '');
    setSubView({ kind: 'global' });
  };

  const handleSaveGlobal = async () => {
    setSaving(true);
    try {
      await saveGlobalMemoryApi(globalDraft);
      await refresh();
      setSubView({ kind: 'main' });
      onNotify('已保存', 'success');
    } catch (e) {
      onNotify(e instanceof Error ? e.message : String(e), 'error');
    } finally {
      setSaving(false);
    }
  };

  const openTopicEditor = async (meta?: MemoryTopicMeta) => {
    if (!meta) {
      setTopicName('');
      setTopicDesc('');
      setTopicContent('');
      setTopicShortTerm([]);
      setSubView({ kind: 'topic' });
      return;
    }
    setTopicName(meta.name);
    setTopicDesc(meta.description);
    setTopicContent('');
    setTopicShortTerm([]);
    setSubView({ kind: 'topic', topicId: meta.id });
    setLoadingTopic(true);
    try {
      const full = await fetchMemoryTopic(meta.id);
      if (full) {
        setTopicName(full.name);
        setTopicDesc(full.description);
        setTopicContent(full.content);
        setTopicShortTerm(full.short_term ?? []);
      }
    } catch (e) {
      onNotify(e instanceof Error ? e.message : String(e), 'error');
    } finally {
      setLoadingTopic(false);
    }
  };

  const handleSaveTopic = async () => {
    if (!topicName.trim()) {
      onNotify('请填写主题名称', 'error');
      return;
    }
    setSaving(true);
    try {
      await saveMemoryTopicApi({
        id: subView.kind === 'topic' ? subView.topicId : undefined,
        name: topicName.trim(),
        description: topicDesc.trim(),
        content: topicContent,
      });
      await refresh();
      setSubView({ kind: 'main' });
      onNotify('已保存', 'success');
    } catch (e) {
      onNotify(e instanceof Error ? e.message : String(e), 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteTopic = (topicId: string) => {
    Alert.alert('删除主题', topicName, [
      { text: '取消', style: 'cancel' },
      {
        text: '删除',
        style: 'destructive',
        onPress: async () => {
          try {
            await deleteMemoryTopicApi(topicId);
            await refresh();
            setSubView({ kind: 'main' });
            onNotify('已删除', 'success');
          } catch (e) {
            onNotify(e instanceof Error ? e.message : String(e), 'error');
          }
        },
      },
    ]);
  };

  const handleShortTermItemPress = (topicId: string, item: ShortTermMemoryItem) => {
    Alert.alert(item.title, item.summary || `提及 ${item.session_count} 次`, [
      { text: '取消', style: 'cancel' },
      {
        text: '升级长期',
        onPress: async () => {
          try {
            const updated = await promoteShortTermItemApi(topicId, item.id);
            if (updated) {
              setTopicDesc(updated.description);
              setTopicContent(updated.content);
              setTopicShortTerm(updated.short_term ?? []);
            }
            await refresh();
            onNotify('已升级为长期记忆', 'success');
          } catch (e) {
            onNotify(e instanceof Error ? e.message : String(e), 'error');
          }
        },
      },
      {
        text: '移除',
        style: 'destructive',
        onPress: async () => {
          try {
            const res = await deleteShortTermItemApi(topicId, item.id);
            await refresh();
            if (!res.topic) {
              setSubView({ kind: 'main' });
            } else {
              setTopicShortTerm(res.topic.short_term ?? []);
            }
            onNotify('已移除', 'success');
          } catch (e) {
            onNotify(e instanceof Error ? e.message : String(e), 'error');
          }
        },
      },
    ]);
  };

  if (subView.kind === 'global') {
    return (
      <ScreenShell
        title="全局记忆"
        onBack={() => setSubView({ kind: 'main' })}
        rightAction={
          <GlassIconButton
            size={42}
            strong
            disabled={saving}
            onPress={handleSaveGlobal}
            accessibilityLabel="保存全局记忆"
          >
            <Check size={20} color={theme.accentBlue} strokeWidth={2.4} />
          </GlassIconButton>
        }
      >
        <GroupSection>
          <InputRow
            title="内容"
            value={globalDraft}
            onChangeText={setGlobalDraft}
            multiline
            minHeight={280}
            isLast
          />
        </GroupSection>
      </ScreenShell>
    );
  }

  if (subView.kind === 'topic') {
    const existingId = subView.topicId;
    return (
      <ScreenShell
        title={existingId ? '编辑主题' : '新建主题'}
        onBack={() => setSubView({ kind: 'main' })}
        rightAction={
          <GlassIconButton
            size={42}
            strong
            disabled={saving || loadingTopic}
            onPress={handleSaveTopic}
            accessibilityLabel="保存主题"
          >
            <Check size={20} color={theme.accentBlue} strokeWidth={2.4} />
          </GlassIconButton>
        }
      >
        {loadingTopic ? (
          <ActivityIndicator size="small" color={theme.textTertiary} style={styles.loader} />
        ) : (
          <>
            <GroupSection>
              <InputRow title="名称" value={topicName} onChangeText={setTopicName} />
              <InputRow title="摘要" value={topicDesc} onChangeText={setTopicDesc} />
              <InputRow
                title="内容"
                value={topicContent}
                onChangeText={setTopicContent}
                multiline
                minHeight={220}
                isLast
              />
            </GroupSection>

            {existingId && topicShortTerm.length > 0 ? (
              <GroupSection title="短期观察">
                {topicShortTerm.map((item, idx) => (
                  <SettingRow
                    key={item.id}
                    title={item.title}
                    value={`${item.session_count}次 · ${item.score.toFixed(1)}`}
                    showChevron
                    isLast={idx === topicShortTerm.length - 1}
                    onPress={() => handleShortTermItemPress(existingId, item)}
                  />
                ))}
              </GroupSection>
            ) : null}

            {existingId ? (
              <GroupSection>
                <SettingRow
                  title="删除主题"
                  destructive
                  isLast
                  onPress={() => handleDeleteTopic(existingId)}
                />
              </GroupSection>
            ) : null}
          </>
        )}
      </ScreenShell>
    );
  }

  const memoryModelLabel =
    models.find((m) => m.id === memoryModelId)?.display_name ?? '跟随默认';
  const topics = overview?.topics ?? [];

  const modelOptions: SheetOption[] = [
    {
      key: '__default__',
      label: '跟随默认',
      selected: memoryModelId === null,
      onPress: () => onSelectMemoryModel(null),
    },
    ...models.map((m) => ({
      key: m.id,
      label: m.display_name,
      selected: memoryModelId === m.id,
      onPress: () => onSelectMemoryModel(m.id),
    })),
  ];

  return (
    <>
      <ScreenShell
        title="记忆"
        leftMode="menu"
        onBack={onOpenDrawer}
        rightAction={
          <GlassIconButton
            size={42}
            strong
            onPress={() => void openTopicEditor()}
            accessibilityLabel="新建主题"
          >
            <Plus size={20} color={theme.iconPrimary} strokeWidth={2.1} />
          </GlassIconButton>
        }
      >
        <GroupSection>
          <SettingRow
            title="长期记忆"
            right={
              <Switch
                value={enabled}
                onValueChange={handleToggleEnabled}
                trackColor={{ false: theme.border, true: theme.accentBlue }}
              />
            }
          />
          {models.length > 0 ? (
            <SettingRow
              title="记忆模型"
              value={memoryModelLabel}
              showChevron
              onPress={() => setShowModelPicker(true)}
            />
          ) : null}
          <SettingRow
            title="整理记忆"
            isLast
            right={
              <Pressable
                onPress={handleMaintenance}
                disabled={maintaining}
                style={[styles.actionPill, { backgroundColor: theme.pillMutedBg }]}
              >
                {maintaining ? (
                  <ActivityIndicator size="small" color={theme.textSecondary} />
                ) : (
                  <Text style={[styles.actionText, { color: theme.textPrimary }]}>立即整理</Text>
                )}
              </Pressable>
            }
          />
        </GroupSection>

        <GroupSection>
          <SettingRow title="全局记忆" showChevron isLast onPress={openGlobalEditor} />
        </GroupSection>

        <GroupSection title="主题">
          {loading ? (
            <ActivityIndicator size="small" color={theme.textTertiary} style={styles.loader} />
          ) : topics.length === 0 ? (
            <SettingRow title="暂无主题" isLast />
          ) : (
            topics.map((topic, idx) => {
              const badge =
                topic.tier === 'short_term'
                  ? '观察中'
                  : topic.short_term_count > 0
                    ? `短期 ${topic.short_term_count}`
                    : topic.reinforce_count > 0
                      ? `×${topic.reinforce_count}`
                      : undefined;
              return (
                <SettingRow
                  key={topic.id}
                  title={topic.name}
                  value={badge}
                  showChevron
                  isLast={idx === topics.length - 1}
                  onPress={() => void openTopicEditor(topic)}
                />
              );
            })
          )}
        </GroupSection>
      </ScreenShell>

      <ActionSheet
        visible={showModelPicker}
        title="记忆模型"
        options={modelOptions}
        onClose={() => setShowModelPicker(false)}
      />
    </>
  );
};

const styles = StyleSheet.create({
  loader: {
    paddingVertical: 28,
  },
  actionPill: {
    height: 32,
    paddingHorizontal: 13,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  actionText: {
    fontSize: 13.5,
    fontWeight: '500',
  },
});
