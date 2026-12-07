import React, { useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAppTheme } from '../theme/ThemeContext';
import { InputRow, GroupSection } from '../components/ScreenChrome';
import { testCloudConnection } from '../services/cloud';
import type { CloudConfig } from '../types';

interface SetupScreenProps {
  initialConfig: CloudConfig;
  onConnected: (config: CloudConfig) => Promise<void>;
}

/**
 * Minimal first-run cloud connection screen: title + 2 clean inputs + 1 action button.
 */
export const SetupScreen: React.FC<SetupScreenProps> = ({ initialConfig, onConnected }) => {
  const { theme } = useAppTheme();
  const insets = useSafeAreaInsets();
  const [baseUrl, setBaseUrl] = useState(initialConfig.baseUrl);
  const [authToken, setAuthToken] = useState(initialConfig.authToken);
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleConnect = async () => {
    setError(null);
    setConnecting(true);
    try {
      const result = await testCloudConnection(baseUrl, authToken);
      if (!result.ok) {
        setError(result.error ?? '连接失败');
        return;
      }
      await onConnected({ baseUrl: baseUrl.trim(), authToken: authToken.trim() });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setConnecting(false);
    }
  };

  return (
    <KeyboardAvoidingView
      style={[
        styles.root,
        {
          backgroundColor: theme.groupedBg,
          paddingTop: insets.top + 36,
          paddingBottom: Math.max(insets.bottom, 24),
        },
      ]}
      behavior="padding"
    >
      <View style={styles.inner}>
        <Text style={[styles.title, { color: theme.textHeading }]}>Quick Chat</Text>

        <GroupSection>
          <InputRow
            title="Worker 地址"
            value={baseUrl}
            onChangeText={(v) => {
              setBaseUrl(v);
              setError(null);
            }}
            placeholder="https://quick-chat-api.xxx.workers.dev"
            keyboardType="url"
          />
          <InputRow
            title="访问令牌"
            value={authToken}
            onChangeText={(v) => {
              setAuthToken(v);
              setError(null);
            }}
            placeholder="AUTH_TOKEN"
            secureTextEntry
            isLast
          />
        </GroupSection>

        {error ? (
          <Text style={[styles.errorText, { color: theme.danger }]}>{error}</Text>
        ) : null}

        <Pressable
          onPress={handleConnect}
          disabled={connecting || !baseUrl.trim() || !authToken.trim()}
          style={({ pressed }) => [
            styles.btn,
            {
              backgroundColor: theme.primaryButtonBg,
              opacity: connecting || !baseUrl.trim() || !authToken.trim() ? 0.45 : pressed ? 0.85 : 1,
            },
          ]}
        >
          {connecting ? (
            <ActivityIndicator size="small" color={theme.primaryButtonText} />
          ) : (
            <Text style={[styles.btnText, { color: theme.primaryButtonText }]}>连接</Text>
          )}
        </Pressable>
      </View>
    </KeyboardAvoidingView>
  );
};

const styles = StyleSheet.create({
  root: {
    flex: 1,
    justifyContent: 'center',
    paddingHorizontal: 20,
  },
  inner: {
    gap: 18,
  },
  title: {
    fontSize: 28,
    fontWeight: '700',
    letterSpacing: -0.5,
    paddingHorizontal: 6,
  },
  errorText: {
    fontSize: 13.5,
    paddingHorizontal: 8,
  },
  btn: {
    height: 50,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  btnText: {
    fontSize: 16,
    fontWeight: '600',
  },
});
