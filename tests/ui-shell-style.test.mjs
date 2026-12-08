import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

async function source(path) {
  return readFile(new URL(`../${path}`, import.meta.url), 'utf8');
}

test('app shell chrome is owned by the app layout', async () => {
  const appLayout = await source('src/components/layout/AppLayout.tsx');

  assert.match(appLayout, /AppMenuBar/);
  assert.doesNotMatch(appLayout, /\['文件', '编辑', '查看', '窗口', '帮助'\]/);
  assert.doesNotMatch(appLayout, /aria-label="后退"/);
  assert.doesNotMatch(appLayout, /aria-label="前进"/);
  assert.match(appLayout, /appWindow\.minimize/);
  assert.match(appLayout, /appWindow\.toggleMaximize/);
  assert.match(appLayout, /appWindow\.close/);
});

test('sidebar keeps quick-chat actions without unrelated sections', async () => {
  const sidebar = await source('src/components/sidebar/Sidebar.tsx');
  const conversationItem = await source('src/components/sidebar/ConversationItem.tsx');
  const conversationList = await source('src/components/sidebar/ConversationList.tsx');

  assert.match(sidebar, /SearchBar/);
  assert.doesNotMatch(sidebar, /Agent/);
  assert.doesNotMatch(sidebar, /插件/);
  assert.doesNotMatch(sidebar, /自动化/);
  assert.doesNotMatch(sidebar, /项目/);
  assert.doesNotMatch(conversationItem, /bg-accent/);
  assert.doesNotMatch(conversationList, /开启新的灵感/);
  assert.doesNotMatch(conversationList, /AI 对话/);
});

