import * as crypto from 'crypto';
import * as path from 'path';
import * as vscode from 'vscode';

export interface PreviewLineClickHandler {
  (sourcePath: string, line: number): void;
}

export class PreviewManager implements vscode.Disposable {
  private readonly panels = new Map<string, vscode.WebviewPanel>();
  private lineClickHandler: PreviewLineClickHandler | undefined;

  onDidClickLine(handler: PreviewLineClickHandler): void {
    this.lineClickHandler = handler;
  }

  show(sourcePath: string, svgPath: string, badge = 'Asymptote'): void {
    const existing = this.panels.get(sourcePath);
    if (existing) {
      existing.reveal(vscode.ViewColumn.Beside, true);
      this.postFileUpdate(existing, svgPath, badge);
      return;
    }

    const panel = this.createPanel(sourcePath, [vscode.Uri.file(path.dirname(svgPath))]);
    const svgUri = panel.webview.asWebviewUri(vscode.Uri.file(svgPath)).toString();
    panel.webview.html = previewHtml(panel.webview, { kind: 'file', uri: svgUri }, badge);
  }

  refresh(sourcePath: string, svgPath: string, badge = 'Asymptote'): void {
    const panel = this.panels.get(sourcePath);
    if (panel) {
      this.postFileUpdate(panel, svgPath, badge);
    }
  }

  showInlineSvg(sourcePath: string, svgMarkup: string, badge = 'Live'): void {
    const existing = this.panels.get(sourcePath);
    if (existing) {
      existing.reveal(vscode.ViewColumn.Beside, true);
      this.postInlineUpdate(existing, svgMarkup, badge);
      return;
    }

    const panel = this.createPanel(sourcePath, []);
    panel.webview.html = previewHtml(panel.webview, { kind: 'inline', svg: svgMarkup }, badge);
  }

  refreshInlineSvg(sourcePath: string, svgMarkup: string, badge = 'Live'): void {
    const panel = this.panels.get(sourcePath);
    if (panel) {
      this.postInlineUpdate(panel, svgMarkup, badge);
    }
  }

  showError(sourcePath: string, message: string): void {
    void this.panels.get(sourcePath)?.webview.postMessage({ type: 'error', message });
  }

  clearError(sourcePath: string): void {
    void this.panels.get(sourcePath)?.webview.postMessage({ type: 'clearError' });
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

  private createPanel(sourcePath: string, localResourceRoots: vscode.Uri[]): vscode.WebviewPanel {
    const panel = vscode.window.createWebviewPanel(
      'tsqxPreview',
      `TSQX Preview: ${path.basename(sourcePath)}`,
      { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true },
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots,
      }
    );
    panel.onDidDispose(() => this.panels.delete(sourcePath));
    panel.webview.onDidReceiveMessage((msg: { type?: string; line?: number }) => {
      if (msg?.type === 'revealLine' && typeof msg.line === 'number') {
        this.lineClickHandler?.(sourcePath, msg.line);
      }
    });
    this.panels.set(sourcePath, panel);
    return panel;
  }

  private postFileUpdate(panel: vscode.WebviewPanel, svgPath: string, badge: string): void {
    panel.webview.options = {
      ...panel.webview.options,
      localResourceRoots: [vscode.Uri.file(path.dirname(svgPath))],
    };
    const uri = panel.webview.asWebviewUri(vscode.Uri.file(svgPath));
    void panel.webview.postMessage({
      type: 'updateFile',
      uri: `${uri.toString()}?v=${Date.now()}`,
      badge,
    });
  }

  private postInlineUpdate(panel: vscode.WebviewPanel, svgMarkup: string, badge: string): void {
    void panel.webview.postMessage({
      type: 'updateInline',
      svg: svgMarkup,
      badge,
    });
  }
}

type InitialPreviewContent = { kind: 'file'; uri: string } | { kind: 'inline'; svg: string };

