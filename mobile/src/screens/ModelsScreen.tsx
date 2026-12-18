import React, { useEffect, useState } from 'react';
import { Alert, BackHandler, StyleSheet, Switch, Text } from 'react-native';
import { Check, Plus } from 'lucide-react-native';
import { useAppTheme } from '../theme/ThemeContext';
import { GlassIconButton } from '../components/GlassSurface';
import { GroupSection, InputRow, ScreenShell, SettingRow } from '../components/ScreenChrome';
import { thinkingLevelOnEdit } from '../../../shared/thinkingEfforts';
import { createUuid } from '../utils/uuid';
import type { ModelConfig, UUID } from '../types';

interface ModelsScreenProps {
  models: ModelConfig[];
  onSaveModel: (model: ModelConfig) => Promise<void>;
  onDeleteModel: (id: UUID) => Promise<void>;
  onNotify: (text: string, kind?: 'info' | 'error' | 'success') => void;
  onOpenDrawer: () => void;
  onSubViewChange?: (inSubView: boolean) => void;
}

export const ModelsScreen: React.FC<ModelsScreenProps> = ({
  models,
  onSaveModel,
  onDeleteModel,
  onNotify,
  onOpenDrawer,
  onSubViewChange,
}) => {
  const { theme } = useAppTheme();
  const [editing, setEditing] = useState<ModelConfig | 'new' | null>(null);

  useEffect(() => {
    onSubViewChange?.(editing !== null);
  }, [editing, onSubViewChange]);

  useEffect(() => {
    if (editing === null) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      setEditing(null);
      return true;
    });
    return () => sub.remove();
  }, [editing]);
  const [displayName, setDisplayName] = useState('');
  const [modelId, setModelId] = useState('');
  const [apiEndpoint, setApiEndpoint] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [temperature, setTemperature] = useState('0.7');
  const [supportsVision, setSupportsVision] = useState(false);
  const [isDefault, setIsDefault] = useState(false);
  const [saving, setSaving] = useState(false);

  const openEditor = (model: ModelConfig | 'new') => {
    setEditing(model);
    if (model === 'new') {
      setDisplayName('');
      setModelId('');
      setApiEndpoint('https://openrouter.ai/api/v1/');
      setApiKey('');
      setTemperature('0.7');
      setSupportsVision(true);
      setIsDefault(models.length === 0);
    } else {
      setDisplayName(model.display_name);
      setModelId(model.model_id);
      setApiEndpoint(model.api_endpoint ?? '');
      setApiKey('');
      setTemperature(String(model.temperature ?? 0.7));
      setSupportsVision(Boolean(model.supports_vision));
      setIsDefault(Boolean(model.is_default));
    }
  };

  const handleSave = async () => {
    if (!displayName.trim() || !modelId.trim() || !apiEndpoint.trim()) {
      onNotify('请填写名称、模型 ID 与地址', 'error');
      return;
    }
    const existing = editing !== 'new' ? editing : null;
    if (!existing && !apiKey.trim()) {
      onNotify('请填写 API Key', 'error');
      return;
    }
    const parsedTemp = Number.parseFloat(temperature);
    const now = Date.now();
    const payload: ModelConfig = {
      id: existing?.id ?? createUuid(),
      provider: existing?.provider ?? 'openai_compatible',
      display_name: displayName.trim(),
      model_id: modelId.trim(),
      api_endpoint: apiEndpoint.trim(),
      api_key: apiKey.trim() || existing?.api_key || '',
      temperature: Number.isFinite(parsedTemp) ? parsedTemp : 0.7,
      max_tokens: existing?.max_tokens ?? null,
      top_p: existing?.top_p ?? 1.0,
      thinking_level: thinkingLevelOnEdit(existing, modelId, apiEndpoint),
      supports_vision: supportsVision,
      is_default: isDefault,
      created_at: existing?.created_at ?? now,
      updated_at: now,
    };

    setSaving(true);
    try {
      await onSaveModel(payload);
      setEditing(null);
      onNotify('已保存', 'success');
    } catch (e) {
      onNotify(e instanceof Error ? e.message : String(e), 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = (model: ModelConfig) => {
    Alert.alert('删除模型', model.display_name, [
      { text: '取消', style: 'cancel' },
      {
        text: '删除',
        style: 'destructive',
        onPress: async () => {
          try {
            await onDeleteModel(model.id);
            setEditing(null);
            onNotify('已删除', 'success');
          } catch (e) {
            onNotify(e instanceof Error ? e.message : String(e), 'error');
          }
        },
      },
    ]);
  };

  if (editing !== null) {
    const isExisting = editing !== 'new';
    return (
      <ScreenShell
        title={isExisting ? '编辑模型' : '新建模型'}
        onBack={() => setEditing(null)}
        rightAction={
          <GlassIconButton
            size={42}
            strong
            disabled={saving}
            onPress={handleSave}
            accessibilityLabel="保存模型"
          >
            <Check size={20} color={theme.accentBlue} strokeWidth={2.4} />
          </GlassIconButton>
        }
      >
        <GroupSection>
          <InputRow
            title="名称"
            value={displayName}
            onChangeText={setDisplayName}
            placeholder="Gemini 3 Flash"
          />
          <InputRow
            title="模型 ID"
            value={modelId}
            onChangeText={setModelId}
            placeholder="google/gemini-3-flash-preview"
          />
          <InputRow
            title="API 地址"
            value={apiEndpoint}
            onChangeText={setApiEndpoint}
            placeholder="https://openrouter.ai/api/v1/"
            keyboardType="url"
          />
          <InputRow
            title="API Key"
            value={apiKey}
            onChangeText={setApiKey}
            placeholder={isExisting ? '留空保持不变' : 'sk-...'}
            secureTextEntry
          />
          <InputRow
            title="Temperature"
            value={temperature}
            onChangeText={setTemperature}
            placeholder="0.7"
            keyboardType="decimal-pad"
            isLast
          />
        </GroupSection>

        <GroupSection>
          <SettingRow
            title="支持视觉"
            right={
              <Switch
                value={supportsVision}
                onValueChange={setSupportsVision}
                trackColor={{ false: theme.border, true: theme.accentBlue }}
              />
            }
          />
          <SettingRow
            title="设为默认"
            isLast
            right={
              <Switch
                value={isDefault}
                onValueChange={setIsDefault}
                trackColor={{ false: theme.border, true: theme.accentBlue }}
              />
            }
          />
        </GroupSection>

        {isExisting ? (
          <GroupSection>
            <SettingRow
              title="删除模型"
              destructive
              isLast
              onPress={() => handleDelete(editing)}
            />
          </GroupSection>
        ) : null}
      </ScreenShell>
    );
  }

  return (
    <ScreenShell
      title="模型"
      leftMode="menu"
      onBack={onOpenDrawer}
      rightAction={
        <GlassIconButton
          size={42}
          strong
          onPress={() => openEditor('new')}
          accessibilityLabel="新建模型"
        >
          <Plus size={20} color={theme.iconPrimary} strokeWidth={2.1} />
        </GlassIconButton>
      }
    >
      {models.length === 0 ? (
        <Text style={[styles.empty, { color: theme.textTertiary }]}>暂无模型</Text>
      ) : (
        <GroupSection>
          {models.map((m, idx) => (
            <SettingRow
              key={m.id}
              title={m.display_name}
              value={m.is_default ? '默认' : undefined}
              showChevron
              isLast={idx === models.length - 1}
              onPress={() => openEditor(m)}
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
});
