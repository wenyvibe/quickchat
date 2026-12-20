// Electron 和 Worker 共用的 OpenAI 兼容流解析器，不依赖运行时 API。
export interface ToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
  extra_content?: Record<string, unknown>;
}

function hasCompleteArguments(call: ToolCall): boolean {
  try {
    JSON.parse(call.function.arguments);
    return true;
  } catch {
    return false;
  }
}

export class ToolCallAccumulator {
  private readonly calls: Array<{ index: number; call: ToolCall }> = [];
  private readonly byId = new Map<string, ToolCall>();
  private readonly activeByIndex = new Map<number, ToolCall>();

  get size(): number {
    return this.calls.length;
  }

  merge(deltas: unknown): void {
    if (!Array.isArray(deltas)) return;
    for (const delta of deltas) {
      if (!delta || typeof delta !== 'object') continue;
      const index = typeof delta.index === 'number' ? delta.index : 0;
      const id = typeof delta.id === 'string' ? delta.id : '';
      const name = typeof delta.function?.name === 'string' ? delta.function.name : '';

      // Gemini 的并行调用可能省略或复用 index。不同 ID 必须分开，
      // 后续只有 index 的参数分片则属于该位置最近一次调用。
      let call = this.byId.get(id) ?? this.activeByIndex.get(index);
      const differentId = id && call?.id && id !== call.id;
      // 两个标识都缺失时，只在完整参数之后开启新的具名调用。
      const nextAnonymous = !id && delta.index == null && name && call?.function.name && hasCompleteArguments(call);
      if (!call || differentId || nextAnonymous) {
        call = { id: '', type: 'function', function: { name: '', arguments: '' } };
        this.calls.push({ index, call });
      }
      this.activeByIndex.set(index, call);
      if (id) {
        call.id = id;
        this.byId.set(id, call);
      }
      if (name) call.function.name = name;
      if (typeof delta.function?.arguments === 'string') {
        call.function.arguments += delta.function.arguments;
      }
      if (delta.extra_content && typeof delta.extra_content === 'object') {
        call.extra_content = delta.extra_content;
      }
    }
  }

  toArray(): ToolCall[] {
    // 相同 index 按到达顺序保留，确保首个调用的 thought_signature 仍在原位。
    let nextId = 0;
    return this.calls.sort((a, b) => a.index - b.index).map(({ call }) => {
      if (call.id) return call;
      while (this.byId.has(`call_${nextId}`)) nextId++;
      return { ...call, id: `call_${nextId++}` };
    });
  }
}
