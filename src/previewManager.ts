import * as crypto from 'crypto';
import * as path from 'path';
import * as vscode from 'vscode';
import { InstantPreviewResult } from './livePreviewEngine';
import {
  escapeHtml,
  getPreviewHtmlLang,
  getPreviewStrings,
  PreviewI18nStrings,
  serializeJsonForScript,
} from './previewI18n';

export class PreviewManager implements vscode.Disposable {
  private readonly panels = new Map<string, vscode.WebviewPanel>();

  private lineClickHandler?: (sourcePath: string, line: number) => void;

  onDidClickLine(handler: (sourcePath: string, line: number) => void): void {
    this.lineClickHandler = handler;
  }

  show(sourcePath: string, svgPath: string): void {
    const existing = this.panels.get(sourcePath);
    if (existing) {
      existing.reveal(vscode.ViewColumn.Beside, true);
      this.postUpdate(existing, svgPath);
      return;
    }

    const panel = this.createPanel(sourcePath, [vscode.Uri.file(path.dirname(svgPath))], svgPath);
    this.panels.set(sourcePath, panel);
  }

  refresh(sourcePath: string, svgPath: string): void {
    const panel = this.panels.get(sourcePath);
    if (panel) {
      this.postUpdate(panel, svgPath);
    }
  }

  showInstant(sourcePath: string, preview: InstantPreviewResult, extraResourceRoot?: string): void {
    const existing = this.panels.get(sourcePath);
    if (existing) {
      existing.reveal(vscode.ViewColumn.Beside, true);
      this.postInstant(existing, preview);
      return;
    }

    const roots = [vscode.Uri.file(path.dirname(sourcePath))];
    if (extraResourceRoot && path.resolve(extraResourceRoot) !== path.dirname(sourcePath)) {
      roots.push(vscode.Uri.file(extraResourceRoot));
    }
    const panel = this.createPanel(sourcePath, roots);
    this.panels.set(sourcePath, panel);
    this.postInstant(panel, preview);
  }

  refreshInstant(sourcePath: string, preview: InstantPreviewResult): void {
    const panel = this.panels.get(sourcePath);
    if (panel) {
      this.postInstant(panel, preview);
    }
  }

  invalidateExact(sourcePath: string): void {
    void this.panels.get(sourcePath)?.webview.postMessage({ type: 'invalidateExact' });
  }

  showError(sourcePath: string, message: string): void {
    void this.panels.get(sourcePath)?.webview.postMessage({ type: 'error', message });
  }

  isOpen(sourcePath: string): boolean {
    return this.panels.has(sourcePath);
  }

  close(sourcePath: string): void {
    this.panels.get(sourcePath)?.dispose();
  }

  dispose(): void {
    for (const panel of this.panels.values()) {
      panel.dispose();
    }
    this.panels.clear();
  }

  private createPanel(
    sourcePath: string,
    localResourceRoots: vscode.Uri[],
    initialSvgPath?: string
  ): vscode.WebviewPanel {
    const panel = vscode.window.createWebviewPanel(
      'tsqxPreview',
      vscode.l10n.t('TSQX Preview: {0}', path.basename(sourcePath)),
      { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true },
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots,
      }
    );
    const lang = getPreviewHtmlLang(vscode.env.language);
    const i18n = getPreviewStrings(vscode.env.language, key => vscode.l10n.t(key));
    panel.webview.html = previewHtml(panel.webview, initialSvgPath, lang, i18n);
    panel.onDidDispose(() => this.panels.delete(sourcePath));
    panel.webview.onDidReceiveMessage((message: { type?: string; line?: number }) => {
      if (message?.type === 'revealLine' && typeof message.line === 'number'
        && Number.isSafeInteger(message.line) && message.line > 0) {
        this.lineClickHandler?.(sourcePath, message.line);
      }
    });
    return panel;
  }

  private postUpdate(panel: vscode.WebviewPanel, svgPath: string): void {
    panel.webview.options = {
      ...panel.webview.options,
      localResourceRoots: [vscode.Uri.file(path.dirname(svgPath))],
    };
    const uri = panel.webview.asWebviewUri(vscode.Uri.file(svgPath));
    void panel.webview.postMessage({
      type: 'update',
      uri: `${uri.toString()}?v=${Date.now()}`,
    });
  }

  private postInstant(panel: vscode.WebviewPanel, preview: InstantPreviewResult): void {
    void panel.webview.postMessage({
      type: 'instant',
      supported: preview.supported,
      reason: preview.reason ?? '',
      svg: preview.svg ?? '',
      checks: preview.checks,
      theme: preview.theme,
      elapsedMs: preview.elapsedMs,
    });
  }
}

