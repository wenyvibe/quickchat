import React, { useMemo, useState } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import { Check, Copy } from 'lucide-react-native';
import { useAppTheme } from '../theme/ThemeContext';
import { TYPOGRAPHY } from '../theme/tokens';
import { tokenizeCodeLine, type TokenType } from '../utils/highlight';

const MONO_FONT = Platform.select({ ios: 'Menlo', android: 'monospace', default: 'monospace' });

interface CodeBlockProps {
  language: string;
  code: string;
}

export const CodeBlock: React.FC<CodeBlockProps> = React.memo(({ language, code }) => {
  const { theme } = useAppTheme();
  const [copied, setCopied] = useState(false);

  const lines = useMemo(() => {
    const rawLines = code.replace(/\n$/, '').split('\n');
    // Skip expensive highlighting on huge blocks to keep scrolling silky at 60fps
    if (rawLines.length > 250) {
      return rawLines.map((l) => [{ type: 'plain' as TokenType, value: l }]);
    }
    return rawLines.map((l) => tokenizeCodeLine(l, language));
  }, [code, language]);

  const tokenColor = (type: TokenType): string => {
    switch (type) {
      case 'keyword':
        return theme.syntaxKeyword;
      case 'string':
        return theme.syntaxString;
      case 'comment':
        return theme.syntaxComment;
      case 'number':
        return theme.syntaxNumber;
      case 'function':
        return theme.syntaxFunction;
      case 'punctuation':
        return theme.syntaxPunctuation;
      default:
        return theme.textPrimary;
    }
  };

  const handleCopy = async () => {
    await Clipboard.setStringAsync(code);
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <View
      style={[
        styles.container,
        {
          backgroundColor: theme.codeBlockBg,
          borderColor: theme.codeBlockBorder,
        },
      ]}
    >
      <View
        style={[
          styles.header,
          {
            backgroundColor: theme.codeBlockHeaderBg,
            borderBottomColor: theme.codeBlockBorder,
          },
        ]}
      >
        <Text style={[styles.langText, { color: theme.textSecondary }]} numberOfLines={1}>
          {language || 'text'}
        </Text>
        <Pressable
          onPress={handleCopy}
          hitSlop={8}
          style={({ pressed }) => [styles.copyBtn, { opacity: pressed ? 0.6 : 1 }]}
        >
          {copied ? (
            <Check size={14} color={theme.success} strokeWidth={2.2} />
          ) : (
            <Copy size={14} color={theme.textSecondary} strokeWidth={1.9} />
          )}
          <Text style={[styles.copyLabel, { color: copied ? theme.success : theme.textSecondary }]}>
            {copied ? '已复制' : '复制'}
          </Text>
        </Pressable>
      </View>

      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.scrollContent}
      >
        <Text selectable style={styles.codeBlock}>
          {lines.map((tokens, lineIdx) => (
            <Text key={lineIdx}>
              {tokens.map((tok, tokIdx) => (
                <Text
                  key={tokIdx}
                  style={{
                    color: tokenColor(tok.type),
                    fontFamily: MONO_FONT,
                    fontSize: TYPOGRAPHY.codeBlockSize,
                    lineHeight: TYPOGRAPHY.codeBlockLineHeight,
                  }}
                >
                  {tok.value}
                </Text>
              ))}
              {lineIdx < lines.length - 1 ? '\n' : ''}
            </Text>
          ))}
        </Text>
      </ScrollView>
    </View>
  );
});

const styles = StyleSheet.create({
  container: {
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
    marginTop: 6,
    marginBottom: 14,
  },
  header: {
    height: 36,
    paddingHorizontal: 14,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  langText: {
    fontFamily: MONO_FONT,
    fontSize: 12,
    fontWeight: '500',
  },
  copyBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingVertical: 4,
    paddingHorizontal: 4,
  },
  copyLabel: {
    fontSize: 12,
    fontWeight: '500',
  },
  scrollContent: {
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  codeBlock: {
    fontFamily: MONO_FONT,
    fontSize: TYPOGRAPHY.codeBlockSize,
    lineHeight: TYPOGRAPHY.codeBlockLineHeight,
  },
});
