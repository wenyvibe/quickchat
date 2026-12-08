import React, { useState } from 'react';
import { isElectron } from '@/services/bridge';
import {
  getCloudConfig,
  migrateLocalDataToCloud,
  saveCloudConfig,
  testCloudConnection,
  type BackendMode,
  type CloudConnectionStatus,
} from '@/services/cloud';
import { Card, Row, SectionTitle } from './controls';

interface CloudBackendSettingsProps {
  onBackendChanged?: () => Promise<void> | void;
}

export const CloudBackendSettings: React.FC<CloudBackendSettingsProps> = ({ onBackendChanged }) => {
  const initial = getCloudConfig();
  const [mode, setMode] = useState<BackendMode>(initial.mode);
  const [baseUrl, setBaseUrl] = useState(initial.baseUrl);
  const [authToken, setAuthToken] = useState(initial.authToken);

  const [isTesting, setIsTesting] = useState(false);
  const [testResult, setTestResult] = useState<CloudConnectionStatus | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);
  const [isMigrating, setIsMigrating] = useState(false);

  const handleTest = async () => {
    setIsTesting(true);
    setStatusMsg(null);
    try {
      const result = await testCloudConnection(baseUrl, authToken);
      setTestResult(result);
    } finally {
      setIsTesting(false);
    }
  };

  const handleSave = async () => {
    setStatusMsg(null);
    if (mode === 'cloud') {
      if (!baseUrl.trim() || !authToken.trim()) {
        setStatusMsg({ kind: 'error', text: '启用云端模式前请先填写 Worker 地址与访问令牌' });
        return;
      }
      setIsSaving(true);
      try {
        const result = await testCloudConnection(baseUrl, authToken);
        setTestResult(result);
        if (!result.ok) {
          setStatusMsg({ kind: 'error', text: result.error ?? '云端连通性校验未通过，未切换模式' });
          return;
        }
        saveCloudConfig({ mode: 'cloud', baseUrl, authToken });
        await onBackendChanged?.();
        setStatusMsg({ kind: 'success', text: '已切换到 Cloudflare 云端后端并重新加载数据' });
      } catch (e) {
        setStatusMsg({ kind: 'error', text: `应用云端配置失败：${String(e)}` });
      } finally {
        setIsSaving(false);
      }
      return;
    }

    setIsSaving(true);
    try {
      saveCloudConfig({ mode: 'local', baseUrl, authToken });
      await onBackendChanged?.();
      setStatusMsg({ kind: 'success', text: '已切换回本地 SQLite 模式' });
    } catch (e) {
      setStatusMsg({ kind: 'error', text: `切换本地模式失败：${String(e)}` });
    } finally {
      setIsSaving(false);
    }
  };

  const handleMigrate = async () => {
    if (!baseUrl.trim() || !authToken.trim()) {
      setStatusMsg({ kind: 'error', text: '请先填写 Worker 地址与访问令牌后再执行迁移' });
      return;
    }
    setIsMigrating(true);
    setStatusMsg(null);
    try {
      const counts = await migrateLocalDataToCloud(baseUrl, authToken);
      setStatusMsg({
        kind: 'success',
        text: `迁移完成：会话 ${counts.conversations}、消息 ${counts.messages}、模型 ${counts.models}、主题记忆 ${counts.memoryTopics}、Skills ${counts.skills}`,
      });
    } catch (e) {
      setStatusMsg({ kind: 'error', text: `迁移失败：${String(e)}` });
    } finally {
      setIsMigrating(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <SectionTitle>数据存储后端</SectionTitle>
        <Card>
          <Row title="运行模式">
            <div className="flex rounded-lg border border-border bg-bg p-0.5">
              {(['local', 'cloud'] as const).map((item) => (
                <button
                  key={item}
                  type="button"
                  aria-pressed={mode === item}
                  onClick={() => {
                    setMode(item);
                    setStatusMsg(null);
                  }}
                  className={`rounded-md px-3.5 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
                    mode === item
                      ? 'bg-surface-hover text-text-primary'
                      : 'text-text-tertiary hover:text-text-secondary'
                  }`}
                >
                  {item === 'local' ? '本地 SQLite' : 'Cloudflare 云端'}
                </button>
              ))}
            </div>
          </Row>

          <div className="space-y-3.5 px-4 py-3.5">
            <div>
              <label className="block text-xs font-semibold text-text-primary mb-1.5">
                Worker 地址
              </label>
              <input
                type="url"
                value={baseUrl}
                onChange={(e) => {
                  setBaseUrl(e.target.value);
                  setTestResult(null);
                  setStatusMsg(null);
                }}
                placeholder="https://quick-chat-api.<subdomain>.workers.dev 或 http://127.0.0.1:8787"
                autoComplete="off"
                spellCheck={false}
                className="h-10 w-full rounded-lg border border-border bg-bg px-3 font-mono text-xs text-text-secondary placeholder:text-text-muted outline-none transition-all focus:border-border-hover"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-text-primary mb-1.5">
                访问令牌（AUTH_TOKEN）
              </label>
              <input
                type="password"
                value={authToken}
                onChange={(e) => {
                  setAuthToken(e.target.value);
                  setTestResult(null);
                  setStatusMsg(null);
                }}
                placeholder="通过 wrangler secret put AUTH_TOKEN 设置的个人令牌"
                autoComplete="off"
                spellCheck={false}
                className="h-10 w-full rounded-lg border border-border bg-bg px-3 font-mono text-xs text-text-secondary placeholder:text-text-muted outline-none transition-all focus:border-border-hover"
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <button
                type="button"
                onClick={handleTest}
                disabled={isTesting || isSaving || !baseUrl.trim()}
                className="h-9 rounded-lg border border-border bg-bg px-3.5 text-xs font-medium text-text-secondary transition-colors hover:border-border-hover hover:bg-surface-hover hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
              >
                {isTesting ? '检测中…' : '测试连接'}
              </button>

              <button
                type="button"
                onClick={handleSave}
                disabled={isSaving || isTesting}
                className="h-9 rounded-lg bg-accent px-4 text-xs font-semibold text-on-accent transition-colors hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
              >
                {isSaving ? '应用中…' : '保存并应用'}
              </button>
            </div>

            {testResult && (
              <div
                className={`rounded-lg border px-3 py-2 text-xs ${
                  testResult.ok
                    ? 'border-emerald-500/25 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                    : 'border-red-500/25 bg-red-500/10 text-danger'
                }`}
              >
                {testResult.ok ? (
                  <span>
                    连接成功（{testResult.latencyMs} ms · D1 正常 · R2 正常 · 鉴权通过）
                  </span>
                ) : (
                  <span>{testResult.error ?? '连接失败'}</span>
                )}
              </div>
            )}

            {statusMsg && (
              <p
                className={`text-xs ${statusMsg.kind === 'error' ? 'text-danger' : 'text-success'}`}
                aria-live="polite"
              >
                {statusMsg.text}
              </p>
            )}
          </div>
        </Card>
      </div>

      {isElectron() && (
        <div>
          <SectionTitle>数据迁移</SectionTitle>
          <Card>
            <div className="flex flex-wrap items-center justify-between gap-4 px-4 py-3.5">
              <div className="min-w-0 flex-1 space-y-1">
                <div className="text-sm font-semibold text-text-primary">
                  将本地数据导入 Cloudflare
                </div>
                <p className="text-xs leading-relaxed text-text-tertiary">
                  把当前桌面端 SQLite 聊天记录、模型配置、全局与主题记忆、Skills 幂等上传到上方配置的 Worker（图片与附件自动转存至 R2）。
                </p>
              </div>
              <button
                type="button"
                onClick={handleMigrate}
                disabled={isMigrating || !baseUrl.trim() || !authToken.trim()}
                className="h-9 shrink-0 rounded-lg border border-border bg-bg px-3.5 text-xs font-semibold text-text-primary transition-colors hover:border-border-hover hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
              >
                {isMigrating ? '迁移中…' : '一键导入云端'}
              </button>
            </div>
          </Card>
        </div>
      )}

      <div>
        <SectionTitle>架构说明</SectionTitle>
        <Card>
          <div className="space-y-1.5 px-4 py-3.5 text-xs leading-relaxed text-text-tertiary">
            <p>• 聊天记录、模型配置（AES-GCM 加密 Key）、长期记忆与 Skills 均存于 Cloudflare D1。</p>
            <p>• 图片与文件附件存于 Cloudflare R2，返回短时签名链接，不占用数据库行空间。</p>
            <p>• 桌面端与未来独立的移动端 UI 共用同一套 Worker API（详见仓库 docs/CLOUDFLARE_SETUP.md 与 worker/API.md）。</p>
          </div>
        </Card>
      </div>
    </div>
  );
};

export default React.memo(CloudBackendSettings);