function previewHtml(
  webview: vscode.Webview,
  svgPath: string | undefined,
  lang: string,
  i18n: PreviewI18nStrings
): string {
  const nonce = crypto.randomBytes(16).toString('hex');
  const svgUri = svgPath ? webview.asWebviewUri(vscode.Uri.file(svgPath)).toString() : '';
  return `<!DOCTYPE html>
<html lang="${escapeHtml(lang)}">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${webview.cspSource}; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <style nonce="${nonce}">
    html, body { height: 100%; margin: 0; color: var(--vscode-foreground); background: var(--vscode-editor-background); }
    body { display: grid; grid-template-rows: auto auto 1fr; font-family: var(--vscode-font-family); }
    #toolbar { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; padding: 6px 8px; border-bottom: 1px solid var(--vscode-panel-border); }
    .badge { font-size: 11px; padding: 2px 7px; border-radius: 10px; background: var(--vscode-badge-background); color: var(--vscode-badge-foreground); }
    .badge.ok { background: #1b6e35; color: #ffffff; }
    .badge.fail { background: #b91c1c; color: #ffffff; }
    #checksBadge:empty { display: none; }
    #status { margin-left: auto; opacity: .8; }
    #checksBanner { display: none; padding: 6px 10px; font-size: 12px; border-bottom: 1px solid var(--vscode-panel-border); background: rgba(185, 28, 28, 0.14); color: var(--vscode-errorForeground); text-align: left; }
    #viewport { grid-row: 3; overflow: auto; padding: 24px; text-align: center; }
    #figure { display: ${svgUri ? 'inline-block' : 'none'}; width: 100%; max-width: none; height: auto; background: white; box-shadow: 0 2px 12px rgba(0,0,0,.22); }
    #instantHost { display: none; margin: 0 auto; background: white; box-shadow: 0 2px 12px rgba(0,0,0,.22); }
    #instantHost [data-tsqx-line] { cursor: pointer; }
    #instantHost svg { display: block; width: 100%; height: auto; }
    #error { display: none; color: var(--vscode-errorForeground); padding: 8px; }
  </style>
</head>
<body>
  <div id="toolbar">
    <span id="modeBadge" class="badge">${escapeHtml(i18n.preview)}</span>
    <span id="checksBadge" class="badge"></span>
    <span id="status">100%</span>
  </div>
  <div id="checksBanner"></div>
  <div id="viewport" tabindex="0" aria-label="${escapeHtml(i18n.viewportAriaLabel)}">
    <div id="error"></div>
    <div id="instantHost"></div>
    <img id="figure" src="${svgUri}" alt="${escapeHtml(i18n.figureAlt)}">
  </div>
  <script nonce="${nonce}">
    const i18n = ${serializeJsonForScript(i18n)};
    function formatTemplate(template, ...args) {
      return template.replace(/\\{(\\d+)\\}/g, (match, indexText) => {
        const index = Number(indexText);
        return index < args.length ? String(args[index]) : match;
      });
    }
    const vscode = acquireVsCodeApi();
    const viewport = document.getElementById('viewport');
    let image = document.getElementById('figure');
    let exactRequest = 0;
    let isShowingExact = false;
    const instantHost = document.getElementById('instantHost');
    const modeBadge = document.getElementById('modeBadge');
    const checksBadge = document.getElementById('checksBadge');
    const checksBanner = document.getElementById('checksBanner');
    const error = document.getElementById('error');
    const status = document.getElementById('status');
    const saved = vscode.getState() || {};
    let zoom = saved.zoom || 1;
    let pendingScroll = { left: saved.left || 0, top: saved.top || 0 };

    function persist() {
      vscode.setState({ zoom, left: viewport.scrollLeft, top: viewport.scrollTop });
    }
    function applyZoom() {
      const w = (zoom * 100) + '%';
      image.style.width = w;
      instantHost.style.width = w;
      status.textContent = Math.round(zoom * 100) + '%';
      persist();
    }
    function setZoom(next, x, y) {
      const figure = instantHost.style.display === 'inline-block' ? instantHost : image;
      const before = figure.getBoundingClientRect();
      zoom = Math.min(8, Math.max(0.1, next));
      applyZoom();
      if (before.width && before.height) {
        const after = figure.getBoundingClientRect();
        viewport.scrollBy(
          after.left - x + (x - before.left) * after.width / before.width,
          after.top - y + (y - before.top) * after.height / before.height
        );
      }
    }
    viewport.addEventListener('wheel', event => {
      // Chromium reports trackpad pinch as Ctrl+wheel. Leave ordinary scrolling native.
      if (!(event.ctrlKey || event.metaKey) || !event.deltaY) { return; }
      event.preventDefault();
      viewport.focus({ preventScroll: true });
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? viewport.clientHeight : 1;
      setZoom(zoom * Math.exp(-event.deltaY * unit * 0.002), event.clientX, event.clientY);
    }, { passive: false });
    viewport.addEventListener('keydown', event => {
      if (event.ctrlKey || event.metaKey || event.altKey) { return; }
      const rect = viewport.getBoundingClientRect();
      if (event.key === '0') {
        zoom = 1;
        viewport.scrollTo(0, 0);
        applyZoom();
      } else if (event.key === '+' || event.key === '=' || event.key === '-') {
        setZoom(event.key === '-' ? zoom / 1.2 : zoom * 1.2,
          rect.left + rect.width / 2, rect.top + rect.height / 2);
      } else {
        return;
      }
      event.preventDefault();
    });
    viewport.addEventListener('scroll', persist, { passive: true });
    instantHost.addEventListener('click', event => {
      const target = event.target?.closest('[data-tsqx-line]');
      if (target) {
        const line = Number(target.getAttribute('data-tsqx-line'));
        if (Number.isSafeInteger(line) && line > 0) {
          vscode.postMessage({ type: 'revealLine', line });
        }
      }
    });
    function showExact() {
      error.style.display = 'none';
      instantHost.style.display = 'none';
      image.style.display = 'inline-block';
      isShowingExact = true;
      modeBadge.textContent = i18n.compiledSvg;
      modeBadge.className = 'badge ok';
      applyZoom();
      requestAnimationFrame(() => {
        viewport.scrollLeft = pendingScroll.left;
        viewport.scrollTop = pendingScroll.top;
      });
    }
    if (image.getAttribute('src')) {
      const request = exactRequest;
      if (image.complete && image.naturalWidth) {
        showExact();
      } else {
        image.addEventListener('load', () => {
          if (request === exactRequest) { showExact(); }
        }, { once: true });
      }
    }

    function renderChecks(checks) {
      if (!Array.isArray(checks) || checks.length === 0) {
        checksBadge.style.display = 'none';
        checksBanner.style.display = 'none';
        return;
      }
      const failed = checks.filter(c => !c.passed);
      checksBadge.style.display = 'inline-block';
      if (failed.length === 0) {
        checksBadge.textContent = formatTemplate(i18n.checksPassedTemplate, checks.length);
        checksBadge.className = 'badge ok';
        checksBanner.style.display = 'none';
      } else {
        checksBadge.textContent = formatTemplate(i18n.checksFailedTemplate, failed.length, checks.length);
        checksBadge.className = 'badge fail';
        checksBanner.textContent = failed.map(c => c.name + ': ' + c.message + (c.detail ? ' (' + c.detail + ')' : '')).join(' | ');
        checksBanner.style.display = 'block';
      }
    }

    window.addEventListener('message', event => {
      if (event.data.type === 'update') {
        pendingScroll = { left: viewport.scrollLeft, top: viewport.scrollTop };
        const request = ++exactRequest;
        const nextImage = new Image();
        nextImage.id = image.id;
        nextImage.alt = image.alt;
        nextImage.addEventListener('load', () => {
          if (request !== exactRequest) { return; }
          image.replaceWith(nextImage);
          image = nextImage;
          showExact();
        }, { once: true });
        nextImage.src = event.data.uri;
      } else if (event.data.type === 'invalidateExact') {
        exactRequest += 1;
        if (isShowingExact) {
          isShowingExact = false;
          modeBadge.textContent = i18n.previousCompiledPreview;
          modeBadge.className = 'badge';
        }
      } else if (event.data.type === 'instant') {
        renderChecks(event.data.checks);
        if (event.data.supported && event.data.svg) {
          pendingScroll = { left: viewport.scrollLeft, top: viewport.scrollTop };
          const parsed = new DOMParser().parseFromString(event.data.svg, 'image/svg+xml');
          const svgEl = parsed.documentElement;
          if (svgEl && svgEl.tagName.toLowerCase() === 'svg') {
            error.style.display = 'none';
            image.style.display = 'none';
            instantHost.replaceChildren(document.importNode(svgEl, true));
            instantHost.style.display = 'inline-block';
            isShowingExact = false;
            const ms = typeof event.data.elapsedMs === 'number' ? event.data.elapsedMs.toFixed(1) : '0';
            modeBadge.textContent = formatTemplate(i18n.instantSvgTemplate, ms, event.data.theme);
            modeBadge.className = 'badge';
            applyZoom();
            requestAnimationFrame(() => {
              viewport.scrollLeft = pendingScroll.left;
              viewport.scrollTop = pendingScroll.top;
            });
          }
        } else {
          instantHost.style.display = 'none';
          isShowingExact = false;
          modeBadge.textContent = image.naturalWidth ? i18n.previousCompiledPreview : i18n.waitingForCompilation;
          modeBadge.className = 'badge';
          if (image.naturalWidth) { image.style.display = 'inline-block'; }
        }
      } else if (event.data.type === 'error') {
        error.textContent = event.data.message;
        error.style.display = 'block';
      }
    });
    applyZoom();
  </script>
</body>
</html>`;
}