test('composer keeps model, thinking and send controls without extra status chrome', async () => {
  const composer = await source('src/components/chat/ChatInputFooter.tsx');
  const sendButton = await source('src/components/chat/SendButton.tsx');
  const modelSelector = await source('src/components/chat/ModelSelector.tsx');
  const thinkingSelector = await source('src/components/chat/ThinkingLevelSelector.tsx');

  assert.match(composer, /ModelSelector/);
  assert.match(composer, /ThinkingLevelSelector/);
  assert.match(composer, /SendButton/);
  assert.doesNotMatch(composer, /Ready/);
  assert.doesNotMatch(sendButton, /bg-accent/);
  assert.match(sendButton, /opacity-45/);
  assert.match(sendButton, /cursor-not-allowed/);
  assert.match(modelSelector, /h-8/);
  assert.match(thinkingSelector, /h-8/);
  assert.match(composer, /rounded-2xl/);
  assert.match(composer, /focus-within:shadow-composer-focus/);
  assert.match(modelSelector, /cursor-pointer/);
  assert.match(thinkingSelector, /cursor-pointer/);
  assert.match(modelSelector, /className=\{`group flex h-8 items-center gap-1\.5 rounded-full px-3/);
  assert.match(thinkingSelector, /className=\{`group flex h-8 items-center gap-1\.5 rounded-full px-3/);
  assert.match(modelSelector, /bg-transparent text-text-tertiary hover:bg-surface-hover/);
  assert.match(thinkingSelector, /bg-transparent text-text-tertiary hover:bg-surface-hover/);
  assert.doesNotMatch(modelSelector, /border border-\[rgba\(255,255,255,0\.16\)\]/);
  assert.doesNotMatch(thinkingSelector, /border border-\[rgba\(255,255,255,0\.16\)\]/);
  assert.match(modelSelector, /className=\{`group w-full flex items-center justify-between gap-1\.5 px-3 py-2\.5 rounded-2xl text-left transition-colors cursor-pointer/);
  assert.match(thinkingSelector, /className=\{`group w-full flex items-center justify-between gap-1\.5 px-3 py-2\.5 rounded-2xl text-left transition-colors cursor-pointer/);
  assert.match(modelSelector, /role="menu"/);
  assert.match(thinkingSelector, /role="menu"/);
  // 两个选择器的弹层均已从阴影改为描边（border-border）。
  assert.match(modelSelector, /border border-border/);
  assert.match(thinkingSelector, /border border-border/);
  assert.doesNotMatch(modelSelector, /providerBadge/);
  assert.doesNotMatch(thinkingSelector, /shadow-\[0_18px_45px_rgba\(0,0,0,0\.32\)\]/);
  assert.match(modelSelector, /text-text-primary/);
  assert.match(thinkingSelector, /text-text-primary/);
  assert.doesNotMatch(modelSelector, /animate-ping/);
  assert.doesNotMatch(modelSelector, /w-2 h-2 rounded-full/);
  assert.doesNotMatch(thinkingSelector, /rounded-full \$\{LEVEL_COLORS/);
});

test('toast follows the active theme surface', async () => {
  const app = await source('src/App.tsx');

  assert.match(app, /role=\{toast\.type === 'error' \? "alert" : "status"\}/);
  assert.match(app, /bg-popup\/95/);
  assert.match(app, /rounded-2xl/);
  assert.match(app, /shadow-composer/);
  assert.doesNotMatch(app, /shadow-2xl/);
  assert.doesNotMatch(app, /shadow-\[0_0_8px_currentColor\]/);
});

test('assistant instructions prohibit compact inline tree diagrams', async () => {
  const app = await source('src/App.tsx');

  assert.match(app, /Never use inline-code pseudo-diagrams/);
  assert.match(app, /ASCII\/Unicode tree, branch, box, or connector characters/);
  assert.match(app, /short bullets or a table for structured data/);
  assert.match(app, /fenced Mermaid diagram/);
  assert.match(app, /Never put an explanatory diagram or a long structured summary inside single backticks/);
});

test('artifact fullscreen surfaces share window shell and mermaid pan zoom', async () => {
  const messageContent = await source('src/components/chat/MessageContent.tsx');
  const htmlArtifact = await source('src/components/chat/HtmlArtifact.tsx');
  const appCss = await source('src/App.css');

  assert.match(messageContent, /ArtifactFullscreenShell/);
  assert.match(htmlArtifact, /ArtifactFullscreenShell/);
  assert.doesNotMatch(messageContent, /qc-mermaid-fullscreen-viewport/);
  assert.doesNotMatch(appCss, /qc-mermaid-fullscreen-viewport/);
  assert.match(messageContent, /event\.ctrlKey/);
  assert.match(messageContent, /parseMermaidSvgSize/);
  assert.match(messageContent, /viewBox=\["'\]\(\[\^"'\]\+\)\["'\]/);
  assert.match(messageContent, /width: svgSize\.width/);
  assert.match(messageContent, /height: svgSize\.height/);
  assert.match(messageContent, /onPointerDown=\{handlePointerDown\}/);
  assert.match(messageContent, /onPointerMove=\{handlePointerMove\}/);
  assert.match(messageContent, /setPointerCapture/);
  assert.match(messageContent, /releasePointerCapture/);
});

test('rich output stays inside the app viewport instead of creating page scrollbars', async () => {
  const messageContent = await source('src/components/chat/MessageContent.tsx');
  const htmlArtifact = await source('src/components/chat/HtmlArtifact.tsx');
  const appCss = await source('src/App.css');

  assert.match(appCss, /html,\s*body,\s*#root \{[\s\S]*margin: 0;[\s\S]*overflow: hidden;/);
  assert.match(appCss, /\.qc-markdown \{[\s\S]*max-width: 100%;/);
  const mermaidStyles = appCss.match(/\.qc-mermaid \{([^}]*)\}/)?.[1];
  assert.ok(mermaidStyles);
  assert.match(mermaidStyles, /max-width: 100%;/);
  assert.match(mermaidStyles, /overflow: auto;/);
  assert.doesNotMatch(mermaidStyles, /overscroll-behavior:/);
  assert.match(messageContent, /w-full min-w-0 max-w-full/);
  assert.match(messageContent, /qc-markdown prose prose-sm min-w-0 max-w-full/);
  assert.match(htmlArtifact, /relative my-3 w-full max-w-full overflow-hidden/);
  assert.doesNotMatch(htmlArtifact, /-mx-1/);
  assert.doesNotMatch(htmlArtifact, /md:-mx-2/);
});

test('sidebar grid width and opacity transition together without reflowing labels', async () => {
  const appLayout = await source('src/components/layout/AppLayout.tsx');
  const appCss = await source('src/App.css');
  const drawerShell = await source('mobile/src/components/DrawerShell.tsx');
  const newChatButton = await source('src/components/sidebar/NewChatButton.tsx');
  const searchBar = await source('src/components/sidebar/SearchBar.tsx');
  const messageHeader = await source('src/components/chat/MessageHeader.tsx');
  const emptyState = await source('src/components/chat/EmptyState.tsx');

  assert.match(appCss, /--ease-sidebar:\s*cubic-bezier\(0\.32,\s*0\.08,\s*0\.24,\s*1\);/);
  assert.match(appCss, /--sidebar-duration-open:\s*400ms;/);
  assert.match(appCss, /--sidebar-duration-close:\s*340ms;/);
  assert.match(appCss, /@media \(prefers-reduced-motion: reduce\) \{[\s\S]*--sidebar-duration-open:\s*0ms;[\s\S]*--sidebar-duration-close:\s*0ms;/);
  assert.match(appCss, /\.main-chat-shell \{[\s\S]*border-top-left-radius var\(--sidebar-transition-duration\) var\(--ease-sidebar\);/);
  assert.match(appLayout, /data-sidebar-open=\{isSidebarOpen \? 'true' : 'false'\}/);
  assert.match(appLayout, /transition-\[grid-template-columns\] duration-\[var\(--sidebar-transition-duration\)\] ease-sidebar/);
  // 移动端整行占满；桌面端按 isSidebarOpen 在 0 与拖拽宽度之间过渡
  assert.match(appLayout, /gridTemplateColumns: isMobilePlatform/);
  assert.match(appLayout, /\? `\$\{sidebarWidth\}px minmax\(0, 1fr\)`/);
  assert.match(appLayout, /: '0px minmax\(0, 1fr\)'/);
  assert.match(appLayout, /style=\{\{ width: sidebarPx, minWidth: sidebarPx \}\}/);
  assert.match(appLayout, /contentLayout\.style\.gridTemplateColumns = `\$\{width\}px minmax\(0, 1fr\)`/);
  assert.match(appLayout, /willChange: 'grid-template-columns'/);
  assert.match(appLayout, /const sidebarContentRef = useRef<HTMLDivElement>\(null\)/);
  assert.match(appLayout, /const sidebarResizeHandleRef = useRef<HTMLDivElement>\(null\)/);
  assert.match(appLayout, /sidebarContent\.style\.width = `\$\{width\}px`/);
  assert.match(appLayout, /sidebarResizeHandle\.style\.left = `\$\{width\}px`/);
  assert.match(appLayout, /relative isolate grid min-h-0 flex-1 transition-\[grid-template-columns\]/);
  assert.match(appLayout, /relative z-0 flex flex-col/);
  assert.doesNotMatch(appLayout, /isSidebarVisible/);
  assert.match(appLayout, /overflow-hidden/);
  assert.match(appLayout, /border-t border-border border-l/);
  assert.match(appLayout, /isSidebarOpen \? 'rounded-tl-xl' : 'rounded-tl-none'/);
  assert.match(appLayout, /border-l-border-hover/);
  assert.doesNotMatch(appLayout, /hover:bg-surface-hover active:bg-border-hover/);
  assert.doesNotMatch(appLayout, /overflow-visible/);
  // 侧栏到达展开位置后移除位移和合成提示，让文字按静止状态渲染。
  const sidebar = appLayout.match(/<aside\s+ref=\{asideRef\}[\s\S]*?(?=<div)/)?.[0];
  assert.ok(sidebar);
  assert.match(sidebar, /app-chrome min-w-0 h-full overflow-hidden transition-\[opacity,translate\] duration-\[var\(--sidebar-transition-duration\)\] ease-sidebar z-20/);
  assert.match(sidebar, /isSidebarOpen \? 'opacity-100 translate-none' : 'opacity-0 pointer-events-none -translate-x-full'/);
  assert.doesNotMatch(sidebar, /willChange|will-change/);
  assert.match(appLayout, /aside\.style\.translate = open \? 'none'/);
  assert.match(appLayout, /transition-\[left,opacity\] duration-\[var\(--sidebar-transition-duration\)\] ease-sidebar/);
  assert.match(appLayout, /style=\{\{ left: isSidebarOpen \? sidebarWidth : 0 \}\}/);
  assert.ok(appLayout.indexOf('</aside>') < appLayout.indexOf('ref={sidebarResizeHandleRef}'));
  assert.doesNotMatch(appLayout, /left-full/);
  // 移动端原生抽屉使用临界阻尼物理弹簧，承接手指松手速度且零起拖跳变
  assert.match(drawerShell, /overshootClamping:\s*true/);
  assert.match(drawerShell, /withSpring\(/);
  assert.match(drawerShell, /velocity,/);
  assert.match(drawerShell, /anchorTranslationX\.value = e\.translationX - e\.changeX/);
  assert.match(drawerShell, /cancelAnimation\(progress\)/);
  assert.match(drawerShell, /pointerEvents=\{isOpen && !isExpanded \? 'auto' : 'none'\}/);
  assert.match(newChatButton, /whitespace-nowrap/);
  assert.match(searchBar, /whitespace-nowrap/);
  assert.match(messageHeader, /text-\[15px\]/);
  assert.doesNotMatch(messageHeader, /md:text-lg/);
  assert.match(emptyState, /text-\[28px\]/);
});

test('dark theme uses pure neutral charcoal, crisp cool blue accent, and dark-plus code highlight', async () => {
  const [appCss, mainTs, artifactsTs, messageContent, highlightWorker, codeHighlight] = await Promise.all([
    source('src/App.css'),
    source('electron/main.ts'),
    source('src/utils/artifacts.ts'),
    source('src/components/chat/MessageContent.tsx'),
    source('src/utils/highlight-worker.ts'),
    source('src/utils/code-highlight.ts'),
  ]);

  assert.match(appCss, /--color-bg:\s*#1e1e1e;/);
  assert.match(appCss, /--color-sidebar:\s*#171717;/);
  assert.match(appCss, /--color-accent:\s*#58a6ff;/);
  assert.doesNotMatch(appCss, /255,\s*255,\s*250/);
  assert.doesNotMatch(appCss, /#21211f|#191917|#b8c7d9/);
  assert.match(mainTs, /"#1e1e1e"/);
  assert.doesNotMatch(mainTs, /#21211f/);
  assert.match(artifactsTs, /--qc-bg:\s*#1e1e1e;/);
  assert.match(artifactsTs, /--qc-accent:\s*#58a6ff;/);
  assert.doesNotMatch(artifactsTs, /255,\s*255,\s*250/);
  assert.match(messageContent, /lineColor:\s*isDark\s*\?\s*'#58a6ff'/);
  assert.doesNotMatch(messageContent, /255,\s*255,\s*250/);
  assert.match(highlightWorker, /theme:\s*dark\s*\?\s*'dark-plus'\s*:\s*'github-light'/);
  assert.match(codeHighlight, /theme:\s*dark\s*\?\s*'dark-plus'\s*:\s*'github-light'/);
});

test('desktop settings components avoid redundant section headings, subtitles, and descriptions', async () => {
  const [controls, panel, cloud, memory, modelForm, memoryModelSelector] = await Promise.all([
    source('src/components/settings/controls.tsx'),
    source('src/components/settings/SettingsPanel.tsx'),
    source('src/components/settings/CloudBackendSettings.tsx'),
    source('src/components/settings/MemorySettings.tsx'),
    source('src/components/settings/ModelForm.tsx'),
    source('src/components/settings/MemoryModelSelector.tsx'),
  ]);

  assert.doesNotMatch(controls, /SectionTitle/);
  assert.doesNotMatch(panel, /SectionTitle/);
  assert.doesNotMatch(cloud, /SectionTitle|架构说明|将本地数据导入 Cloudflare|访问令牌（AUTH_TOKEN）/);
  assert.doesNotMatch(memory, /SectionTitle|始终加载|按需动态加载|仅包含回复风格偏好|30天未用轻度压缩/);
  assert.doesNotMatch(modelForm, /留空 = 不限制|勾选后该模型可接收图片/);
  assert.doesNotMatch(memoryModelSelector, /当前默认：/);
});
