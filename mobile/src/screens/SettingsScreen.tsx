import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { useAppTheme } from '../theme/ThemeContext';
import {
  GroupSection,
  InputRow,
  ScreenShell,
  SettingRow,
  useScrollInputIntoView,
} from '../components/ScreenChrome';
import { ActionSheet, type SheetOption } from '../components/ActionSheet';
import {
  fetchAppSetting,
  saveAppSetting,
  testCloudConnection,
} from '../services/cloud';
import type { CloudConfig, ModelConfig, ThemeMode } from '../types';

interface SettingsScreenProps {
  cloudConfig: CloudConfig;
  models: ModelConfig[];
  visionModelId: string | null;
  memoryModelId: string | null;
  onSaveCloudConfig: (config: CloudConfig) => Promise<void>;
  onSelectVisionModel: (id: string | null) => void;
  onSelectMemoryModel: (id: string | null) => void;
  onOpenModels: () => void;
  onNotify: (text: string, kind?: 'info' | 'error' | 'success') => void;
  onBack: () => void;
}

export const SettingsScreen: React.FC<SettingsScreenProps> = ({
  cloudConfig,
  models,
  visionModelId,
  memoryModelId,
  onSaveCloudConfig,
  onSelectVisionModel,
  onSelectMemoryModel,
  onOpenModels,
  onNotify,
  onBack,
}) => {
  const { theme, mode, setMode } = useAppTheme();
  const [baseUrl, setBaseUrl] = useState(cloudConfig.baseUrl);
  const [authToken, setAuthToken] = useState(cloudConfig.authToken);
  const [testing, setTesting] = useState(false);
  const [savingCloud, setSavingCloud] = useState(false);

  const [tavilyKey, setTavilyKey] = useState('');
  const [savingTavily, setSavingTavily] = useState(false);

  const [pickerKind, setPickerKind] = useState<'vision' | 'memory' | null>(null);

  useEffect(() => {
    setBaseUrl(cloudConfig.baseUrl);
    setAuthToken(cloudConfig.authToken);
  }, [cloudConfig.baseUrl, cloudConfig.authToken]);

  useEffect(() => {
    fetchAppSetting('tavily_api_key')
      .then((v) => setTavilyKey(v ?? ''))
      .catch(() => {});
  }, []);

  const visionModels = models.filter((m) => m.supports_vision);
  const visionLabel =
    visionModels.find((m) => m.id === visionModelId)?.display_name ?? '自动';
  const memoryLabel =
    models.find((m) => m.id === memoryModelId)?.display_name ?? '跟随默认';

  const handleTest = async () => {
    setTesting(true);
    try {
      const res = await testCloudConnection(baseUrl, authToken);
      if (res.ok) {
        onNotify(`连接成功 (${res.latencyMs}ms)`, 'success');
      } else {
        onNotify(res.error ?? '连接失败', 'error');
      }
    } finally {
      setTesting(false);
    }
  };

  const handleSaveCloud = async () => {
    if (!baseUrl.trim() || !authToken.trim()) {
      onNotify('请填写地址与令牌', 'error');
      return;
    }
    setSavingCloud(true);
    try {
      const res = await testCloudConnection(baseUrl, authToken);
      if (!res.ok) {
        onNotify(res.error ?? '连接失败', 'error');
        return;
      }
      await onSaveCloudConfig({ baseUrl: baseUrl.trim(), authToken: authToken.trim() });
      onNotify('云端配置已保存', 'success');
    } catch (e) {
      onNotify(e instanceof Error ? e.message : String(e), 'error');
    } finally {
      setSavingCloud(false);
    }
  };

  const handleSaveTavily = async () => {
    setSavingTavily(true);
    try {
      await saveAppSetting('tavily_api_key', tavilyKey.trim());
      onNotify('已保存', 'success');
    } catch (e) {
      onNotify(e instanceof Error ? e.message : String(e), 'error');
    } finally {
      setSavingTavily(false);
    }
  };

  const pickerOptions: SheetOption[] =
    pickerKind === 'vision'
      ? [
          {
            key: '__auto__',
            label: '自动',
            selected: visionModelId === null,
            onPress: () => onSelectVisionModel(null),
          },
          ...visionModels.map((m) => ({
            key: m.id,
            label: m.display_name,
            selected: visionModelId === m.id,
            onPress: () => onSelectVisionModel(m.id),
          })),
        ]
      : pickerKind === 'memory'
        ? [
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
          ]
        : [];

  return (
    <>
      <ScreenShell title="设置" onBack={onBack}>
        {/* 外观 */}
        <GroupSection title="外观">
          <SettingRow
            title="主题"
            isLast
            right={
              <View style={[styles.segment, { backgroundColor: theme.pillMutedBg }]}>
                {(['light', 'dark'] as ThemeMode[]).map((t) => {
                  const active = mode === t;
                  return (
                    <Pressable
                      key={t}
                      onPress={() => setMode(t)}
                      style={[
                        styles.segmentBtn,
                        active && { backgroundColor: theme.cardBg },
                      ]}
                    >
                      <Text
                        style={[
                          styles.segmentText,
                          {
                            color: active ? theme.textHeading : theme.textTertiary,
                            fontWeight: active ? '600' : '400',
                          },
                        ]}
                      >
                        {t === 'light' ? '浅色' : '深色'}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            }
          />
        </GroupSection>

        {/* 云端 */}
        <GroupSection title="云端">
          <InputRow
            title="Worker 地址"
            value={baseUrl}
            onChangeText={setBaseUrl}
            placeholder="https://quick-chat-api.xxx.workers.dev"
            keyboardType="url"
          />
          <InputRow
            title="访问令牌"
            value={authToken}
            onChangeText={setAuthToken}
            placeholder="AUTH_TOKEN"
            secureTextEntry
          />
          <SettingRow
            title="连接"
            isLast
            right={
              <View style={styles.btnGroup}>
                <Pressable
                  onPress={handleTest}
                  disabled={testing || savingCloud}
                  style={[styles.secondaryBtn, { backgroundColor: theme.pillMutedBg }]}
                >
                  {testing ? (
                    <ActivityIndicator size="small" color={theme.textSecondary} />
                  ) : (
                    <Text style={[styles.btnText, { color: theme.textPrimary }]}>测试</Text>
                  )}
                </Pressable>
                <Pressable
                  onPress={handleSaveCloud}
                  disabled={testing || savingCloud}
                  style={[styles.primaryBtn, { backgroundColor: theme.primaryButtonBg }]}
                >
                  {savingCloud ? (
                    <ActivityIndicator size="small" color={theme.primaryButtonText} />
                  ) : (
                    <Text style={[styles.btnText, { color: theme.primaryButtonText }]}>保存</Text>
                  )}
                </Pressable>
              </View>
            }
          />
        </GroupSection>

        {/* 模型 */}
        <GroupSection title="模型">
          <SettingRow
            title="模型管理"
            value={`${models.length}`}
            showChevron
            onPress={onOpenModels}
            isLast={visionModels.length === 0 && models.length === 0}
          />
          {visionModels.length > 0 ? (
            <SettingRow
              title="图片解析模型"
              value={visionLabel}
              showChevron
              onPress={() => setPickerKind('vision')}
              isLast={models.length === 0}
            />
          ) : null}
          {models.length > 0 ? (
            <SettingRow
              title="记忆模型"
              value={memoryLabel}
              showChevron
              onPress={() => setPickerKind('memory')}
              isLast
            />
          ) : null}
        </GroupSection>

        {/* 联网搜索 */}
        <GroupSection title="联网搜索">
          <TavilyKeyRow
            value={tavilyKey}
            saving={savingTavily}
            onChangeText={setTavilyKey}
            onSave={handleSaveTavily}
          />
        </GroupSection>

        {/* 关于 */}
        <GroupSection title="关于">
          <SettingRow title="版本" value="0.1.0" isLast />
        </GroupSection>
      </ScreenShell>

      <ActionSheet
        visible={pickerKind !== null}
        title={pickerKind === 'vision' ? '图片解析模型' : '记忆模型'}
        options={pickerOptions}
        onClose={() => setPickerKind(null)}
      />
    </>
  );
};

interface TavilyKeyRowProps {
  value: string;
  saving: boolean;
  onChangeText: (v: string) => void;
  onSave: () => void;
}

const TavilyKeyRow: React.FC<TavilyKeyRowProps> = ({
  value,
  saving,
  onChangeText,
  onSave,
}) => {
  const { theme } = useAppTheme();
  const { inputRef, onFocus, onBlur } = useScrollInputIntoView();

  return (
    <View style={styles.inlineActionRow}>
      <Text style={[styles.inlineLabel, { color: theme.textPrimary }]}>Tavily Key</Text>
      <View style={styles.inlineControls}>
        <TextInput
          ref={inputRef}
          value={value}
          onChangeText={onChangeText}
          onFocus={onFocus}
          onBlur={onBlur}
          placeholder="tvly-..."
          placeholderTextColor={theme.textPlaceholder}
          secureTextEntry
          autoCapitalize="none"
          autoCorrect={false}
          style={[
            styles.inlineInput,
            { backgroundColor: theme.inputBg, color: theme.textPrimary },
          ]}
        />
        <Pressable
          onPress={onSave}
          disabled={saving}
          style={[styles.primaryBtn, { backgroundColor: theme.primaryButtonBg }]}
        >
          <Text style={[styles.btnText, { color: theme.primaryButtonText }]}>保存</Text>
        </Pressable>
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  segment: {
    flexDirection: 'row',
    borderRadius: 10,
    padding: 3,
    gap: 2,
  },
  segmentBtn: {
    paddingHorizontal: 14,
    height: 30,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  segmentText: {
    fontSize: 13.5,
  },
  btnGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  secondaryBtn: {
    height: 34,
    paddingHorizontal: 14,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryBtn: {
    height: 34,
    paddingHorizontal: 15,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  btnText: {
    fontSize: 13.5,
    fontWeight: '600',
  },
  inlineActionRow: {
    paddingHorizontal: 16,
    paddingVertical: 12,
    gap: 8,
  },
  inlineLabel: {
    fontSize: 14.5,
    fontWeight: '500',
  },
  inlineControls: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  inlineInput: {
    flex: 1,
    height: 40,
    borderRadius: 11,
    paddingHorizontal: 12,
    fontSize: 14.5,
  },
});
