import { canvasBackground, canvasShadow } from './canvas';
import * as crypto from 'crypto';
import * as path from 'path';
import * as vscode from 'vscode';
import { type DegeneracyFinding, type InspectedObject, type SemanticStyleOption } from './core';
import { InstantPreviewResult, LiveCheckResult } from './livePreviewEngine';
import { LabelDirectionEditRequest } from './labelSync';
import { DrawStyleEditRequest } from './styleSync';
import {
  escapeHtml,
  getPreviewHtmlLang,
  getPreviewStrings,
  PreviewI18nStrings,
  serializeJsonForScript,
} from './previewI18n';

export interface ObjectSelectMessage {
  readonly targetId: string | null;
  readonly sourceLine?: number;
  readonly documentVersion?: number;
}

export interface InspectorPayload {
  readonly object: InspectedObject | null;
  readonly catalog: readonly SemanticStyleOption[];
}

export interface FreePointDragMessage {
  readonly action: 'start' | 'move' | 'commit' | 'cancel';
  readonly targetId: string;
  readonly worldX?: number;
  readonly worldY?: number;
  readonly fineStep?: boolean;
  readonly documentVersion?: number;
  readonly sourceLine?: number;
}

export interface DragPreviewPayload {
  readonly status: 'valid' | 'branch-switched' | 'degenerate';
  readonly targetId: string;
  readonly pointName: string;
  readonly displayText: string;
  readonly svg?: string;
  readonly message?: string;
  readonly line?: number;
  readonly checks: readonly LiveCheckResult[];
  readonly degeneracies?: readonly DegeneracyFinding[];
  readonly branchSwitch?: { readonly op: string; readonly line: number };
}

interface WebviewMessage {
  type?: string;
  line?: number;
  targetId?: string | null;
  direction?: string | null;
  outlineRole?: string | null;
  fillRole?: string | null;
  explicitOutline?: string | null;
  documentVersion?: number;
  sourceLine?: number;
  worldX?: number;
  worldY?: number;
  fineStep?: boolean;
}

export class PreviewManager implements vscode.Disposable {
  private readonly editing = new Set<string>();
  private readonly pendingEditing = new Map<string, boolean>();

  isEditing(file: string) { return this.editing.has(file); }

  activeSource(): string | undefined {
    return [...this.panels].find(([, panel]) => panel.active)?.[0];
  }

  preferEditing(sourcePath: string, enabled: boolean): void {
    const panel = this.panels.get(sourcePath);
    if (!panel) {
      this.pendingEditing.set(sourcePath, enabled);
      return;
    }
    void panel.webview.postMessage({ type: 'preferEditing', enabled });
  }

  updateCanvasBackground(): void {
    for (const panel of this.panels.values()) {
      void panel.webview.postMessage({ type: 'canvasBackground', value: canvasBackground(), shadow: canvasShadow(), preferences: previewPreferences() });
    }
  }

  private readonly panels = new Map<string, vscode.WebviewPanel>();

  private lineClickHandler?: (sourcePath: string, line: number) => void;
  private labelEditHandler?: (sourcePath: string, request: LabelDirectionEditRequest) => void;
  private freePointDragHandler?: (sourcePath: string, message: FreePointDragMessage) => void;
  private selectObjectHandler?: (sourcePath: string, message: ObjectSelectMessage) => void;
  private drawStyleEditHandler?: (sourcePath: string, request: DrawStyleEditRequest) => void;
  private closeHandler?: (sourcePath: string) => void;

  onDidClickLine(handler: (sourcePath: string, line: number) => void): void {
    this.lineClickHandler = handler;
  }

  onDidEditLabel(handler: (sourcePath: string, request: LabelDirectionEditRequest) => void): void {
    this.labelEditHandler = handler;
  }

  onDidDragFreePoint(handler: (sourcePath: string, message: FreePointDragMessage) => void): void {
    this.freePointDragHandler = handler;
  }

  onDidSelectObject(handler: (sourcePath: string, message: ObjectSelectMessage) => void): void {
    this.selectObjectHandler = handler;
  }

  onDidEditDrawStyle(handler: (sourcePath: string, request: DrawStyleEditRequest) => void): void {
    this.drawStyleEditHandler = handler;
  }

  postInspector(sourcePath: string, payload: InspectorPayload): void {
    void this.panels.get(sourcePath)?.webview.postMessage({
      type: 'inspector',
      ...payload,
    });
  }

  onDidClose(handler: (sourcePath: string) => void): void {
    this.closeHandler = handler;
  }

