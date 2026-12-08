const HTML_DOCUMENT_RE = /<!doctype\s+html|<html[\s>]/i;
const HTML_SHELL_RE = /<head[\s>]|<body[\s>]/i;
const HTML_TAG_RE = /<[a-z!][\s\S]*>/i;
const INTERACTIVE_HTML_RE = /<script[\s>]|<style[\s>]|<canvas[\s>]|<svg[\s>]|<button[\s>]|<input[\s>]|<select[\s>]|<textarea[\s>]|addEventListener\s*\(|\son[a-z]+\s*=/i;
const RAW_QC_ARTIFACT_MAIN_RE = /<main\b(?=[^>]*\bclass\s*=\s*(?:"[^"]*\bqc-artifact\b[^"]*"|'[^']*\bqc-artifact\b[^']*'))[^>]*>/gi;
const RAW_HTML_DOCUMENT_START_RE = /<!doctype\s+html\b|<html[\s>]/gi;
const ARTIFACT_LANGUAGES = new Set([
  'artifact',
  'app',
  'html',
  'htm',
  'interactive',
  'quickchat-artifact',
  'webapp',
]);

const ARTIFACT_CSP = [
  "default-src 'none'",
  "img-src data: blob: http: https:",
  "media-src data: blob: http: https:",
  "font-src data: http: https:",
  "style-src 'unsafe-inline' http: https:",
  "script-src 'unsafe-inline'",
  "connect-src 'none'",
  "frame-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

const ARTIFACT_THEME_CSS = `
:root {
  color-scheme: dark;
  --qc-bg: #1e1e1e;
  --qc-panel: rgba(255, 255, 255, 0.05);
  --qc-panel-strong: rgba(255, 255, 255, 0.09);
  --qc-border: rgba(255, 255, 255, 0.1);
  --qc-border-strong: rgba(255, 255, 255, 0.18);
  --qc-text: #f2f2f2;
  --qc-body: #e4e4e4;
  --qc-muted: #969696;
  --qc-accent: #58a6ff;
  --qc-warn: #d99b2b;
  --qc-stage: rgba(255, 255, 255, 0.025);
  --qc-subtle: rgba(255, 255, 255, 0.04);
  --qc-stat: rgba(255, 255, 255, 0.035);
  --qc-input: #161616;
  --qc-scrollbar: rgba(255, 255, 255, 0.14);
  --qc-pad: clamp(14px, 2vw, 28px);
  --qc-gap: clamp(12px, 1.6vw, 20px);
  font-family: Inter, -apple-system, BlinkMacSystemFont, "PingFang SC", "Noto Sans CJK SC", "Microsoft YaHei", "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
  background: var(--qc-bg) !important;
  color: var(--qc-body) !important;
}
html,
body {
  width: 100% !important;
  min-width: 0 !important;
  min-height: 0 !important;
  margin: 0 !important;
  padding: 0 !important;
  overflow: hidden !important;
  background: var(--qc-bg) !important;
  color: var(--qc-body) !important;
  letter-spacing: 0 !important;
}
*,
*::before,
*::after {
  box-sizing: border-box !important;
}
body {
  line-height: 1.5 !important;
  max-width: 100% !important;
}
body > :first-child {
  width: 100% !important;
  max-width: 100% !important;
  min-width: 0 !important;
  margin-top: 0 !important;
}
body > :where(.app, #app, .container, .wrapper, .page, main, section, article) {
  max-width: 100% !important;
  min-width: 0 !important;
  margin-left: auto !important;
  margin-right: auto !important;
  background: transparent !important;
  border-color: transparent !important;
  box-shadow: none !important;
}
body > :where(.app, #app, .container, .wrapper, .page, main) {
  min-height: 0 !important;
}
body > :where(.card, .panel, .canvas, .demo, .visualization, .visualizer):only-child {
  background: transparent !important;
  border-color: transparent !important;
  box-shadow: none !important;
}
body :where(.app, .container, .wrapper, .page, main, section, article) {
  max-width: 100% !important;
  min-width: 0 !important;
}
body :where(.qc-artifact) {
  width: 100% !important;
  max-width: 100% !important;
  min-width: 0 !important;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: var(--qc-gap);
  padding: var(--qc-pad) !important;
  background: transparent !important;
  border: 0 !important;
  box-shadow: none !important;
}
body :where(.qc-artifact-header) {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px 16px;
  flex-wrap: wrap;
}
body :where(.qc-artifact-heading) {
  min-width: min(100%, 320px);
}
body :where(.qc-artifact-title) {
  margin: 0 !important;
  font-size: clamp(20px, 2vw, 28px) !important;
  font-weight: 700 !important;
  line-height: 1.15 !important;
}
body :where(.qc-artifact-subtitle) {
  margin: 6px 0 0 !important;
  color: var(--qc-muted) !important;
  font-size: 13px !important;
}
body :where(.qc-artifact-badge) {
  display: inline-flex;
  align-items: center;
  min-height: 28px;
  border-radius: 999px;
  border: 1px solid var(--qc-border);
  background: var(--qc-panel);
  color: var(--qc-body);
  padding: 4px 10px;
  font-size: 12px;
  white-space: nowrap;
}
body :where(.qc-step-demo) {
  --qc-pad: clamp(12px, 1.6vw, 22px);
  gap: clamp(10px, 1.4vw, 16px);
}
body :where(.qc-step-demo .qc-artifact-header) {
  align-items: center;
  margin-bottom: 0;
}
body :where(.qc-step-demo .qc-artifact-title) {
  font-size: clamp(18px, 1.7vw, 24px) !important;
}
body :where(.qc-step-demo .qc-artifact-subtitle) {
  max-width: 72ch;
  font-size: 12px !important;
}
body :where(.qc-step-demo .qc-artifact-layout) {
  grid-template-columns: minmax(0, 1fr);
  align-items: center;
}
body :where(.qc-step-stage) {
  width: 100%;
  min-height: clamp(220px, 34vw, 380px);
  display: grid;
  place-items: center;
  gap: 12px;
  overflow: hidden;
  border: 1px solid var(--qc-border) !important;
  border-radius: 8px !important;
  background: var(--qc-stage) !important;
  padding: clamp(12px, 2vw, 20px) !important;
}
body :where(.qc-step-stage > svg, .qc-step-stage > canvas) {
  max-width: 100%;
  max-height: min(360px, 48vh);
}
body :where(.qc-step-status) {
  display: flex;
  align-items: center;
  justify-content: center;
  flex-wrap: wrap;
  gap: 8px;
}
body :where(.qc-step-status > *, .qc-state-chip) {
  min-height: 26px;
  border: 1px solid var(--qc-border) !important;
  border-radius: 999px !important;
  background: var(--qc-subtle) !important;
  color: var(--qc-body) !important;
  padding: 4px 9px !important;
  font-size: 12px !important;
  line-height: 1.2 !important;
}
body :where(.qc-step-controls) {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-wrap: wrap;
  gap: 8px;
  margin: 0 auto;
}
body :where(.qc-step-caption) {
  max-width: 72ch;
  margin: 0 auto !important;
  color: var(--qc-muted) !important;
  font-size: 13px !important;
  text-align: center;
}
body :where(.qc-step-demo table) {
  font-size: 12px;
}
body :where(.qc-step-demo th, .qc-step-demo td) {
  padding: 4px 8px !important;
}
body :where(.qc-artifact-layout) {
  max-width: 100% !important;
  min-width: 0 !important;
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(260px, 360px);
  gap: clamp(14px, 2vw, 24px);
  align-items: stretch;
}
body :where(.qc-artifact-layout.qc-single),
body :where(.qc-artifact-layout[data-layout="single"]) {
  grid-template-columns: minmax(0, 1fr);
}
body :where(.qc-artifact-canvas) {
  max-width: 100% !important;
  min-width: 0 !important;
  min-height: 0;
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--qc-gap);
  overflow: hidden;
  background: transparent !important;
}
body :where(.qc-artifact-canvas > svg, .qc-artifact-canvas > canvas) {
  max-width: 100%;
  max-height: min(420px, 58vh);
}
body :where(.qc-artifact-side) {
  max-width: 100% !important;
  min-width: 0 !important;
  display: flex;
  flex-direction: column;
  gap: 12px;
  align-self: stretch;
}
body :where(.qc-artifact-panel) {
  border: 1px solid var(--qc-border) !important;
  border-radius: 8px !important;
  background: var(--qc-panel) !important;
  padding: 12px !important;
}
body :where(.qc-artifact-controls),
body :where(.controls, .actions, .toolbar) {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
}
body :where(.qc-artifact-stats),
body :where(.stats, .metrics) {
  display: flex;
  align-items: stretch;
  flex-wrap: wrap;
  gap: 8px;
}
body :where(.qc-artifact-stat) {
  min-width: 86px;
  border: 1px solid var(--qc-border) !important;
  border-radius: 8px !important;
  background: var(--qc-stat) !important;
  padding: 8px 10px !important;
}
body :where(.qc-artifact-log),
body :where(.log, .logs, .execution-log, .console-log, [data-role="log"], [data-qc-policy-hidden="true"]) {
  display: none !important;
}
body :where(.qc-artifact[data-allow-logs="true"] .qc-artifact-log, .qc-artifact[data-allow-logs="true"] .log, .qc-artifact[data-allow-logs="true"] .logs, .qc-artifact[data-allow-logs="true"] .execution-log, .qc-artifact[data-allow-logs="true"] .console-log, .qc-artifact[data-allow-logs="true"] [data-role="log"]) {
  display: block !important;
  max-height: 180px;
  overflow: auto;
  border: 1px solid var(--qc-border) !important;
  border-radius: 8px !important;
  background: var(--qc-subtle) !important;
}
body :where(.stage, .canvas, .visualization, .visualizer, .diagram, .graph, .viewport) {
  max-width: 100% !important;
  min-width: 0 !important;
  margin-left: auto;
  margin-right: auto;
}
body :where(h1, h2, h3, h4) {
  color: var(--qc-text) !important;
  letter-spacing: 0 !important;
  line-height: 1.2 !important;
}
body :where(p, li, label, span) {
  color: inherit;
}
body :where(a) {
  color: var(--qc-accent);
}
body :where(svg, canvas, img, video) {
  max-width: 100% !important;
}
body :where(button, input, select, textarea) {
  font: inherit !important;
}
body :where(button) {
  min-height: 34px;
  border: 1px solid var(--qc-border-strong) !important;
  border-radius: 8px !important;
  background: var(--qc-panel) !important;
  color: var(--qc-text) !important;
  padding: 6px 12px !important;
  cursor: pointer;
}
body :where(button:hover) {
  background: var(--qc-panel-strong) !important;
}
body :where(input, select, textarea) {
  border: 1px solid var(--qc-border) !important;
  border-radius: 8px !important;
  background: var(--qc-input) !important;
  color: var(--qc-text) !important;
  padding: 6px 10px !important;
}
body :where(.qc-step-controls button, .qc-step-button, .qc-artifact:not([data-allow-large-controls="true"]) .qc-artifact-controls button, .qc-artifact:not([data-allow-large-controls="true"]) .controls button, .qc-artifact:not([data-allow-large-controls="true"]) .actions button, .qc-artifact:not([data-allow-large-controls="true"]) .toolbar button) {
  width: auto !important;
  min-width: 0 !important;
  height: 32px !important;
  min-height: 32px !important;
  max-height: 36px !important;
  aspect-ratio: auto !important;
  display: inline-flex !important;
  align-items: center !important;
  justify-content: center !important;
  gap: 6px !important;
  padding: 4px 10px !important;
  font-size: 13px !important;
  line-height: 1 !important;
}
body :where(.qc-step-controls button svg, .qc-step-button svg, .qc-artifact:not([data-allow-large-controls="true"]) .qc-artifact-controls button svg, .qc-artifact:not([data-allow-large-controls="true"]) .controls button svg, .qc-artifact:not([data-allow-large-controls="true"]) .actions button svg, .qc-artifact:not([data-allow-large-controls="true"]) .toolbar button svg) {
  width: 16px !important;
  height: 16px !important;
  flex: none !important;
}
body :where(.qc-artifact[data-allow-inputs="false"] input, .qc-artifact[data-allow-inputs="false"] select, .qc-artifact[data-allow-inputs="false"] textarea, .qc-artifact[data-allow-inputs="false"] .source-input, .qc-artifact[data-allow-inputs="false"] .custom-input, .qc-artifact[data-allow-inputs="false"] .program-input, .qc-artifact[data-allow-inputs="false"] .input-editor, .qc-artifact[data-allow-inputs="false"] .input-panel) {
  display: none !important;
}
body :where(.qc-artifact[data-allow-autoplay="false"] input[type="range"], .qc-artifact[data-allow-autoplay="false"] .speed-control, .qc-artifact[data-allow-autoplay="false"] .speed-row, .qc-artifact[data-allow-autoplay="false"] .autoplay, .qc-artifact[data-allow-autoplay="false"] .auto-run, .qc-artifact[data-allow-autoplay="false"] .playback-controls, .qc-artifact[data-allow-autoplay="false"] [data-role="speed-control"], .qc-artifact[data-allow-autoplay="false"] [data-role="autoplay"], .qc-artifact[data-allow-autoplay="false"] button[aria-label*="自动"], .qc-artifact[data-allow-autoplay="false"] button[title*="自动"], .qc-artifact[data-allow-autoplay="false"] button[aria-label*="autoplay" i], .qc-artifact[data-allow-autoplay="false"] button[title*="autoplay" i], .qc-artifact[data-allow-autoplay="false"] button[aria-label*="speed" i], .qc-artifact[data-allow-autoplay="false"] button[title*="speed" i]) {
  display: none !important;
}
body :where(table) {
  border-collapse: collapse;
  color: var(--qc-body) !important;
}
body :where(th, td) {
  border-color: var(--qc-border) !important;
}
body::-webkit-scrollbar,
html::-webkit-scrollbar {
  width: 0 !important;
  height: 0 !important;
}
body :where(.qc-artifact[data-allow-logs="true"] .qc-artifact-log, .qc-artifact[data-allow-logs="true"] .log, .qc-artifact[data-allow-logs="true"] .logs)::-webkit-scrollbar {
  width: 6px;
  height: 6px;
}
body :where(.qc-artifact[data-allow-logs="true"] .qc-artifact-log, .qc-artifact[data-allow-logs="true"] .log, .qc-artifact[data-allow-logs="true"] .logs)::-webkit-scrollbar-thumb {
  background: var(--qc-scrollbar);
  border-radius: 999px;
}
@media (max-width: 760px) {
  body :where(.qc-artifact) {
    min-height: 0;
    padding: 14px 0 !important;
  }
  body :where(.qc-artifact-layout) {
    grid-template-columns: minmax(0, 1fr);
  }
  body :where(.qc-artifact-canvas) {
    min-height: 0;
  }
  body :where(.qc-artifact[data-allow-logs="true"] .qc-artifact-log, .qc-artifact[data-allow-logs="true"] .log, .qc-artifact[data-allow-logs="true"] .logs) {
    max-height: 150px;
  }
}
`;

export interface ArtifactSize {
  width: number;
  height: number;
}

export function fitArtifactToViewport(content: ArtifactSize, viewport: ArtifactSize) {
  if (![content.width, content.height, viewport.width, viewport.height].every((value) => Number.isFinite(value) && value > 0)) {
    return { scale: 0, x: 0, y: 0 };
  }
  const padding = Math.min(24, viewport.width / 4, viewport.height / 4);
  const scale = Math.min(
    (viewport.width - padding * 2) / content.width,
    (viewport.height - padding * 2) / content.height
  );
  return {
    scale,
    x: Math.max(0, (viewport.width - content.width * scale) / 2),
    y: Math.max(0, (viewport.height - content.height * scale) / 2),
  };
}

function artifactRuntimeScript(artifactId: string): string {
  return `<script data-quick-chat-artifact-runtime>
(() => {
  const artifactId = ${JSON.stringify(artifactId)};
  window.addEventListener('message', (event) => {
    if (event.source !== window.parent || event.data?.type !== 'quick-chat-artifact-theme' || event.data.artifactId !== artifactId) return;
    const theme = event.data.theme;
    if (theme !== 'light' && theme !== 'dark') return;
    document.documentElement.dataset.theme = theme;
  });
  const POLICY_HIDDEN_ATTR = 'data-qc-policy-hidden';
  let lastWidth = 0;
  let lastHeight = 0;
  let scheduled = false;

  const cleanText = (value) => String(value || '').replace(/\\s+/g, ' ').trim();
  const isElement = (value) => value instanceof HTMLElement;
  const getRoot = () => document.querySelector('.qc-artifact') || document.body;
  const optedIn = (root, attr) => isElement(root) && root.getAttribute(attr) === 'true';
  const optedOut = (root, attr) => isElement(root) && root.getAttribute(attr) === 'false';
  const signatureOf = (element) => {
    if (!isElement(element)) return '';
    const className = typeof element.className === 'string' ? element.className : '';
    return cleanText([element.id, className, element.getAttribute('role'), element.getAttribute('data-role')].join(' '));
  };
  const hideElement = (element) => {
    if (!isElement(element) || element.classList.contains('qc-policy-keep')) return;
    element.setAttribute(POLICY_HIDDEN_ATTR, 'true');
    element.hidden = true;
    element.style.setProperty('display', 'none', 'important');
  };
  const hideNearestControl = (control, root) => {
    if (!isElement(control)) return;
    let target = control;
    let node = control.parentElement;
    let depth = 0;
    while (node && node !== root && node !== document.body && depth < 4) {
      const signature = signatureOf(node);
      const controlCount = node.querySelectorAll('input, select, textarea').length;
      const buttonCount = node.querySelectorAll('button').length;
      const shortText = cleanText(node.textContent).length < 180;
      if (/(^|[\\s_-])(field|input|source|program|editor|speed|slider|custom|form)([\\s_-]|$)/i.test(signature) || (controlCount === 1 && buttonCount === 0 && shortText)) {
        target = node;
      }
      if (/(^|[\\s_-])(controls|toolbar|actions)([\\s_-]|$)/i.test(signature) && buttonCount > 0) break;
      node = node.parentElement;
      depth += 1;
    }
    hideElement(target);
  };
  const compactButton = (button) => {
    if (!isElement(button)) return;
    button.style.setProperty('width', 'auto', 'important');
    button.style.setProperty('min-width', '0', 'important');
    button.style.setProperty('height', '32px', 'important');
    button.style.setProperty('min-height', '32px', 'important');
    button.style.setProperty('max-height', '36px', 'important');
    button.style.setProperty('aspect-ratio', 'auto', 'important');
    button.style.setProperty('display', 'inline-flex', 'important');
    button.style.setProperty('align-items', 'center', 'important');
    button.style.setProperty('justify-content', 'center', 'important');
    button.style.setProperty('gap', '6px', 'important');
    button.style.setProperty('padding', '4px 10px', 'important');
    button.style.setProperty('font-size', '13px', 'important');
    button.querySelectorAll('svg').forEach((icon) => {
      if (!isElement(icon)) return;
      icon.style.setProperty('width', '16px', 'important');
      icon.style.setProperty('height', '16px', 'important');
      icon.style.setProperty('flex', 'none', 'important');
    });
  };
  const applyArtifactPolicy = () => {
    const root = getRoot();
    if (!root) return;

    if (!optedIn(root, 'data-allow-logs')) {
      root.querySelectorAll('.qc-artifact-log, .log, .logs, .execution-log, .console-log, [data-role="log"]').forEach(hideElement);
      root.querySelectorAll('section, aside, footer, div').forEach((element) => {
        if (element === root || !isElement(element)) return;
        const signature = signatureOf(element);
        const leadingText = cleanText(element.textContent).slice(0, 140);
        const looksLikeLog = /(^|[\\s_-])(log|logs|console|trace|transcript|execution-log|console-log)([\\s_-]|$)/i.test(signature) || /(运行日志|控制台运行日志|执行日志|execution log|console log|event log|transcript)/i.test(leadingText);
        if (looksLikeLog) hideElement(element);
      });
    }

    // 交互控件默认可见（完整小程序），仅当 artifact 显式声明 data-allow-*="false" 时才隐藏
    if (optedOut(root, 'data-allow-inputs')) {
      root.querySelectorAll('input:not([type="range"]), select, textarea').forEach((control) => hideNearestControl(control, root));
      root.querySelectorAll('.source-input, .custom-input, .program-input, .input-editor, .input-panel').forEach(hideElement);
    }

    if (optedOut(root, 'data-allow-autoplay')) {
      root.querySelectorAll('input[type="range"], .speed-control, .speed-row, .autoplay, .auto-run, .playback-controls, [data-role="speed-control"], [data-role="autoplay"]').forEach((control) => hideNearestControl(control, root));
      root.querySelectorAll('button').forEach((button) => {
        const label = cleanText([button.textContent, button.getAttribute('aria-label'), button.getAttribute('title')].join(' '));
        if (/(自动|自动运行|播放|autoplay|auto run|run automatically|speed|速度)/i.test(label)) hideElement(button);
      });
    }

    if (!optedIn(root, 'data-allow-large-controls')) {
      root.querySelectorAll('.qc-step-controls button, .qc-step-button, .qc-artifact-controls button, .controls button, .actions button, .toolbar button').forEach(compactButton);
    }
  };
  const measure = () => {
    const body = document.body;
    const html = document.documentElement;
    if (!body || !html) return;
    let rectRight = 0;
    const rectBottom = Array.from(body.children).reduce((bottom, child) => {
      const rect = child.getBoundingClientRect();
      rectRight = Math.max(rectRight, rect.right);
      return Math.max(bottom, rect.bottom);
    }, 0);
    const width = Math.ceil(Math.max(rectRight, body.scrollWidth, body.offsetWidth, html.clientWidth));
    // html.scrollHeight 至少等于 iframe 视口高度，不能用它当内容高度，
    // 否则全屏和缩放后产生的留白会被反复算回应用尺寸。
    const height = Math.ceil(Math.max(
      rectBottom,
      body.scrollHeight,
      body.offsetHeight,
      1
    ));
    if (Math.abs(width - lastWidth) < 2 && Math.abs(height - lastHeight) < 2) return;
    lastWidth = width;
    lastHeight = height;
    window.parent.postMessage({ type: 'quick-chat-artifact-size', artifactId, width, height }, '*');
  };
  const run = () => {
    scheduled = false;
    applyArtifactPolicy();
    measure();
  };
  const schedule = () => {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(run);
  };
  window.addEventListener('load', schedule);
  window.addEventListener('resize', schedule);
  if ('ResizeObserver' in window) {
    const observer = new ResizeObserver(schedule);
    observer.observe(document.documentElement);
    if (document.body) observer.observe(document.body);
  }
  if ('MutationObserver' in window && document.body) {
    const observer = new MutationObserver(schedule);
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });
  }
  schedule();
  setTimeout(schedule, 100);
  setTimeout(schedule, 500);
})();
</script>`;
}

const ARTIFACT_LIGHT_THEME_VARIABLES = `
  color-scheme: light;
  --qc-bg: #ffffff;
  --qc-panel: rgba(24, 24, 27, 0.035);
  --qc-panel-strong: rgba(24, 24, 27, 0.065);
  --qc-border: rgba(24, 24, 27, 0.12);
  --qc-border-strong: rgba(24, 24, 27, 0.22);
  --qc-text: #202024;
  --qc-body: #33333b;
  --qc-muted: #64646f;
  --qc-accent: #44617f;
  --qc-warn: #946200;
  --qc-stage: rgba(24, 24, 27, 0.025);
  --qc-subtle: rgba(24, 24, 27, 0.04);
  --qc-stat: rgba(24, 24, 27, 0.035);
  --qc-input: #f6f6f8;
  --qc-scrollbar: rgba(24, 24, 27, 0.18);
`;

function artifactHead(theme: 'light' | 'dark'): string {
  const lightSelector = theme === 'light'
    ? ':root[data-theme="light"], :root:not([data-theme])'
    : ':root[data-theme="light"]';
  return [
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<meta http-equiv="Content-Security-Policy" content="${ARTIFACT_CSP}">`,
    `<style data-quick-chat-artifact-theme>${ARTIFACT_THEME_CSS}\n${lightSelector} {${ARTIFACT_LIGHT_THEME_VARIABLES}}</style>`,
  ].join('\n');
}

export function normalizeArtifactLanguage(language: string): string {
  return language.trim().toLowerCase();
}

export function isRenderableHtmlArtifact(code: string, language: string): boolean {
  const normalizedLanguage = normalizeArtifactLanguage(language);
  if (!ARTIFACT_LANGUAGES.has(normalizedLanguage)) return false;

  const trimmed = code.trim();
  if (trimmed.length < 80 || !HTML_TAG_RE.test(trimmed)) return false;

  if (HTML_DOCUMENT_RE.test(trimmed)) return true;
  if (normalizedLanguage === 'artifact' || normalizedLanguage === 'quickchat-artifact') {
    return HTML_SHELL_RE.test(trimmed) || INTERACTIVE_HTML_RE.test(trimmed);
  }

  return HTML_SHELL_RE.test(trimmed) || INTERACTIVE_HTML_RE.test(trimmed);
}

export type ArtifactContentSegment =
  | { type: 'markdown'; content: string }
  | { type: 'artifact'; content: string; language: string };

type TextRange = {
  start: number;
  end: number;
};

function getMarkdownFenceRanges(content: string): TextRange[] {
  const ranges: TextRange[] = [];
  const openingFenceRe = /(^|\n)([ \t]{0,3})(`{3,}|~{3,})[^\n]*(?:\n|$)/g;
  let openingMatch: RegExpExecArray | null;

  while ((openingMatch = openingFenceRe.exec(content)) !== null) {
    const fencePrefix = openingMatch[1];
    const fence = openingMatch[3];
    const marker = fence[0];
    const fenceStart = openingMatch.index + fencePrefix.length;
    const closeFenceRe = new RegExp(`(^|\\n)[ \\t]{0,3}\\${marker}{${fence.length},}[ \\t]*(?:\\n|$)`, 'g');
    closeFenceRe.lastIndex = openingFenceRe.lastIndex;

    const closingMatch = closeFenceRe.exec(content);
    const fenceEnd = closingMatch ? closeFenceRe.lastIndex : content.length;
    ranges.push({ start: fenceStart, end: fenceEnd });
    openingFenceRe.lastIndex = fenceEnd;
  }

  return ranges;
}

function isIndexInRanges(index: number, ranges: TextRange[]): boolean {
  return ranges.some((range) => index >= range.start && index < range.end);
}

function findMatchingTagEnd(content: string, start: number, tagName: string): number {
  const tagRe = new RegExp(`<\\/?${tagName}\\b[^>]*>`, 'gi');
  tagRe.lastIndex = start;

  let depth = 0;
  let match: RegExpExecArray | null;
  while ((match = tagRe.exec(content)) !== null) {
    if (match[0].startsWith('</')) {
      depth -= 1;
    } else {
      depth += 1;
    }

    if (depth === 0) {
      return tagRe.lastIndex;
    }
  }

  return -1;
}

function extendWithTrailingExecutableBlocks(content: string, end: number): number {
  let cursor = end;

  while (cursor < content.length) {
    const match = content
      .slice(cursor)
      .match(/^\s*<(script|style)\b[\s\S]*?<\/\1>/i);

    if (!match) break;
    cursor += match[0].length;
  }

  return cursor;
}

function getRawArtifactCandidates(content: string, fenceRanges: TextRange[]): TextRange[] {
  const candidates: TextRange[] = [];

  const documentStartRe = new RegExp(RAW_HTML_DOCUMENT_START_RE.source, RAW_HTML_DOCUMENT_START_RE.flags);
  let documentMatch: RegExpExecArray | null;
  while ((documentMatch = documentStartRe.exec(content)) !== null) {
    const start = documentMatch.index;
    if (isIndexInRanges(start, fenceRanges)) continue;

    const closeIndex = content.toLowerCase().indexOf('</html>', start);
    if (closeIndex === -1) continue;

    const end = closeIndex + '</html>'.length;
    const candidate = content.slice(start, end);
    if (isRenderableHtmlArtifact(candidate, 'html')) {
      candidates.push({ start, end });
      documentStartRe.lastIndex = end;
    }
  }

  const artifactMainRe = new RegExp(RAW_QC_ARTIFACT_MAIN_RE.source, RAW_QC_ARTIFACT_MAIN_RE.flags);
  let artifactMatch: RegExpExecArray | null;
  while ((artifactMatch = artifactMainRe.exec(content)) !== null) {
    const start = artifactMatch.index;
    if (isIndexInRanges(start, fenceRanges)) continue;

    const mainEnd = findMatchingTagEnd(content, start, 'main');
    if (mainEnd === -1) continue;

    const end = extendWithTrailingExecutableBlocks(content, mainEnd);
    const candidate = content.slice(start, end);
    if (isRenderableHtmlArtifact(candidate, 'html')) {
      candidates.push({ start, end });
      artifactMainRe.lastIndex = end;
    }
  }

  return candidates.sort((a, b) => a.start - b.start || b.end - a.end);
}

export function splitRenderableHtmlArtifacts(content: string): ArtifactContentSegment[] {
  const fenceRanges = getMarkdownFenceRanges(content);
  const candidates = getRawArtifactCandidates(content, fenceRanges);
  const segments: ArtifactContentSegment[] = [];
  let cursor = 0;

  for (const candidate of candidates) {
    if (candidate.start < cursor) continue;

    if (candidate.start > cursor) {
      segments.push({
        type: 'markdown',
        content: content.slice(cursor, candidate.start),
      });
    }

    segments.push({
      type: 'artifact',
      content: content.slice(candidate.start, candidate.end).trim(),
      language: 'html',
    });
    cursor = candidate.end;
  }

  if (cursor < content.length) {
    segments.push({
      type: 'markdown',
      content: content.slice(cursor),
    });
  }

  return segments.filter((segment) => segment.content.length > 0);
}
function injectIntoHead(documentHtml: string, addition: string): string {
  if (/<\/head>/i.test(documentHtml)) {
    return documentHtml.replace(/<\/head>/i, `${addition}\n</head>`);
  }

  if (/<head[\s>]/i.test(documentHtml)) {
    return documentHtml.replace(/<head([^>]*)>/i, `<head$1>\n${addition}`);
  }

  if (/<html[\s>]/i.test(documentHtml)) {
    return documentHtml.replace(/<html([^>]*)>/i, `<html$1>\n<head>\n${addition}\n</head>`);
  }

  return `<!doctype html>\n<html>\n<head>\n${addition}\n</head>\n<body>\n${documentHtml}\n</body>\n</html>`;
}

function injectRuntime(documentHtml: string, runtime: string): string {
  if (/<\/body>/i.test(documentHtml)) {
    return documentHtml.replace(/<\/body>/i, `${runtime}\n</body>`);
  }

  if (/<\/html>/i.test(documentHtml)) {
    return documentHtml.replace(/<\/html>/i, `${runtime}\n</html>`);
  }

  return `${documentHtml}\n${runtime}`;
}

export function buildArtifactSrcDoc(code: string, artifactId = 'quick-chat-artifact', theme: 'light' | 'dark' = 'dark'): string {
  const trimmed = code.trim();
  const head = artifactHead(theme);
  const runtime = artifactRuntimeScript(artifactId);

  if (HTML_DOCUMENT_RE.test(trimmed) || HTML_SHELL_RE.test(trimmed)) {
    return injectRuntime(injectIntoHead(trimmed, head), runtime);
  }

  return `<!doctype html>\n<html>\n<head>\n${head}\n</head>\n<body>\n${trimmed}\n${runtime}\n</body>\n</html>`;
}