function previewHtml(webview: vscode.Webview, initial: InitialPreviewContent, badge: string): string {
  const nonce = crypto.randomBytes(16).toString('hex');
  const initialImg = initial.kind === 'file'
    ? `<img id="figure" src="${initial.uri}" alt="TSQX figure preview">`
    : '<img id="figure" alt="TSQX figure preview" style="display:none">';
  const initialInline = initial.kind === 'inline'
    ? `<div id="svgHost">${initial.svg}</div>`
    : '<div id="svgHost" style="display:none"></div>';
  const safeBadge = badge.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${webview.cspSource} data:; style-src 'nonce-${nonce}' 'unsafe-inline'; script-src 'nonce-${nonce}';">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <style nonce="${nonce}">
    html, body { height: 100%; margin: 0; color: var(--vscode-foreground); background: var(--vscode-editor-background); }
    body { display: grid; grid-template-rows: auto 1fr; font-family: var(--vscode-font-family); }
    #toolbar { display: flex; gap: 6px; align-items: center; padding: 6px 8px; border-bottom: 1px solid var(--vscode-panel-border); }
    button { color: var(--vscode-button-foreground); background: var(--vscode-button-background); border: 0; padding: 4px 9px; cursor: pointer; }
    button:hover { background: var(--vscode-button-hoverBackground); }
    #badge { font-size: 11px; padding: 2px 6px; border-radius: 3px; background: var(--vscode-badge-background); color: var(--vscode-badge-foreground); opacity: .9; }
    #status { margin-left: auto; opacity: .8; }
    #viewport { overflow: auto; padding: 24px; text-align: center; }
    #figure { display: inline-block; width: 100%; height: auto; transform-origin: top center; background: white; box-shadow: 0 2px 12px rgba(0,0,0,.22); }
    #svgHost { display: inline-block; width: 100%; background: white; box-shadow: 0 2px 12px rgba(0,0,0,.22); }
    #svgHost > svg { display: block; width: 100%; height: auto; }
    #svgHost [data-tsqx-line] { cursor: pointer; }
    #error { display: none; color: var(--vscode-errorForeground); padding: 8px; }
  </style>
</head>
<body>
  <div id="toolbar">
    <button id="zoomOut" title="Zoom out">−</button>
    <button id="zoomIn" title="Zoom in">+</button>
    <button id="actual" title="Reset preview zoom">Reset</button>
    <button id="fit" title="Fit width">Fit</button>
    <span id="badge">${safeBadge}</span>
    <span id="status">100%</span>
  </div>
  <div id="viewport"><div id="error"></div>${initialImg}${initialInline}</div>
  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    const viewport = document.getElementById('viewport');
    const image = document.getElementById('figure');
    const svgHost = document.getElementById('svgHost');
    const error = document.getElementById('error');
    const status = document.getElementById('status');
    const badgeEl = document.getElementById('badge');
    const saved = vscode.getState() || {};
    let zoom = saved.zoom || 1;
    let pendingScroll = { left: saved.left || 0, top: saved.top || 0 };

    function persist() {
      vscode.setState({ zoom, left: viewport.scrollLeft, top: viewport.scrollTop });
    }
    function applyZoom() {
      const pct = (zoom * 100) + '%';
      image.style.width = pct;
      svgHost.style.width = pct;
      status.textContent = Math.round(zoom * 100) + '%';
      persist();
    }
    function setZoom(next) {
      zoom = Math.min(8, Math.max(0.1, next));
      applyZoom();
    }
    document.getElementById('zoomOut').addEventListener('click', () => setZoom(zoom / 1.2));
    document.getElementById('zoomIn').addEventListener('click', () => setZoom(zoom * 1.2));
    document.getElementById('actual').addEventListener('click', () => setZoom(1));
    document.getElementById('fit').addEventListener('click', () => setZoom(1));
    viewport.addEventListener('scroll', persist, { passive: true });
    svgHost.addEventListener('click', event => {
      const target = event.target && event.target.closest ? event.target.closest('[data-tsqx-line]') : null;
      if (target) {
        const line = Number.parseInt(target.getAttribute('data-tsqx-line') || '', 10);
        if (Number.isFinite(line) && line > 0) {
          vscode.postMessage({ type: 'revealLine', line });
        }
      }
    });
    image.addEventListener('load', () => {
      error.style.display = 'none';
      svgHost.style.display = 'none';
      image.style.display = 'inline-block';
      applyZoom();
      requestAnimationFrame(() => {
        viewport.scrollLeft = pendingScroll.left;
        viewport.scrollTop = pendingScroll.top;
      });
    });
    window.addEventListener('message', event => {
      const data = event.data;
      if (data.type === 'updateFile' || data.type === 'update') {
        pendingScroll = { left: viewport.scrollLeft, top: viewport.scrollTop };
        if (data.badge) badgeEl.textContent = data.badge;
        image.src = data.uri;
      } else if (data.type === 'updateInline') {
        const left = viewport.scrollLeft;
        const top = viewport.scrollTop;
        error.style.display = 'none';
        image.style.display = 'none';
        svgHost.style.display = 'inline-block';
        svgHost.innerHTML = data.svg;
        if (data.badge) badgeEl.textContent = data.badge;
        applyZoom();
        viewport.scrollLeft = left;
        viewport.scrollTop = top;
      } else if (data.type === 'error') {
        error.textContent = data.message;
        error.style.display = 'block';
      } else if (data.type === 'clearError') {
        error.style.display = 'none';
      }
    });
    applyZoom();
  </script>
</body>
</html>`;
}
