import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Alert, BackHandler, StyleSheet, Switch, Text, View } from 'react-native';
import { Check, MessageSquarePlus, Plus, Trash2 } from 'lucide-react-native';
import { useAppTheme } from '../theme/ThemeContext';
import { GlassIconButton } from '../components/GlassSurface';
import { MarkdownView } from '../components/MarkdownView';
import { GroupSection, InputRow, ScreenShell, SettingRow } from '../components/ScreenChrome';
import { deleteSkillApi, fetchSkillContent, saveSkillApi } from '../services/cloud';
import type { SkillMeta } from '../types';

interface SkillsScreenProps {
  skills: SkillMeta[];
  onRefreshSkills: () => Promise<void>;
  onUseSkill: (skill: SkillMeta, content: string) => void;
  onNotify: (text: string, kind?: 'info' | 'error' | 'success') => void;
  onOpenDrawer: () => void;
  onSubViewChange?: (inSubView: boolean) => void;
}

type SkillView =
  | { kind: 'list' }
  | { kind: 'detail'; skill: SkillMeta; content: string; loading: boolean }
  | { kind: 'create' };

export const SkillsScreen: React.FC<SkillsScreenProps> = ({
  skills,
  onRefreshSkills,
  onUseSkill,
  onNotify,
  onOpenDrawer,
  onSubViewChange,
}) => {
  const { theme } = useAppTheme();
  const [view, setView] = useState<SkillView>({ kind: 'list' });

  useEffect(() => {
    onSubViewChange?.(view.kind !== 'list');
  }, [view.kind, onSubViewChange]);

  useEffect(() => {
    if (view.kind === 'list') return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      setView({ kind: 'list' });
      return true;
    });
    return () => sub.remove();
  }, [view.kind]);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [content, setContent] = useState('');
  const [disableAuto, setDisableAuto] = useState(false);
  const [saving, setSaving] = useState(false);

  const openDetail = async (skill: SkillMeta) => {
    setView({ kind: 'detail', skill, content: '', loading: true });
    try {
      const md = await fetchSkillContent(skill.id);
      setView({ kind: 'detail', skill, content: md, loading: false });
    } catch (e) {
      onNotify(e instanceof Error ? e.message : String(e), 'error');
      setView({ kind: 'detail', skill, content: '', loading: false });
    }
  };

  const openCreate = () => {
    setName('');
    setDescription('');
    setContent('');
    setDisableAuto(false);
    setView({ kind: 'create' });
  };

  const handleSave = async () => {
    if (!name.trim() || !content.trim()) {
      onNotify('请填写名称与内容', 'error');
      return;
    }
    setSaving(true);
    try {
      await saveSkillApi({
        name: name.trim(),
        description: description.trim(),
        content,
        disableModelInvocation: disableAuto,
      });
      await onRefreshSkills();
      setView({ kind: 'list' });
      onNotify('已创建', 'success');
    } catch (e) {
      onNotify(e instanceof Error ? e.message : String(e), 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = (skill: SkillMeta) => {
    Alert.alert('删除 Skill', skill.name, [
      { text: '取消', style: 'cancel' },
      {
        text: '删除',
        style: 'destructive',
        onPress: async () => {
          try {
            await deleteSkillApi(skill.id);
            await onRefreshSkills();
            setView({ kind: 'list' });
            onNotify('已删除', 'success');
          } catch (e) {
            onNotify(e instanceof Error ? e.message : String(e), 'error');
          }
        },
      },
    ]);
  };

  if (view.kind === 'create') {
    return (
      <ScreenShell
        title="新建 Skill"
        onBack={() => setView({ kind: 'list' })}
        rightAction={
          <GlassIconButton
            size={42}
            strong
            disabled={saving}
            onPress={handleSave}
            accessibilityLabel="保存 Skill"
          >
            <Check size={20} color={theme.accentBlue} strokeWidth={2.4} />
          </GlassIconButton>
        }
      >
        <GroupSection>
          <InputRow title="名称" value={name} onChangeText={setName} />
          <InputRow title="描述" value={description} onChangeText={setDescription} />
          <SettingRow
            title="仅手动调用"
            right={
              <Switch
                value={disableAuto}
                onValueChange={setDisableAuto}
                trackColor={{ false: theme.border, true: theme.accentBlue }}
              />
            }
          />
          <InputRow
            title="内容"
            value={content}
            onChangeText={setContent}
            multiline
            minHeight={220}
            isLast
          />
        </GroupSection>
      </ScreenShell>
    );
  }

  if (view.kind === 'detail') {
    // Strip YAML frontmatter when rendering clean Markdown preview
    const cleanBody = view.content.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '').trim();
    return (
      <ScreenShell
        title={view.skill.name}
        onBack={() => setView({ kind: 'list' })}
        rightAction={
          <View style={styles.detailActions}>
            <GlassIconButton
              size={42}
              strong
              disabled={view.loading || !view.content}
              onPress={() => onUseSkill(view.skill, view.content)}
              accessibilityLabel="在对话中使用"
            >
              <MessageSquarePlus size={19} color={theme.accentBlue} strokeWidth={2} />
            </GlassIconButton>
            <GlassIconButton
              size={42}
              strong
              onPress={() => handleDelete(view.skill)}
              accessibilityLabel="删除 Skill"
            >
              <Trash2 size={18} color={theme.danger} strokeWidth={1.9} />
            </GlassIconButton>
          </View>
        }
      >
        <View style={[styles.previewCard, { backgroundColor: theme.cardBg }]}>
          {view.loading ? (
            <ActivityIndicator size="small" color={theme.textTertiary} style={styles.loader} />
          ) : (
            <MarkdownView content={cleanBody || view.content} />
          )}
        </View>
      </ScreenShell>
    );
  }

  return (
    <ScreenShell
      title="Skills"
      leftMode="menu"
      onBack={onOpenDrawer}
      rightAction={
        <GlassIconButton
          size={42}
          strong
          onPress={openCreate}
          accessibilityLabel="新建 Skill"
        >
          <Plus size={20} color={theme.iconPrimary} strokeWidth={2.1} />
        </GlassIconButton>
      }
    >
      {skills.length === 0 ? (
        <Text style={[styles.empty, { color: theme.textTertiary }]}>暂无 Skill</Text>
      ) : (
        <GroupSection>
          {skills.map((skill, idx) => (
            <SettingRow
              key={skill.id}
              title={skill.name}
              showChevron
              isLast={idx === skills.length - 1}
              onPress={() => void openDetail(skill)}
            />
          ))}
        </GroupSection>
      )}
    </ScreenShell>
  );
};

const styles = StyleSheet.create({
  empty: {
    fontSize: 15,
    textAlign: 'center',
    paddingVertical: 40,
  },
  loader: {
    paddingVertical: 32,
  },
  detailActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  previewCard: {
    borderRadius: 16,
    padding: 18,
  },
});
