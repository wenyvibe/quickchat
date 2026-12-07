import React, { useState } from 'react';
import type { ModelConfig } from '@/types/types';

interface ModelFormProps {
  initial?: ModelConfig | null;
  /** 新建模型时预填的字段（如从某个 endpoint/api-key 分类下添加） */
  prefill?: { api_key?: string; api_endpoint?: string | null; copy_api_key_from_model_id?: string | null } | null;
  onSave: (config: ModelConfig) => void;
  onCancel: () => void;
}

export const ModelForm: React.FC<ModelFormProps> = ({ initial, prefill, onSave, onCancel }) => {
  const [modelId, setModelId] = useState(initial?.model_id || '');
  const [displayName, setDisplayName] = useState(initial?.display_name || '');
  const [apiKey, setApiKey] = useState(initial?.api_key || prefill?.api_key || '');
  const [apiEndpoint, setApiEndpoint] = useState(initial?.api_endpoint || prefill?.api_endpoint || '');
  const [temperature, setTemperature] = useState(initial?.temperature ?? 0.6);
  // null = 不限制（请求不发 max_tokens，由 provider 取模型默认最大输出）；新模型默认不限制
  const [maxTokens, setMaxTokens] = useState<number | null>(initial?.max_tokens ?? null);
  const [topP, setTopP] = useState(initial?.top_p ?? 1.0);
  const [isDefault, setIsDefault] = useState(initial?.is_default || false);
  const [supportsVision, setSupportsVision] = useState(initial?.supports_vision ?? false);
  const [errors, setErrors] = useState<Record<string, string>>({});

  const hasExistingServerKey = Boolean(initial?.has_api_key || prefill?.copy_api_key_from_model_id);

  const validate = (): boolean => {
    const errs: Record<string, string> = {};
    if (!modelId.trim()) errs.modelId = '模型 ID 不能为空';
    if (!displayName.trim()) errs.displayName = '显示名称不能为空';
    if (!apiKey.trim() && !hasExistingServerKey) errs.apiKey = 'API Key 不能为空';
    if (!apiEndpoint.trim()) errs.apiEndpoint = 'API Endpoint 不能为空';
    setErrors(errs);
    return Object.keys(errs).length === 0;
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!validate()) return;

    const now = Date.now();
    const config: ModelConfig = {
      id: initial?.id || crypto.randomUUID(),
      provider: 'openai_compatible',
      model_id: modelId.trim(),
      display_name: displayName.trim(),
      api_key: apiKey.trim(),
      ...(prefill?.copy_api_key_from_model_id
        ? { copy_api_key_from_model_id: prefill.copy_api_key_from_model_id }
        : {}),
      api_endpoint: apiEndpoint.trim() || null,
      temperature: Math.max(0, Math.min(2, temperature)),
      // 非正数或留空一律归一化为 null（不限制）
      max_tokens: maxTokens != null && maxTokens > 0 ? Math.floor(maxTokens) : null,
      top_p: Math.max(0, Math.min(1, topP)),
      thinking_level: modelId.includes('gemini-3') ? 'MEDIUM' : null,
      supports_vision: supportsVision,
      is_default: isDefault,
      created_at: initial?.created_at ?? now,
      updated_at: now,
    };

    onSave(config);
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      {/* Model ID */}
      <div>
        <label className="block text-xs font-bold text-text-secondary mb-1.5">模型 ID</label>
        <input
          value={modelId}
          onChange={e => setModelId(e.target.value)}
          placeholder="gemini-3-flash-preview / anthropic/claude-sonnet-4"
          className="w-full bg-surface text-text-secondary text-sm placeholder:text-text-muted px-3 py-2.5 rounded-lg border border-border focus:border-border-hover outline-none transition-all"
        />
        {errors.modelId && <p className="mt-1 text-[11px] text-danger">{errors.modelId}</p>}
      </div>

      {/* Display Name */}
      <div>
        <label className="block text-xs font-bold text-text-secondary mb-1.5">显示名称</label>
        <input
          value={displayName}
          onChange={e => setDisplayName(e.target.value)}
          placeholder="给模型起个名字"
          className="w-full bg-surface text-text-secondary text-sm placeholder:text-text-muted px-3 py-2.5 rounded-lg border border-border focus:border-border-hover outline-none transition-all"
        />
        {errors.displayName && <p className="mt-1 text-[11px] text-danger">{errors.displayName}</p>}
      </div>

      {/* API Key */}
      <div>
        <label className="block text-xs font-bold text-text-secondary mb-1.5">API Key</label>
        <input
          type="password"
          value={apiKey}
          onChange={e => setApiKey(e.target.value)}
          placeholder="sk-..."
          className="w-full bg-surface text-text-secondary text-sm placeholder:text-text-muted px-3 py-2.5 rounded-lg border border-border focus:border-border-hover outline-none transition-all"
        />
        {errors.apiKey && <p className="mt-1 text-[11px] text-danger">{errors.apiKey}</p>}
      </div>

      {/* API Endpoint */}
      <div>
        <label className="block text-xs font-bold text-text-secondary mb-1.5">
          API Endpoint
        </label>
        <input
          value={apiEndpoint}
          onChange={e => setApiEndpoint(e.target.value)}
          placeholder="https://api.openai.com/v1 / https://openrouter.ai/api/v1/"
          className="w-full bg-surface text-text-secondary text-sm placeholder:text-text-muted px-3 py-2.5 rounded-lg border border-border focus:border-border-hover outline-none transition-all"
        />
        {errors.apiEndpoint && <p className="mt-1 text-[11px] text-danger">{errors.apiEndpoint}</p>}
      </div>

      {/* Parameters */}
      <div className="grid grid-cols-3 gap-3">
        <div>
          <label className="block text-xs font-bold text-text-secondary mb-1.5">Temperature</label>
          <input
            type="number"
            min={0}
            max={2}
            step={0.1}
            value={temperature}
            onChange={e => setTemperature(parseFloat(e.target.value) || 0)}
            className="w-full bg-surface text-text-secondary text-sm px-3 py-2.5 rounded-lg border border-border focus:border-border-hover outline-none transition-all"
          />
        </div>
        <div>
          <label className="block text-xs font-bold text-text-secondary mb-1.5">Max Tokens</label>
          <input
            type="number"
            min={1}
            step={1}
            value={maxTokens ?? ''}
            placeholder="不限制"
            onChange={e => {
              const raw = e.target.value.trim();
              const parsed = parseInt(raw, 10);
              setMaxTokens(raw === '' || Number.isNaN(parsed) ? null : parsed);
            }}
            className="w-full bg-surface text-text-secondary text-sm placeholder:text-text-muted px-3 py-2.5 rounded-lg border border-border focus:border-border-hover outline-none transition-all"
          />
          <p className="mt-1 text-[11px] text-text-muted">留空 = 不限制，跟随模型最大输出</p>
        </div>
        <div>
          <label className="block text-xs font-bold text-text-secondary mb-1.5">Top-P</label>
          <input
            type="number"
            min={0}
            max={1}
            step={0.05}
            value={topP}
            onChange={e => setTopP(parseFloat(e.target.value) || 0)}
            className="w-full bg-surface text-text-secondary text-sm px-3 py-2.5 rounded-lg border border-border focus:border-border-hover outline-none transition-all"
          />
        </div>
      </div>

      {/* Supports Vision */}
      <label className="flex items-center gap-2 cursor-pointer">
        <input
          type="checkbox"
          checked={supportsVision}
          onChange={e => setSupportsVision(e.target.checked)}
          className="w-4 h-4 rounded border-border text-accent focus:ring-accent"
        />
        <span className="text-xs font-semibold text-text-secondary">支持图片输入 (Vision)</span>
        <span className="text-[11px] text-text-muted">— 勾选后该模型可接收图片并直接理解</span>
      </label>

      {/* Default */}
      <label className="flex items-center gap-2 cursor-pointer">
        <input
          type="checkbox"
          checked={isDefault}
          onChange={e => setIsDefault(e.target.checked)}
          className="w-4 h-4 rounded border-border text-accent focus:ring-accent"
        />
        <span className="text-xs font-semibold text-text-secondary">设为默认模型</span>
      </label>

      {/* Actions */}
      <div className="flex items-center justify-end gap-2 pt-2">
        <button
          type="button"
          onClick={onCancel}
          className="px-4 py-2 text-sm text-text-tertiary hover:text-text-secondary hover:bg-surface rounded-lg transition-colors cursor-pointer"
        >
          取消
        </button>
        <button
          type="submit"
          className="px-5 py-2 text-sm font-semibold text-on-accent bg-accent hover:bg-accent-hover rounded-lg transition-colors cursor-pointer"
        >
          {initial ? '保存修改' : '添加模型'}
        </button>
      </div>
    </form>
  );
};

export default ModelForm;