  show(sourcePath: string, svgPath: string): void {
    const existing = this.panels.get(sourcePath);
    if (existing) {
      if (!existing.visible) { existing.reveal(vscode.ViewColumn.Beside, true); }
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

  showInstant(
    sourcePath: string,
    preview: InstantPreviewResult,
    extraResourceRoot?: string,
    documentVersion?: number
  ): void {
    const existing = this.panels.get(sourcePath);
    if (existing) {
      if (!existing.visible) { existing.reveal(vscode.ViewColumn.Beside, true); }
      this.postInstant(existing, preview, documentVersion);
      return;
    }

    const roots = [vscode.Uri.file(path.dirname(sourcePath))];
    if (extraResourceRoot && path.resolve(extraResourceRoot) !== path.dirname(sourcePath)) {
      roots.push(vscode.Uri.file(extraResourceRoot));
    }
    const panel = this.createPanel(sourcePath, roots);
    this.panels.set(sourcePath, panel);
    this.postInstant(panel, preview, documentVersion);
  }

  refreshInstant(sourcePath: string, preview: InstantPreviewResult, documentVersion?: number): void {
    const panel = this.panels.get(sourcePath);
    if (panel) {
      this.postInstant(panel, preview, documentVersion);
    }
  }

  postDragPreview(sourcePath: string, payload: DragPreviewPayload): void {
    void this.panels.get(sourcePath)?.webview.postMessage({
      type: 'dragPreview',
      ...payload,
    });
  }

  invalidateExact(sourcePath: string): void {
    void this.panels.get(sourcePath)?.webview.postMessage({ type: 'invalidateExact' });
  }

  notifyEditStatus(sourcePath: string, message: string, isError = false): void {
    void this.panels.get(sourcePath)?.webview.postMessage({ type: 'editStatus', message, isError });
  }

  showError(sourcePath: string, message: string): void {
    void this.panels.get(sourcePath)?.webview.postMessage({ type: 'error', message });
  }

  isOpen(sourcePath: string): boolean {
    return this.panels.has(sourcePath);
  }

  close(sourcePath: string): void {
    this.pendingEditing.delete(sourcePath);
    this.panels.get(sourcePath)?.dispose();
  }

  dispose(): void {
    for (const panel of this.panels.values()) {
      panel.dispose();
    }
    this.panels.clear();
    this.pendingEditing.clear();
  }

  private createPanel(
    sourcePath: string,
    localResourceRoots: vscode.Uri[],
    initialSvgPath?: string
  ): vscode.WebviewPanel {
    const initialPreferEditing = this.pendingEditing.get(sourcePath);
    this.pendingEditing.delete(sourcePath);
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
    panel.webview.html = previewHtml(panel.webview, initialSvgPath, lang, i18n, initialPreferEditing);
    panel.onDidChangeViewState(({ webviewPanel }) => {
      if (webviewPanel.visible) {
        void webviewPanel.webview.postMessage({ type: 'canvasBackground', value: canvasBackground(), shadow: canvasShadow(), preferences: previewPreferences() });
      }
    });
    panel.onDidDispose(() => {
      this.panels.delete(sourcePath);
      this.editing.delete(sourcePath);
      this.pendingEditing.delete(sourcePath);
      this.closeHandler?.(sourcePath);
    });
    panel.webview.onDidReceiveMessage((message: WebviewMessage) => {
      if (message?.type === 'editing' || message?.type === 'reading') {
        if (message.type === 'editing') { this.editing.add(sourcePath); }
        else { this.editing.delete(sourcePath); }
        const state = message.type === 'editing' ? vscode.l10n.t('Editing') : vscode.l10n.t('Read-only');
        panel.title = state + ' · ' + path.basename(sourcePath);
        return;
      }
      const documentVersion = typeof message?.documentVersion === 'number'
        && Number.isSafeInteger(message.documentVersion) && message.documentVersion >= 0
        ? message.documentVersion
        : undefined;
      const sourceLine = typeof message?.sourceLine === 'number'
        && Number.isSafeInteger(message.sourceLine) && message.sourceLine > 0
        ? message.sourceLine
        : undefined;

      if (message?.type === 'revealLine' && typeof message.line === 'number'
        && Number.isSafeInteger(message.line) && message.line > 0) {
        this.lineClickHandler?.(sourcePath, message.line);
      } else if (
        message?.type === 'setLabelDirection'
        && typeof message.targetId === 'string'
        && message.targetId.length > 0
        && (message.direction === null || typeof message.direction === 'string')
      ) {
        this.labelEditHandler?.(sourcePath, {
          targetId: message.targetId,
          direction: message.direction,
          documentVersion,
          sourceLine,
        });
      } else if (
        (message?.type === 'dragFreePointStart'
          || message?.type === 'dragFreePointMove'
          || message?.type === 'dragFreePointCommit'
          || message?.type === 'dragFreePointCancel')
        && typeof message.targetId === 'string'
        && message.targetId.length > 0
      ) {
        const action = message.type === 'dragFreePointStart'
          ? 'start'
          : message.type === 'dragFreePointMove'
            ? 'move'
            : message.type === 'dragFreePointCommit'
              ? 'commit'
              : 'cancel';
        const worldX = typeof message.worldX === 'number' && Number.isFinite(message.worldX)
          ? message.worldX
          : undefined;
        const worldY = typeof message.worldY === 'number' && Number.isFinite(message.worldY)
          ? message.worldY
          : undefined;
        if ((action === 'move' || action === 'commit') && (worldX === undefined || worldY === undefined)) {
          return;
        }
        this.freePointDragHandler?.(sourcePath, {
          action,
          targetId: message.targetId,
          worldX,
          worldY,
          fineStep: message.fineStep === true,
          documentVersion,
          sourceLine,
        });
      } else if (
        message?.type === 'selectObject'
        && (message.targetId === null || typeof message.targetId === 'string')
      ) {
        this.selectObjectHandler?.(sourcePath, {
          targetId: message.targetId && message.targetId.length > 0 ? message.targetId : null,
          sourceLine,
          documentVersion,
        });
      } else if (
        message?.type === 'setDrawStyle'
        && typeof message.targetId === 'string'
        && message.targetId.length > 0
      ) {
        this.drawStyleEditHandler?.(sourcePath, {
          targetId: message.targetId,
          outlineRole: message.outlineRole === undefined ? undefined : (message.outlineRole === null || typeof message.outlineRole === 'string' ? message.outlineRole : undefined),
          fillRole: message.fillRole === undefined ? undefined : (message.fillRole === null || typeof message.fillRole === 'string' ? message.fillRole : undefined),
          explicitOutline: message.explicitOutline === undefined ? undefined : (message.explicitOutline === null || typeof message.explicitOutline === 'string' ? message.explicitOutline : undefined),
          documentVersion,
          sourceLine,
        });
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

  private postInstant(
    panel: vscode.WebviewPanel,
    preview: InstantPreviewResult,
    documentVersion?: number
  ): void {
    void panel.webview.postMessage({
      type: 'instant',
      supported: preview.supported,
      reason: preview.reason ?? '',
      svg: preview.svg ?? '',
      checks: preview.checks,
      degeneracies: preview.degeneracies ?? [],
      theme: preview.theme,
      elapsedMs: preview.elapsedMs,
      documentVersion,
    });
  }
}

function previewPreferences() {
  const config = vscode.workspace.getConfiguration('tsqx');
  function value(key: string, fallback: number, min: number, max: number) {
    const n = config.get<number>(key);
    return typeof n === 'number' && Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
  }
  return {
    padding: value('canvasPadding', 24, 0, 96),
    zoom: value('previewZoom', 100, 10, 800) / 100,
    step: 1 + value('zoomStep', 20, 1, 100) / 100,
    sensitivity: value('wheelSensitivity', 100, 10, 400) / 100,
    height: value('checksHeight', 28, 10, 70),
    duration: value('feedbackDuration', 3500, 500, 15000),
  };
}

function previewHtml(
  webview: vscode.Webview,
  svgPath: string | undefined,
  lang: string,
  i18n: PreviewI18nStrings,
  initialPreferEditing?: boolean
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
    body { padding: 0; box-sizing: border-box; display: grid; grid-template-rows: minmax(0,1fr) auto auto auto; font-family: var(--vscode-font-family); }
    .badge { font-size: 11px; padding: 2px 7px; border-radius: 10px; background: var(--vscode-badge-background); color: var(--vscode-badge-foreground); }
    .badge.ok { background: #1b6e35; color: #ffffff; }
    .badge.warn { background: #b45309; color: #ffffff; }
    .badge.fail { background: #b91c1c; color: #ffffff; }
    #dragBadge { grid-row: 3; justify-self: center; margin: 4px; }
    #dragBadge:empty { display: none; }
    #checksBanner { grid-row: 2; max-height: 28vh; overflow: auto; }
    #inspector { grid-row: 4; }
    #checksBanner { display: none; flex-direction: column; gap: 4px; padding: 6px 10px; font-size: 12px; border-bottom: 1px solid var(--vscode-panel-border); background: rgba(185, 28, 28, 0.14); color: var(--vscode-errorForeground); text-align: left; }
    #checksBanner.warn { background: rgba(180, 83, 9, 0.14); color: var(--vscode-editorWarning-foreground, #b45309); }
    #checksBanner.ok { background: rgba(27, 110, 53, 0.12); color: var(--vscode-foreground); }
    .check-item { display: flex; align-items: baseline; flex-wrap: wrap; gap: 6px; font-size: 11px; line-height: 1.4; }
    .check-status { font-weight: 600; font-family: var(--vscode-editor-font-family, monospace); }
    .check-line { cursor: pointer; padding: 0 5px; border-radius: 3px; border: 1px solid var(--vscode-panel-border); font-family: var(--vscode-editor-font-family, monospace); font-size: 10px; user-select: none; }
    .check-line:hover { border-color: var(--vscode-focusBorder, #007fd4); }
    .check-detail { font-family: var(--vscode-editor-font-family, monospace); opacity: .85; }
    .check-hint { opacity: .85; }
    .check-note { font-size: 10px; opacity: .75; margin-top: 2px; border-top: 1px dashed var(--vscode-panel-border); padding-top: 3px; }
    #viewport { grid-row: 1; background: var(--vscode-editor-background); overflow: auto; padding: 24px; text-align: center; }
    #viewport:focus { outline: none; }
    #viewport:focus-visible #paper { outline: 1px solid var(--vscode-focusBorder); }
    body[data-shadow="on"] #paper, body[data-shadow="auto"]:not([data-paper="transparent"]) #paper {
      box-shadow: 0 2px 5px rgba(0,0,0,.14), 0 6px 16px rgba(0,0,0,.16);
    }
    #paper { display: inline-block; vertical-align: top; width: 100%; line-height: 0; isolation: isolate; background: var(--paper); }
    #figure { display: ${svgUri ? 'inline-block' : 'none'}; width: 100%; max-width: none; height: auto; background: transparent; }
    #instantHost { display: none; margin: 0 auto; background: transparent; }
    body[data-paper="white"] { --paper: #fff; }
    body[data-paper="black"] { --paper: #000; }
    body[data-paper="transparent"] { --paper: var(--vscode-editor-background); }
    /* Neutralize opaque SVG paper without changing source or exported files. */
    body[data-paper="transparent"] #figure, body[data-paper="transparent"] #instantHost { mix-blend-mode: multiply; }
    body.dim #figure, body.dim #instantHost { filter: invert(1) hue-rotate(180deg); }
    body.dim[data-paper="transparent"] #figure, body.dim[data-paper="transparent"] #instantHost { mix-blend-mode: screen; }
    #error { background: var(--vscode-editor-background); }
    #instantHost [data-tsqx-line] { cursor: pointer; }
    #instantHost [data-tsqx-kind="label"][data-tsqx-editable="true"] { cursor: grab; touch-action: none; user-select: none; }
    #instantHost [data-tsqx-kind="label"][data-tsqx-editable="true"].dragging { cursor: grabbing; }
    #instantHost [data-tsqx-kind="label"].selected { filter: drop-shadow(0 0 2px var(--vscode-focusBorder, #007fd4)); }
    #instantHost [data-tsqx-kind="dot"][data-tsqx-editable="true"] { cursor: grab; touch-action: none; }
    #instantHost [data-tsqx-kind="dot"][data-tsqx-editable="true"]:hover { filter: drop-shadow(0 0 3px var(--vscode-focusBorder, #007fd4)); }
    #instantHost [data-tsqx-kind="dot"][data-tsqx-editable="true"].dragging { cursor: grabbing; }
    #instantHost [data-tsqx-kind="dot"].selected { filter: drop-shadow(0 0 3px var(--vscode-focusBorder, #007fd4)); }
    #instantHost [data-tsqx-kind="shape"].selected { filter: drop-shadow(0 0 3px var(--vscode-focusBorder, #007fd4)); }
    #instantHost.degenerate svg { opacity: 0.65; }
    #instantHost svg { display: block; width: 100%; height: auto; }
    #inspector { display: none; flex-direction: column; gap: 6px; padding: 8px 12px; font-size: 12px; border-top: 1px solid var(--vscode-panel-border); background: var(--vscode-editorWidget-background, var(--vscode-editor-background)); text-align: left; }
    #inspector.open { display: flex; }
    .inspector-header { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .inspector-title { font-weight: 600; font-family: var(--vscode-editor-font-family, monospace); }
    .inspector-meta { opacity: .75; font-size: 11px; }
    .inspector-close { margin-left: auto; cursor: pointer; font-size: 11px; padding: 1px 6px; border-radius: 3px; border: 1px solid var(--vscode-panel-border); user-select: none; }
    .inspector-close:hover { background: var(--vscode-toolbar-hoverBackground, rgba(128,128,128,.2)); }
    .inspector-row { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
    .inspector-label { font-size: 11px; opacity: .8; min-width: 52px; }
    .chip { display: inline-flex; align-items: center; gap: 4px; padding: 2px 7px; border-radius: 10px; font-size: 11px; cursor: pointer; border: 1px solid var(--vscode-panel-border); user-select: none; background: var(--vscode-editor-background); }
    .chip:hover { border-color: var(--vscode-focusBorder, #007fd4); }
    .chip.active { border-color: var(--vscode-focusBorder, #007fd4); background: var(--vscode-badge-background); color: var(--vscode-badge-foreground); font-weight: 600; }
    .swatch { display: inline-block; width: 8px; height: 8px; border-radius: 50%; border: 1px solid rgba(128,128,128,.45); }
    .inspector-input { font-family: var(--vscode-editor-font-family, monospace); font-size: 11px; padding: 2px 6px; min-width: 170px; color: var(--vscode-input-foreground, var(--vscode-foreground)); background: var(--vscode-input-background, var(--vscode-editor-background)); border: 1px solid var(--vscode-input-border, var(--vscode-panel-border)); border-radius: 3px; }
    .inspector-expr { font-family: var(--vscode-editor-font-family, monospace); font-size: 11px; opacity: .9; }
    #error { display: none; color: var(--vscode-errorForeground); padding: 8px; }
  </style>
</head>
<body data-shadow="${canvasShadow()}" data-paper="${canvasBackground()}">
  <span id="dragBadge" class="badge" role="status"></span>
  <div id="checksBanner" role="region" aria-live="polite"></div>
  <div id="viewport" tabindex="0" aria-keyshortcuts="M C" aria-label="${escapeHtml(i18n.viewportAriaLabel)}">
    <div id="error"></div>
    <div id="paper">
    <div id="instantHost"></div>
    <img id="figure" src="${svgUri}" alt="${escapeHtml(i18n.figureAlt)}">
    </div>
  </div>
  <div id="inspector" role="region" aria-live="polite"></div>
  <script nonce="${nonce}">
    const i18n = ${serializeJsonForScript(i18n)};
    function syncPaper() {
      const paper = document.body.dataset.paper;
      const [r,g,b] = getComputedStyle(document.body).backgroundColor.match(/[0-9.]+/g).map(Number);
      const dark = (r * 0.213 + g * 0.715 + b * 0.072) < 128;
      document.body.classList.toggle('dim', paper === 'black' || (paper === 'transparent' && dark));
    }
    syncPaper();
    const themeObserver = new MutationObserver(syncPaper);
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'class'] });
    themeObserver.observe(document.body, { attributes: true, attributeFilter: ['style', 'class'] });
    const SVG_NS = 'http://www.w3.org/2000/svg';
    const COMPASS_RE = /^(?:[NS][EW]?|[EW])$/;
    const COMPASS_BY_ANGLE = { 0: 'E', 45: 'NE', 90: 'N', 135: 'NW', 180: 'W', 225: 'SW', 270: 'S', 315: 'SE' };
    function formatTemplate(template, ...args) {
      return template.replace(/\\{(\\d+)\\}/g, (match, indexText) => {
        const index = Number(indexText);
        return index < args.length ? String(args[index]) : match;
      });
    }
    function formatRadius(value) {
      const fixed = value.toFixed(1).replace(/\\.?0+$/, '');
      return fixed === '-0' || fixed === '' ? '0' : fixed;
    }
    function encodeLabelDir(dxMath, dyMath, offsetPt, fineStep, preferCompass) {
      const step = fineStep ? 1 : 5;
      const dist = Math.hypot(dxMath, dyMath);
      let angleDeg = 90;
      let radiusFactor = 1;
      if (Number.isFinite(dxMath) && Number.isFinite(dyMath) && dist >= 1e-6) {
        const rawDeg = ((Math.atan2(dyMath, dxMath) * 180) / Math.PI % 360 + 360) % 360;
        const snapped = Math.round(rawDeg / step) * step;
        angleDeg = ((snapped % 360) + 360) % 360;
        if (angleDeg === 360) { angleDeg = 0; }
        const rawRadius = dist / Math.max(1e-6, offsetPt);
        if (rawRadius > 1.35) {
          radiusFactor = Math.min(5, Math.max(1.4, Math.round(rawRadius * 10) / 10));
        }
      }
      let token;
      if (radiusFactor > 1) {
        token = formatRadius(radiusFactor) + 'R' + angleDeg;
      } else if (preferCompass && Object.prototype.hasOwnProperty.call(COMPASS_BY_ANGLE, angleDeg)) {
        token = COMPASS_BY_ANGLE[angleDeg];
      } else {
        token = String(angleDeg);
      }
      const rad = angleDeg * Math.PI / 180;
      return {
        token,
        direction: { x: radiusFactor * Math.cos(rad), y: radiusFactor * Math.sin(rad) },
      };
    }
    function readOnlyText(reason) {
      if (reason === 'template-generated') { return i18n.readOnlyTemplateLabel; }
      if (reason === 'raw-asymptote') { return i18n.readOnlyRawLabel; }
      return i18n.readOnlyUnsupportedLabel;
    }
    function readOnlyPointText(reason) {
      if (reason === 'constructed') { return i18n.readOnlyConstructedPoint; }
      if (reason === 'template-generated') { return i18n.readOnlyTemplatePoint; }
      if (reason === 'raw-asymptote') { return i18n.readOnlyRawPoint; }
      return i18n.readOnlyUnsupportedPoint;
    }
    function readSvgLayout(svg) {
      const minX = Number(svg.getAttribute('data-tsqx-min-x'));
      const maxY = Number(svg.getAttribute('data-tsqx-max-y'));
      const scale = Number(svg.getAttribute('data-tsqx-scale'));
      const margin = Number(svg.getAttribute('data-tsqx-margin'));
      if (!Number.isFinite(minX) || !Number.isFinite(maxY) || !Number.isFinite(scale) || scale <= 0 || !Number.isFinite(margin)) {
        return null;
      }
      return { minX, maxY, scale, margin };
    }
    function clientToWorld(svg, layout, clientX, clientY) {
      const ctm = svg.getScreenCTM();
      if (!ctm || !layout) { return null; }
      const ptObj = svg.createSVGPoint();
      ptObj.x = clientX;
      ptObj.y = clientY;
      const svgPt = ptObj.matrixTransform(ctm.inverse());
      return {
        worldX: (svgPt.x - layout.margin) / layout.scale + layout.minX,
        worldY: layout.maxY - (svgPt.y - layout.margin) / layout.scale,
      };
    }

    const vscode = acquireVsCodeApi();
    const viewport = document.getElementById('viewport');
    let image = document.getElementById('figure');
    let exactRequest = 0;
    let readOnly = ${initialPreferEditing === false};
    let exactValid = true;
    function updateMode(editing) {
      instantHost.inert = !editing;
      vscode.postMessage({ type: editing ? 'editing' : 'reading' });
    }
    let preferEditing = ${initialPreferEditing === true};
    let isShowingExact = false;
    let hasInstantSvg = false;
    let currentDocVersion = undefined;
    let selectedKind = null;
    let selectedTargetId = null;
    let selectedEditable = false;
    let selectedDirToken = '';
    let selectedSourceLine = 0;
    let dragState = null;
    let suppressClick = false;
    let editStatusTimer = null;

    const instantHost = document.getElementById('instantHost');
    const dragBadge = document.getElementById('dragBadge');
    const checksBanner = document.getElementById('checksBanner');
    const inspectorEl = document.getElementById('inspector');
    const error = document.getElementById('error');
    const saved = vscode.getState() || {};
    let preferences = ${JSON.stringify(previewPreferences())};
    function applyPreferences() {
      viewport.style.padding = preferences.padding + 'px';
      checksBanner.style.maxHeight = preferences.height + 'vh';
    }
    applyPreferences();
    let zoom = saved.zoom || preferences.zoom;
    let pendingScroll = { left: saved.left || 0, top: saved.top || 0 };

    function kindLabel(kind) {
      if (kind === 'point') { return i18n.inspectorKindPoint; }
      if (kind === 'segment') { return i18n.inspectorKindSegment; }
      if (kind === 'polygon') { return i18n.inspectorKindPolygon; }
      if (kind === 'circle') { return i18n.inspectorKindCircle; }
      if (kind === 'arc') { return i18n.inspectorKindArc; }
      if (kind === 'mark') { return i18n.inspectorKindMark; }
      if (kind === 'raw') { return i18n.inspectorKindRaw; }
      return i18n.inspectorKindPath;
    }
    function hideInspector() {
      inspectorEl.classList.remove('open');
      inspectorEl.replaceChildren();
    }
    function postSelectObject(targetId, sourceLine) {
      vscode.postMessage({
        type: 'selectObject',
        targetId: targetId || null,
        sourceLine: sourceLine || undefined,
        documentVersion: currentDocVersion,
      });
    }
    function makeChip(label, active, swatchColor, onActivate) {
      const chip = document.createElement('span');
      chip.className = active ? 'chip active' : 'chip';
      chip.setAttribute('role', 'button');
      chip.setAttribute('tabindex', '0');
      if (swatchColor) {
        const swatch = document.createElement('span');
        swatch.className = 'swatch';
        swatch.style.backgroundColor = swatchColor;
        chip.appendChild(swatch);
      }
      const text = document.createElement('span');
      text.textContent = label;
      chip.appendChild(text);
      const activate = () => onActivate();
      chip.addEventListener('click', activate);
      chip.addEventListener('keydown', e => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          e.stopPropagation();
          activate();
        }
      });
      return chip;
    }
    function renderInspector(obj, catalog) {
      if (!obj) {
        hideInspector();
        return;
      }
      inspectorEl.replaceChildren();
      const header = document.createElement('div');
      header.className = 'inspector-header';
      const title = document.createElement('span');
      title.className = 'inspector-title';
      title.textContent = kindLabel(obj.objectKind) + ' · ' + obj.title;
      header.appendChild(title);
      const lineBadge = document.createElement('span');
      lineBadge.className = 'inspector-meta';
      lineBadge.textContent = formatTemplate(i18n.inspectorLineTemplate, obj.line);
      header.appendChild(lineBadge);
      if (obj.style && obj.style.hasExplicitColor) {
        const expTag = document.createElement('span');
        expTag.className = 'badge';
        expTag.textContent = i18n.inspectorExplicitColorTag;
        header.appendChild(expTag);
      }
      const closeBtn = document.createElement('span');
      closeBtn.className = 'inspector-close';
      closeBtn.setAttribute('role', 'button');
      closeBtn.setAttribute('tabindex', '0');
      closeBtn.textContent = i18n.inspectorClose;
      const closeAction = () => clearSelection();
      closeBtn.addEventListener('click', closeAction);
      closeBtn.addEventListener('keydown', e => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          closeAction();
        }
      });
      header.appendChild(closeBtn);
      inspectorEl.appendChild(header);

      const exprRow = document.createElement('div');
      exprRow.className = 'inspector-row';
      const exprText = document.createElement('span');
      exprText.className = 'inspector-expr';
      exprText.textContent = obj.expression;
      exprRow.appendChild(exprText);
      const depsText = document.createElement('span');
      depsText.className = 'inspector-meta';
      depsText.textContent = formatTemplate(i18n.inspectorDepsTemplate, obj.dependsOn.length, obj.dependents.length);
      exprRow.appendChild(depsText);
      inspectorEl.appendChild(exprRow);

      if (obj.point) {
        const ptRow = document.createElement('div');
        ptRow.className = 'inspector-row';
        const dirText = document.createElement('span');
        dirText.className = 'inspector-meta';
        dirText.textContent = formatTemplate(
          i18n.inspectorLabelDirTemplate,
          obj.point.directionText || i18n.inspectorDefaultDir
        );
        ptRow.appendChild(dirText);
        if (obj.point.labelEditable && obj.point.directionText) {
          ptRow.appendChild(makeChip(i18n.inspectorResetLabel, false, null, () => {
            vscode.postMessage({
              type: 'setLabelDirection',
              targetId: obj.targetId,
              direction: null,
              documentVersion: currentDocVersion,
              sourceLine: obj.line,
            });
          }));
        }
        inspectorEl.appendChild(ptRow);
      } else if (obj.objectKind === 'raw') {
        const roRow = document.createElement('div');
        roRow.className = 'inspector-meta';
        roRow.textContent = i18n.inspectorReadOnlyShape;
        inspectorEl.appendChild(roRow);
      } else if (obj.style && obj.editable) {
        const roleRow = document.createElement('div');
        roleRow.className = 'inspector-row';
        const roleLbl = document.createElement('span');
        roleLbl.className = 'inspector-label';
        roleLbl.textContent = i18n.inspectorRoleLabel;
        roleRow.appendChild(roleLbl);
        const outlineOpts = Array.isArray(catalog) ? catalog.filter(c => c.category === 'outline' && !c.legacy) : [];
        for (const opt of outlineOpts) {
          const isActive = obj.style.semanticOutlineRole === opt.name;
          roleRow.appendChild(makeChip(opt.name, isActive, opt.color, () => {
            vscode.postMessage({
              type: 'setDrawStyle',
              targetId: obj.targetId,
              outlineRole: opt.name,
              documentVersion: currentDocVersion,
              sourceLine: obj.line,
            });
          }));
        }
        roleRow.appendChild(makeChip(i18n.inspectorNone, !obj.style.outlineText, null, () => {
          vscode.postMessage({
            type: 'setDrawStyle',
            targetId: obj.targetId,
            outlineRole: null,
            documentVersion: currentDocVersion,
            sourceLine: obj.line,
          });
        }));
        inspectorEl.appendChild(roleRow);

        if (obj.objectKind === 'circle' || obj.objectKind === 'polygon' || obj.objectKind === 'path' || Boolean(obj.style.fillText)) {
          const fillRow = document.createElement('div');
          fillRow.className = 'inspector-row';
          const fillLbl = document.createElement('span');
          fillLbl.className = 'inspector-label';
          fillLbl.textContent = i18n.inspectorFillLabel;
          fillRow.appendChild(fillLbl);
          const fillOpts = Array.isArray(catalog) ? catalog.filter(c => c.category === 'fill') : [];
          for (const opt of fillOpts) {
            const isActive = obj.style.semanticFillRole === opt.name;
            fillRow.appendChild(makeChip(opt.name, isActive, opt.color, () => {
              vscode.postMessage({
                type: 'setDrawStyle',
                targetId: obj.targetId,
                fillRole: opt.name,
                documentVersion: currentDocVersion,
                sourceLine: obj.line,
              });
            }));
          }
          fillRow.appendChild(makeChip(i18n.inspectorNone, !obj.style.fillText, null, () => {
            vscode.postMessage({
              type: 'setDrawStyle',
              targetId: obj.targetId,
              fillRole: null,
              documentVersion: currentDocVersion,
              sourceLine: obj.line,
            });
          }));
          inspectorEl.appendChild(fillRow);
        }

        const penRow = document.createElement('div');
        penRow.className = 'inspector-row';
        const penLbl = document.createElement('span');
        penLbl.className = 'inspector-label';
        penLbl.textContent = i18n.inspectorCustomPenLabel;
        penRow.appendChild(penLbl);
        const penInput = document.createElement('input');
        penInput.type = 'text';
        penInput.id = 'customPenInput';
        penInput.className = 'inspector-input';
        penInput.value = obj.style.outlineText || '';
        penInput.placeholder = i18n.inspectorCustomPenPlaceholder;
        penInput.addEventListener('keydown', e => {
          e.stopPropagation();
          if (e.key === 'Enter') {
            e.preventDefault();
            vscode.postMessage({
              type: 'setDrawStyle',
              targetId: obj.targetId,
              explicitOutline: penInput.value,
              documentVersion: currentDocVersion,
              sourceLine: obj.line,
            });
          } else if (e.key === 'Escape') {
            e.preventDefault();
            penInput.blur();
            viewport.focus({ preventScroll: true });
          }
        });
        penRow.appendChild(penInput);
        inspectorEl.appendChild(penRow);
      }

      inspectorEl.classList.add('open');
    }

    function setEditBadge(message, isError, autoClearMs) {
      if (editStatusTimer) {
        clearTimeout(editStatusTimer);
        editStatusTimer = null;
      }
      dragBadge.textContent = message || '';
      dragBadge.className = isError ? 'badge fail' : 'badge';
      if (message && autoClearMs > 0) {
        editStatusTimer = setTimeout(() => {
          editStatusTimer = null;
          if (!dragState) {
            dragBadge.textContent = '';
            dragBadge.className = 'badge';
          }
        }, autoClearMs);
      }
    }
    function clearSelection() {
      selectedKind = null;
      selectedTargetId = null;
      selectedEditable = false;
      selectedDirToken = '';
      selectedSourceLine = 0;
      for (const el of instantHost.querySelectorAll('.selected')) {
        el.classList.remove('selected');
      }
      hideInspector();
      postSelectObject(null);
    }
    function applySelectionHighlight() {
      for (const el of instantHost.querySelectorAll('.selected')) {
        el.classList.remove('selected');
      }
      if (!selectedTargetId) { return; }
      const selector = selectedKind === 'dot'
        ? '[data-tsqx-kind="dot"]'
        : selectedKind === 'shape'
          ? '[data-tsqx-kind="shape"]'
          : '[data-tsqx-kind="label"]';
      for (const el of instantHost.querySelectorAll(selector)) {
        if (el.getAttribute('data-tsqx-target-id') === selectedTargetId) {
          el.classList.add('selected');
          selectedEditable = el.getAttribute('data-tsqx-editable') === 'true';
          selectedDirToken = el.getAttribute('data-tsqx-dir-token') || '';
          selectedSourceLine = Number(el.getAttribute('data-tsqx-line')) || 0;
          break;
        }
      }
    }
    function removeOverlay() {
      for (const ov of instantHost.querySelectorAll('[data-tsqx-drag-overlay="true"]')) {
        ov.remove();
      }
    }
    function restoreLabelPosition(state) {
      if (state.isGroup) {
        if (state.origTransform !== null) {
          state.el.setAttribute('transform', state.origTransform);
        } else {
          state.el.removeAttribute('transform');
        }
      } else {
        if (state.origX !== null) { state.el.setAttribute('x', state.origX); }
        if (state.origY !== null) { state.el.setAttribute('y', state.origY); }
      }
    }
    function updateOverlay(svg, anchorX, anchorY, targetX, targetY) {
      let overlay = svg.querySelector('[data-tsqx-drag-overlay="true"]');
      if (!overlay) {
        overlay = document.createElementNS(SVG_NS, 'g');
        overlay.setAttribute('data-tsqx-drag-overlay', 'true');
        overlay.setAttribute('pointer-events', 'none');
        const line = document.createElementNS(SVG_NS, 'line');
        line.setAttribute('stroke', '#0072B2');
        line.setAttribute('stroke-width', '0.6');
        line.setAttribute('stroke-dasharray', '2,2');
        const dot = document.createElementNS(SVG_NS, 'circle');
        dot.setAttribute('r', '1.6');
        dot.setAttribute('fill', '#0072B2');
        overlay.appendChild(line);
        overlay.appendChild(dot);
        svg.appendChild(overlay);
      }
      const line = overlay.firstChild;
      const dot = overlay.lastChild;
      line.setAttribute('x1', anchorX.toFixed(2));
      line.setAttribute('y1', anchorY.toFixed(2));
      line.setAttribute('x2', targetX.toFixed(2));
      line.setAttribute('y2', targetY.toFixed(2));
      dot.setAttribute('cx', anchorX.toFixed(2));
      dot.setAttribute('cy', anchorY.toFixed(2));
    }
    function cancelActiveDrag() {
      if (!dragState) { return false; }
      const state = dragState;
      dragState = null;
      if (state.rafId) {
        cancelAnimationFrame(state.rafId);
      }
      try { state.captureEl.releasePointerCapture(state.pointerId); } catch {}
      instantHost.classList.remove('degenerate');
      if (state.kind === 'dot') {
        if (state.started) {
          vscode.postMessage({ type: 'dragFreePointCancel', targetId: state.targetId });
        }
      } else {
        state.el.classList.remove('dragging');
        restoreLabelPosition(state);
        removeOverlay();
      }
      setEditBadge('', false, 0);
      return true;
    }

    function persist() {
      vscode.setState({ zoom, left: viewport.scrollLeft, top: viewport.scrollTop });
    }
    function applyZoom() {
      const w = (zoom * 100) + '%';
      document.getElementById('paper').style.width = w;
      instantHost.style.width = '100%';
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
    function showExact() {
      if (preferEditing && hasInstantSvg) { return; }
      cancelActiveDrag();
      hideInspector();
      setEditBadge('', false, 0);
      error.style.display = 'none';
      instantHost.style.display = 'none';
      image.style.display = 'inline-block';
      isShowingExact = true;
      updateMode(false);
      applyZoom();
      requestAnimationFrame(() => {
        viewport.scrollLeft = pendingScroll.left;
        viewport.scrollTop = pendingScroll.top;
      });
    }
    function showInstantView() {
      if (!hasInstantSvg) { return; }
      error.style.display = 'none';
      image.style.display = 'none';
      instantHost.style.display = 'inline-block';
      setEditBadge('', false, 0);
      isShowingExact = false;
      updateMode(!readOnly);
      applySelectionHighlight();
      applyZoom();
      requestAnimationFrame(() => {
        viewport.scrollLeft = pendingScroll.left;
        viewport.scrollTop = pendingScroll.top;
      });
    }
    function chooseMode(edit) {
      if (edit && !hasInstantSvg) { return; }
      pendingScroll = { left: viewport.scrollLeft, top: viewport.scrollTop };
      preferEditing = edit;
      readOnly = !edit;
      if (!edit) { cancelActiveDrag(); hideInspector(); }
      if (!edit && exactValid && image.naturalWidth > 0) { showExact(); }
      else if (hasInstantSvg) { showInstantView(); }
    }
    function togglePreviewMode() {
      chooseMode(isShowingExact || readOnly);
    }
    viewport.addEventListener('wheel', event => {
      // Chromium reports trackpad pinch as Ctrl+wheel. Leave ordinary scrolling native.
      if (!(event.ctrlKey || event.metaKey) || !event.deltaY) { return; }
      event.preventDefault();
      viewport.focus({ preventScroll: true });
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? viewport.clientHeight : 1;
      setZoom(zoom * Math.exp(-event.deltaY * unit * 0.002 * preferences.sensitivity), event.clientX, event.clientY);
    }, { passive: false });
    viewport.addEventListener('keydown', event => {
      if (event.ctrlKey || event.metaKey || event.altKey) { return; }
      const tag = event.target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') { return; }
      if (!dragState && event.key.toLowerCase() === 'm') { togglePreviewMode(); return; }
      if (!dragState && event.key.toLowerCase() === 'c') { toggleChecksBanner(); return; }
      if (event.key === 'Escape') {
        if (!cancelActiveDrag()) {
          clearSelection();
          setEditBadge('', false, 0);
        }
        event.preventDefault();
        return;
      }
      if (readOnly) { return; }
      if ((event.key === 'Backspace' || event.key === 'Delete') && !dragState && !isShowingExact) {
        if (selectedKind === 'label' && selectedTargetId && selectedEditable && selectedDirToken) {
          vscode.postMessage({
            type: 'setLabelDirection',
            targetId: selectedTargetId,
            direction: null,
            documentVersion: currentDocVersion,
            sourceLine: selectedSourceLine || undefined,
          });
          event.preventDefault();
        }
        return;
      }
      const rect = viewport.getBoundingClientRect();
      if (event.key === '0') {
        zoom = 1;
        viewport.scrollTo(0, 0);
        applyZoom();
      } else if (event.key === '+' || event.key === '=' || event.key === '-') {
        setZoom(event.key === '-' ? zoom / preferences.step : zoom * preferences.step,
          rect.left + rect.width / 2, rect.top + rect.height / 2);
      } else {
        return;
      }
      event.preventDefault();
    });
    viewport.addEventListener('scroll', persist, { passive: true });

    instantHost.addEventListener('pointerdown', event => {
      if (event.ctrlKey || event.metaKey || event.altKey) { return; }
      if (event.pointerType === 'mouse' && event.button !== 0) { return; }
      const hitEl = event.target?.closest('[data-tsqx-kind="label"], [data-tsqx-kind="dot"]');
      if (!hitEl) {
        if (!event.target?.closest('[data-tsqx-kind="shape"]')) {
          clearSelection();
        }
        return;
      }
      viewport.focus({ preventScroll: true });
      const svg = instantHost.querySelector('svg');
      if (!svg) { return; }
      const kind = hitEl.getAttribute('data-tsqx-kind');
      const targetId = hitEl.getAttribute('data-tsqx-target-id') || '';
      const editable = hitEl.getAttribute('data-tsqx-editable') === 'true' && Boolean(targetId);
      const sourceLine = Number(hitEl.getAttribute('data-tsqx-line')) || 0;
      const pointName = hitEl.getAttribute('data-tsqx-point-name') || '';

      if (kind === 'dot') {
        const layout = readSvgLayout(svg);
        selectedKind = 'dot';
        selectedTargetId = targetId || null;
        selectedEditable = editable;
        selectedDirToken = '';
        selectedSourceLine = sourceLine;
        applySelectionHighlight();
        // Capture on instantHost (not dotEl) because dragPreview replaces the SVG element on every frame.
        try { instantHost.setPointerCapture(event.pointerId); } catch {}
        dragState = {
          kind: 'dot',
          pointerId: event.pointerId,
          captureEl: instantHost,
          el: hitEl,
          svg,
          layout,
          startClientX: event.clientX,
          startClientY: event.clientY,
          moved: false,
          started: false,
          editable,
          readOnlyReason: hitEl.getAttribute('data-tsqx-readonly-reason') || 'unsupported-syntax',
          targetId,
          pointName,
          sourceLine,
          lastStatus: 'valid',
          pendingMove: null,
          rafId: 0,
        };
        if (editable) {
          event.preventDefault();
        }
        return;
      }

      const origDirToken = hitEl.getAttribute('data-tsqx-dir-token') || '';
      const isGroup = hitEl.tagName.toLowerCase() === 'g';
      const origTransform = hitEl.getAttribute('transform');
      let origTx = 0;
      let origTy = 0;
      if (isGroup && origTransform) {
        const m = /translate\\(\\s*([-\\d.]+)\\s*,\\s*([-\\d.]+)\\s*\\)/.exec(origTransform);
        if (m) {
          origTx = Number(m[1]) || 0;
          origTy = Number(m[2]) || 0;
        }
      }
      const origX = hitEl.getAttribute('x');
      const origY = hitEl.getAttribute('y');
      selectedKind = 'label';
      selectedTargetId = targetId || null;
      selectedEditable = editable;
      selectedDirToken = origDirToken;
      selectedSourceLine = sourceLine;
      applySelectionHighlight();
      try { hitEl.setPointerCapture(event.pointerId); } catch {}
      dragState = {
        kind: 'label',
        pointerId: event.pointerId,
        captureEl: hitEl,
        el: hitEl,
        svg,
        startClientX: event.clientX,
        startClientY: event.clientY,
        moved: false,
        editable,
        readOnlyReason: hitEl.getAttribute('data-tsqx-readonly-reason') || 'unsupported-syntax',
        targetId,
        pointName,
        sourceLine,
        origDirToken,
        preferCompass: COMPASS_RE.test(origDirToken),
        anchorX: Number(hitEl.getAttribute('data-tsqx-anchor-x')) || 0,
        anchorY: Number(hitEl.getAttribute('data-tsqx-anchor-y')) || 0,
        offsetPt: Number(hitEl.getAttribute('data-tsqx-offset-pt')) || 8.5,
        origLabelX: Number(hitEl.getAttribute('data-tsqx-label-x')) || 0,
        origLabelY: Number(hitEl.getAttribute('data-tsqx-label-y')) || 0,
        isGroup,
        origTransform,
        origTx,
        origTy,
        origX,
        origY,
        nextToken: null,
        rafId: 0,
      };
      if (editable) {
        event.preventDefault();
      }
    });

    instantHost.addEventListener('pointermove', event => {
      if (!dragState || event.pointerId !== dragState.pointerId) { return; }
      const dist = Math.hypot(event.clientX - dragState.startClientX, event.clientY - dragState.startClientY);
      if (!dragState.moved && dist < 4) { return; }
      dragState.moved = true;

      if (dragState.kind === 'dot') {
        if (!dragState.editable) {
          setEditBadge(readOnlyPointText(dragState.readOnlyReason), false, 0);
          return;
        }
        const liveSvg = instantHost.querySelector('svg') || dragState.svg;
        const world = clientToWorld(liveSvg, dragState.layout, event.clientX, event.clientY);
        if (!world) { return; }
        if (!dragState.started) {
          dragState.started = true;
          vscode.postMessage({
            type: 'dragFreePointStart',
            targetId: dragState.targetId,
            documentVersion: currentDocVersion,
            sourceLine: dragState.sourceLine || undefined,
          });
        }
        dragState.pendingMove = {
          worldX: world.worldX,
          worldY: world.worldY,
          fineStep: event.shiftKey,
        };
        if (!dragState.rafId) {
          dragState.rafId = requestAnimationFrame(() => {
            if (!dragState || dragState.kind !== 'dot' || !dragState.pendingMove) { return; }
            const move = dragState.pendingMove;
            dragState.pendingMove = null;
            dragState.rafId = 0;
            vscode.postMessage({
              type: 'dragFreePointMove',
              targetId: dragState.targetId,
              worldX: move.worldX,
              worldY: move.worldY,
              fineStep: move.fineStep,
              documentVersion: currentDocVersion,
              sourceLine: dragState.sourceLine || undefined,
            });
          });
        }
        return;
      }

      if (!dragState.editable) {
        setEditBadge(readOnlyText(dragState.readOnlyReason), false, 0);
        return;
      }
      dragState.el.classList.add('dragging');
      const ctm = dragState.svg.getScreenCTM();
      if (!ctm) { return; }
      const ptObj = dragState.svg.createSVGPoint();
      ptObj.x = event.clientX;
      ptObj.y = event.clientY;
      const svgPt = ptObj.matrixTransform(ctm.inverse());
      const dxMath = svgPt.x - dragState.anchorX;
      const dyMath = dragState.anchorY - svgPt.y;
      const encoded = encodeLabelDir(dxMath, dyMath, dragState.offsetPt, event.shiftKey, dragState.preferCompass);
      dragState.nextToken = encoded.token;
      const newLx = dragState.anchorX + encoded.direction.x * dragState.offsetPt;
      const newLy = dragState.anchorY - encoded.direction.y * dragState.offsetPt;
      const shiftX = newLx - dragState.origLabelX;
      const shiftY = newLy - dragState.origLabelY;
      if (dragState.isGroup) {
        dragState.el.setAttribute(
          'transform',
          'translate(' + (dragState.origTx + shiftX).toFixed(2) + ',' + (dragState.origTy + shiftY).toFixed(2) + ')'
        );
      } else {
        dragState.el.setAttribute('x', ((Number(dragState.origX) || 0) + shiftX).toFixed(2));
        dragState.el.setAttribute('y', ((Number(dragState.origY) || 0) + shiftY).toFixed(2));
      }
      updateOverlay(dragState.svg, dragState.anchorX, dragState.anchorY, newLx, newLy);
      setEditBadge(formatTemplate(i18n.dragPreviewTemplate, dragState.pointName, encoded.token), false, 0);
    });

    function finishPointer(event, cancelled) {
      if (!dragState || event.pointerId !== dragState.pointerId) { return; }
      const state = dragState;
      dragState = null;
      if (state.rafId) {
        cancelAnimationFrame(state.rafId);
      }
      try { state.captureEl.releasePointerCapture(state.pointerId); } catch {}
      instantHost.classList.remove('degenerate');

      if (state.kind === 'dot') {
        if (cancelled) {
          if (state.started) {
            vscode.postMessage({ type: 'dragFreePointCancel', targetId: state.targetId });
          }
          setEditBadge('', false, 0);
          return;
        }
        suppressClick = true;
        setTimeout(() => { suppressClick = false; }, 0);
        if (!state.moved) {
          if (!state.editable) {
            setEditBadge(readOnlyPointText(state.readOnlyReason), false, 2500);
          }
          if (state.targetId) {
            postSelectObject(state.targetId, state.sourceLine);
          }
          if (state.sourceLine > 0) {
            vscode.postMessage({ type: 'revealLine', line: state.sourceLine });
          }
          return;
        }
        if (!state.editable) {
          setEditBadge(readOnlyPointText(state.readOnlyReason), false, 3000);
          return;
        }
        const liveSvg = instantHost.querySelector('svg') || state.svg;
        const world = clientToWorld(liveSvg, state.layout, event.clientX, event.clientY) ?? state.pendingMove;
        if (state.started && world) {
          setEditBadge(dragBadge.textContent, false, 1800);
          vscode.postMessage({
            type: 'dragFreePointCommit',
            targetId: state.targetId,
            worldX: world.worldX,
            worldY: world.worldY,
            fineStep: event.shiftKey,
            documentVersion: currentDocVersion,
            sourceLine: state.sourceLine || undefined,
          });
        } else if (state.started) {
          vscode.postMessage({ type: 'dragFreePointCancel', targetId: state.targetId });
        }
        return;
      }

      state.el.classList.remove('dragging');
      removeOverlay();
      if (cancelled) {
        restoreLabelPosition(state);
        setEditBadge('', false, 0);
        return;
      }
      suppressClick = true;
      setTimeout(() => { suppressClick = false; }, 0);
      if (!state.moved) {
        if (!state.editable) {
          setEditBadge(readOnlyText(state.readOnlyReason), false, 2500);
        }
        if (state.targetId) {
          postSelectObject(state.targetId, state.sourceLine);
        }
        if (state.sourceLine > 0) {
          vscode.postMessage({ type: 'revealLine', line: state.sourceLine });
        }
        return;
      }
      if (!state.editable) {
        setEditBadge(readOnlyText(state.readOnlyReason), false, 3000);
        return;
      }
      if (state.nextToken && state.nextToken !== state.origDirToken) {
        setEditBadge(formatTemplate(i18n.dragPreviewTemplate, state.pointName, state.nextToken), false, 1800);
        vscode.postMessage({
          type: 'setLabelDirection',
          targetId: state.targetId,
          direction: state.nextToken,
          documentVersion: currentDocVersion,
          sourceLine: state.sourceLine || undefined,
        });
      } else {
        restoreLabelPosition(state);
        setEditBadge('', false, 0);
      }
    }

    instantHost.addEventListener('pointerup', event => finishPointer(event, false));
    instantHost.addEventListener('pointercancel', event => finishPointer(event, true));

    instantHost.addEventListener('click', event => {
      if (suppressClick) {
        suppressClick = false;
        return;
      }
      const shapeEl = event.target?.closest('[data-tsqx-kind="shape"]');
      if (shapeEl) {
        const targetId = shapeEl.getAttribute('data-tsqx-target-id') || '';
        const line = Number(shapeEl.getAttribute('data-tsqx-line')) || 0;
        if (targetId) {
          selectedKind = 'shape';
          selectedTargetId = targetId;
          selectedEditable = shapeEl.getAttribute('data-tsqx-editable') === 'true';
          selectedDirToken = '';
          selectedSourceLine = line;
          applySelectionHighlight();
          postSelectObject(targetId, line);
        }
        if (Number.isSafeInteger(line) && line > 0) {
          vscode.postMessage({ type: 'revealLine', line });
        }
        return;
      }
      const target = event.target?.closest('[data-tsqx-line]');
      if (target) {
        const line = Number(target.getAttribute('data-tsqx-line'));
        if (Number.isSafeInteger(line) && line > 0) {
          vscode.postMessage({ type: 'revealLine', line });
        }
      }
    });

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

    let checksExpanded = null;
    let lastChecks = [];
    let lastDegeneracies = [];
    function makeLineJumpBadge(line) {
      const tag = document.createElement('span');
      tag.className = 'check-line';
      tag.setAttribute('role', 'button');
      tag.setAttribute('tabindex', '0');
      tag.textContent = 'L' + line;
      const jump = e => {
        e.stopPropagation();
        vscode.postMessage({ type: 'revealLine', line });
      };
      tag.addEventListener('click', jump);
      tag.addEventListener('keydown', e => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          jump(e);
        }
      });
      return tag;
    }
    function toggleChecksBanner() {
      if (lastChecks.length === 0 && lastDegeneracies.length === 0) { return; }
      const currentlyOpen = checksBanner.style.display === 'flex';
      checksExpanded = !currentlyOpen;
      renderChecks(lastChecks, lastDegeneracies);
    }
    function renderChecks(checks, degeneracies) {
      const checkList = Array.isArray(checks) ? checks : [];
      const degList = Array.isArray(degeneracies) ? degeneracies : [];
      lastChecks = checkList;
      lastDegeneracies = degList;
      if (checkList.length === 0 && degList.length === 0) {
        checksBanner.style.display = 'none';
        checksBanner.replaceChildren();
        return;
      }
      const failedChecks = checkList.filter(c => !c.passed);
      const hardDegs = degList.filter(d => d.severity === 'error');
      const warnDegs = degList.filter(d => d.severity !== 'error');
      const failCount = failedChecks.length + hardDegs.length;
      const warnCount = warnDegs.length;

      const shouldShow = checksExpanded !== null ? checksExpanded : (failCount > 0 || warnCount > 0);
      if (!shouldShow) {
        checksBanner.style.display = 'none';
        return;
      }

      checksBanner.className = failCount > 0 ? '' : (warnCount > 0 ? 'warn' : 'ok');
      checksBanner.replaceChildren();

      for (const c of checkList) {
        const row = document.createElement('div');
        row.className = 'check-item';
        const statusEl = document.createElement('span');
        statusEl.className = 'check-status';
        statusEl.textContent = c.passed ? i18n.checkPassedPrefix : i18n.checkFailedPrefix;
        row.appendChild(statusEl);
        if (typeof c.line === 'number' && c.line > 0) {
          row.appendChild(makeLineJumpBadge(c.line));
        }
        const msgEl = document.createElement('span');
        msgEl.textContent = (c.name ? c.name + ': ' : '') + (c.message || '');
        row.appendChild(msgEl);
        if (c.detail || c.condition) {
          const detailEl = document.createElement('span');
          detailEl.className = 'check-detail';
          const parts = [];
          if (c.detail) { parts.push(c.detail); }
          if (c.condition) { parts.push(c.condition); }
          detailEl.textContent = '(' + parts.join(' · ') + ')';
          row.appendChild(detailEl);
        }
        if (!c.passed && c.remediationHint) {
          const hintEl = document.createElement('span');
          hintEl.className = 'check-hint';
          hintEl.textContent = '— ' + c.remediationHint;
          row.appendChild(hintEl);
        }
        checksBanner.appendChild(row);
      }

      for (const d of degList) {
        const row = document.createElement('div');
        row.className = 'check-item';
        const statusEl = document.createElement('span');
        statusEl.className = 'check-status';
        statusEl.textContent = d.severity === 'error' ? i18n.checkFailedPrefix : i18n.warningPrefix;
        row.appendChild(statusEl);
        if (typeof d.line === 'number' && d.line > 0) {
          row.appendChild(makeLineJumpBadge(d.line));
        }
        const msgEl = document.createElement('span');
        msgEl.textContent = d.message || '';
        row.appendChild(msgEl);
        if (d.remediationHint) {
          const hintEl = document.createElement('span');
          hintEl.className = 'check-hint';
          hintEl.textContent = '— ' + d.remediationHint;
          row.appendChild(hintEl);
        }
        checksBanner.appendChild(row);
      }

      const note = document.createElement('div');
      note.className = 'check-note';
      note.textContent = i18n.numericalCheckDisclaimer;
      checksBanner.appendChild(note);
      checksBanner.style.display = 'flex';
    }

    window.addEventListener('message', event => {
      if (event.data.type === 'preferEditing') {
        chooseMode(event.data.enabled);
      } else if (event.data.type === 'canvasBackground') {
        if (event.data.preferences) { preferences = event.data.preferences; applyPreferences(); }
        document.body.dataset.paper = event.data.value;
        document.body.dataset.shadow = event.data.shadow || 'auto';
        syncPaper();
      } else if (event.data.type === 'update') {
        pendingScroll = { left: viewport.scrollLeft, top: viewport.scrollTop };
        const request = ++exactRequest;
        const nextImage = new Image();
        nextImage.id = image.id;
        nextImage.alt = image.alt;
        nextImage.addEventListener('load', () => {
          if (request !== exactRequest) { return; }
          image.replaceWith(nextImage);
          image = nextImage;
          exactValid = true;
          if (preferEditing && hasInstantSvg) { image.style.display = 'none'; }
          else { showExact(); }
        }, { once: true });
        nextImage.src = event.data.uri;
      } else if (event.data.type === 'invalidateExact') {
        exactRequest += 1;
        exactValid = false;
        if (isShowingExact) {
          isShowingExact = false;
        }
      } else if (event.data.type === 'editStatus') {
        setEditBadge(event.data.message, Boolean(event.data.isError), preferences.duration);
      } else if (event.data.type === 'inspector') {
        renderInspector(event.data.object || null, event.data.catalog || []);
      } else if (event.data.type === 'dragPreview') {
        renderChecks(event.data.checks, event.data.degeneracies);
        const isDegenerate = event.data.status === 'degenerate';
        instantHost.classList.toggle('degenerate', isDegenerate);
        if (dragState && dragState.kind === 'dot' && dragState.targetId === event.data.targetId) {
          dragState.lastStatus = event.data.status;
        }
        if (event.data.svg) {
          const parsed = new DOMParser().parseFromString(event.data.svg, 'image/svg+xml');
          const svgEl = parsed.documentElement;
          if (svgEl && svgEl.tagName.toLowerCase() === 'svg') {
            // Do NOT call cancelActiveDrag() — keep instantHost pointer capture alive.
            instantHost.replaceChildren(document.importNode(svgEl, true));
            hasInstantSvg = true;
            applySelectionHighlight();
            if (dragState && dragState.kind === 'dot') {
              for (const dotEl of instantHost.querySelectorAll('[data-tsqx-kind="dot"]')) {
                if (dotEl.getAttribute('data-tsqx-target-id') === dragState.targetId) {
                  dotEl.classList.add('dragging');
                  break;
                }
              }
            }
          }
        }
        if (isDegenerate) {
          setEditBadge(
            formatTemplate(i18n.degenerateRetainedTemplate, event.data.line || '?', event.data.message || ''),
            true,
            0
          );
        } else if (event.data.status === 'branch-switched' && event.data.branchSwitch) {
          const branchMsg = formatTemplate(
            i18n.branchSwitchTemplate,
            event.data.branchSwitch.op,
            event.data.branchSwitch.line
          );
          const posMsg = formatTemplate(i18n.pointDragTemplate, event.data.pointName || '', event.data.displayText || '');
          setEditBadge(posMsg + ' · ' + branchMsg, true, 0);
        } else {
          setEditBadge(
            formatTemplate(i18n.pointDragTemplate, event.data.pointName || '', event.data.displayText || ''),
            false,
            0
          );
        }
      } else if (event.data.type === 'instant') {
        renderChecks(event.data.checks, event.data.degeneracies);
        currentDocVersion = typeof event.data.documentVersion === 'number'
          ? event.data.documentVersion
          : currentDocVersion;
        if (event.data.supported && event.data.svg) {
          pendingScroll = { left: viewport.scrollLeft, top: viewport.scrollTop };
          const parsed = new DOMParser().parseFromString(event.data.svg, 'image/svg+xml');
          const svgEl = parsed.documentElement;
          if (svgEl && svgEl.tagName.toLowerCase() === 'svg') {
            cancelActiveDrag();
            instantHost.classList.remove('degenerate');
            instantHost.replaceChildren(document.importNode(svgEl, true));
            hasInstantSvg = true;
            showInstantView();
          }
        } else {
          cancelActiveDrag();
          hasInstantSvg = false;
          updateMode(false);
          instantHost.style.display = 'none';
          isShowingExact = false;
          setEditBadge(image.naturalWidth ? i18n.previousCompiledPreview : i18n.waitingForCompilation, false, 0);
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
