import * as crypto from 'crypto';
import * as path from 'path';
import * as vscode from 'vscode';
import { InstantPreviewResult } from './livePreviewEngine';
import { LabelDirectionEditRequest } from './labelSync';
import {
  escapeHtml,
  getPreviewHtmlLang,
  getPreviewStrings,
  PreviewI18nStrings,
  serializeJsonForScript,
} from './previewI18n';

interface WebviewMessage {
  type?: string;
  line?: number;
  targetId?: string;
  direction?: string | null;
  documentVersion?: number;
  sourceLine?: number;
}

export class PreviewManager implements vscode.Disposable {
  private readonly panels = new Map<string, vscode.WebviewPanel>();

  private lineClickHandler?: (sourcePath: string, line: number) => void;
  private labelEditHandler?: (sourcePath: string, request: LabelDirectionEditRequest) => void;

  onDidClickLine(handler: (sourcePath: string, line: number) => void): void {
    this.lineClickHandler = handler;
  }

  onDidEditLabel(handler: (sourcePath: string, request: LabelDirectionEditRequest) => void): void {
    this.labelEditHandler = handler;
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

  showInstant(
    sourcePath: string,
    preview: InstantPreviewResult,
    extraResourceRoot?: string,
    documentVersion?: number
  ): void {
    const existing = this.panels.get(sourcePath);
    if (existing) {
      existing.reveal(vscode.ViewColumn.Beside, true);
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
    panel.webview.onDidReceiveMessage((message: WebviewMessage) => {
      if (message?.type === 'revealLine' && typeof message.line === 'number'
        && Number.isSafeInteger(message.line) && message.line > 0) {
        this.lineClickHandler?.(sourcePath, message.line);
      } else if (
        message?.type === 'setLabelDirection'
        && typeof message.targetId === 'string'
        && message.targetId.length > 0
        && (message.direction === null || typeof message.direction === 'string')
      ) {
        const documentVersion = typeof message.documentVersion === 'number'
          && Number.isSafeInteger(message.documentVersion) && message.documentVersion >= 0
          ? message.documentVersion
          : undefined;
        const sourceLine = typeof message.sourceLine === 'number'
          && Number.isSafeInteger(message.sourceLine) && message.sourceLine > 0
          ? message.sourceLine
          : undefined;
        this.labelEditHandler?.(sourcePath, {
          targetId: message.targetId,
          direction: message.direction,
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
      theme: preview.theme,
      elapsedMs: preview.elapsedMs,
      documentVersion,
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
    .badge.clickable { cursor: pointer; user-select: none; }
    #checksBadge:empty, #dragBadge:empty { display: none; }
    #status { margin-left: auto; opacity: .8; }
    #checksBanner { display: none; padding: 6px 10px; font-size: 12px; border-bottom: 1px solid var(--vscode-panel-border); background: rgba(185, 28, 28, 0.14); color: var(--vscode-errorForeground); text-align: left; }
    #viewport { grid-row: 3; overflow: auto; padding: 24px; text-align: center; }
    #figure { display: ${svgUri ? 'inline-block' : 'none'}; width: 100%; max-width: none; height: auto; background: white; box-shadow: 0 2px 12px rgba(0,0,0,.22); }
    #instantHost { display: none; margin: 0 auto; background: white; box-shadow: 0 2px 12px rgba(0,0,0,.22); }
    #instantHost [data-tsqx-line] { cursor: pointer; }
    #instantHost [data-tsqx-kind="label"][data-tsqx-editable="true"] { cursor: grab; touch-action: none; user-select: none; }
    #instantHost [data-tsqx-kind="label"][data-tsqx-editable="true"].dragging { cursor: grabbing; }
    #instantHost [data-tsqx-kind="label"].selected { filter: drop-shadow(0 0 2px var(--vscode-focusBorder, #007fd4)); }
    #instantHost svg { display: block; width: 100%; height: auto; }
    #error { display: none; color: var(--vscode-errorForeground); padding: 8px; }
  </style>
</head>
<body>
  <div id="toolbar">
    <span id="modeBadge" class="badge" tabindex="0">${escapeHtml(i18n.preview)}</span>
    <span id="checksBadge" class="badge"></span>
    <span id="dragBadge" class="badge"></span>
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

    const vscode = acquireVsCodeApi();
    const viewport = document.getElementById('viewport');
    let image = document.getElementById('figure');
    let exactRequest = 0;
    let isShowingExact = false;
    let hasInstantSvg = false;
    let currentDocVersion = undefined;
    let lastInstantMeta = null;
    let selectedTargetId = null;
    let selectedEditable = false;
    let selectedDirToken = '';
    let selectedSourceLine = 0;
    let dragState = null;
    let suppressClick = false;
    let editStatusTimer = null;

    const instantHost = document.getElementById('instantHost');
    const modeBadge = document.getElementById('modeBadge');
    const checksBadge = document.getElementById('checksBadge');
    const dragBadge = document.getElementById('dragBadge');
    const checksBanner = document.getElementById('checksBanner');
    const error = document.getElementById('error');
    const status = document.getElementById('status');
    const saved = vscode.getState() || {};
    let zoom = saved.zoom || 1;
    let pendingScroll = { left: saved.left || 0, top: saved.top || 0 };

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
      selectedTargetId = null;
      selectedEditable = false;
      selectedDirToken = '';
      selectedSourceLine = 0;
      for (const el of instantHost.querySelectorAll('[data-tsqx-kind="label"].selected')) {
        el.classList.remove('selected');
      }
    }
    function applySelectionHighlight() {
      for (const el of instantHost.querySelectorAll('[data-tsqx-kind="label"].selected')) {
        el.classList.remove('selected');
      }
      if (!selectedTargetId) { return; }
      for (const el of instantHost.querySelectorAll('[data-tsqx-kind="label"]')) {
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
      try { state.el.releasePointerCapture(state.pointerId); } catch {}
      state.el.classList.remove('dragging');
      restoreLabelPosition(state);
      removeOverlay();
      setEditBadge('', false, 0);
      return true;
    }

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
    function updateModeBadgeHint() {
      if (isShowingExact) {
        modeBadge.className = hasInstantSvg ? 'badge ok clickable' : 'badge ok';
        modeBadge.title = hasInstantSvg ? i18n.switchToInteractiveHint : i18n.readOnlyAsymptoteHint;
      } else if (hasInstantSvg) {
        const canSwitchToCompiled = image.naturalWidth > 0;
        modeBadge.className = canSwitchToCompiled ? 'badge clickable' : 'badge';
        modeBadge.title = canSwitchToCompiled ? i18n.switchToCompiledHint : i18n.interactiveHint;
      } else {
        modeBadge.className = 'badge';
        modeBadge.title = '';
      }
    }
    function showExact() {
      cancelActiveDrag();
      error.style.display = 'none';
      instantHost.style.display = 'none';
      image.style.display = 'inline-block';
      isShowingExact = true;
      modeBadge.textContent = i18n.compiledSvg;
      updateModeBadgeHint();
      applyZoom();
      requestAnimationFrame(() => {
        viewport.scrollLeft = pendingScroll.left;
        viewport.scrollTop = pendingScroll.top;
      });
    }
    function showInstantView() {
      if (!hasInstantSvg || !lastInstantMeta) { return; }
      error.style.display = 'none';
      image.style.display = 'none';
      instantHost.style.display = 'inline-block';
      isShowingExact = false;
      modeBadge.textContent = formatTemplate(i18n.instantSvgTemplate, lastInstantMeta.ms, lastInstantMeta.theme);
      updateModeBadgeHint();
      applySelectionHighlight();
      applyZoom();
      requestAnimationFrame(() => {
        viewport.scrollLeft = pendingScroll.left;
        viewport.scrollTop = pendingScroll.top;
      });
    }
    function togglePreviewMode() {
      if (isShowingExact && hasInstantSvg) {
        pendingScroll = { left: viewport.scrollLeft, top: viewport.scrollTop };
        showInstantView();
      } else if (!isShowingExact && image.naturalWidth > 0) {
        pendingScroll = { left: viewport.scrollLeft, top: viewport.scrollTop };
        showExact();
      }
    }
    modeBadge.addEventListener('click', togglePreviewMode);
    modeBadge.addEventListener('keydown', event => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        togglePreviewMode();
      }
    });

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
      if (event.key === 'Escape') {
        if (!cancelActiveDrag()) {
          clearSelection();
          setEditBadge('', false, 0);
        }
        event.preventDefault();
        return;
      }
      if ((event.key === 'Backspace' || event.key === 'Delete') && !dragState && !isShowingExact) {
        if (selectedTargetId && selectedEditable && selectedDirToken) {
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
        setZoom(event.key === '-' ? zoom / 1.2 : zoom * 1.2,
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
      const labelEl = event.target?.closest('[data-tsqx-kind="label"]');
      if (!labelEl) {
        clearSelection();
        return;
      }
      viewport.focus({ preventScroll: true });
      const svg = instantHost.querySelector('svg');
      if (!svg) { return; }
      const targetId = labelEl.getAttribute('data-tsqx-target-id') || '';
      const editable = labelEl.getAttribute('data-tsqx-editable') === 'true' && Boolean(targetId);
      const origDirToken = labelEl.getAttribute('data-tsqx-dir-token') || '';
      const sourceLine = Number(labelEl.getAttribute('data-tsqx-line')) || 0;
      const isGroup = labelEl.tagName.toLowerCase() === 'g';
      const origTransform = labelEl.getAttribute('transform');
      let origTx = 0;
      let origTy = 0;
      if (isGroup && origTransform) {
        const m = /translate\\(\\s*([-\\d.]+)\\s*,\\s*([-\\d.]+)\\s*\\)/.exec(origTransform);
        if (m) {
          origTx = Number(m[1]) || 0;
          origTy = Number(m[2]) || 0;
        }
      }
      const origX = labelEl.getAttribute('x');
      const origY = labelEl.getAttribute('y');
      selectedTargetId = targetId || null;
      selectedEditable = editable;
      selectedDirToken = origDirToken;
      selectedSourceLine = sourceLine;
      applySelectionHighlight();
      try { labelEl.setPointerCapture(event.pointerId); } catch {}
      dragState = {
        pointerId: event.pointerId,
        el: labelEl,
        svg,
        startClientX: event.clientX,
        startClientY: event.clientY,
        moved: false,
        editable,
        readOnlyReason: labelEl.getAttribute('data-tsqx-readonly-reason') || 'unsupported-syntax',
        targetId,
        pointName: labelEl.getAttribute('data-tsqx-point-name') || '',
        sourceLine,
        origDirToken,
        preferCompass: COMPASS_RE.test(origDirToken),
        anchorX: Number(labelEl.getAttribute('data-tsqx-anchor-x')) || 0,
        anchorY: Number(labelEl.getAttribute('data-tsqx-anchor-y')) || 0,
        offsetPt: Number(labelEl.getAttribute('data-tsqx-offset-pt')) || 8.5,
        origLabelX: Number(labelEl.getAttribute('data-tsqx-label-x')) || 0,
        origLabelY: Number(labelEl.getAttribute('data-tsqx-label-y')) || 0,
        isGroup,
        origTransform,
        origTx,
        origTy,
        origX,
        origY,
        nextToken: null,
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
      try { state.el.releasePointerCapture(state.pointerId); } catch {}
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
          updateModeBadgeHint();
        }
      } else if (event.data.type === 'editStatus') {
        setEditBadge(event.data.message, Boolean(event.data.isError), 3500);
      } else if (event.data.type === 'instant') {
        renderChecks(event.data.checks);
        currentDocVersion = typeof event.data.documentVersion === 'number'
          ? event.data.documentVersion
          : currentDocVersion;
        if (event.data.supported && event.data.svg) {
          pendingScroll = { left: viewport.scrollLeft, top: viewport.scrollTop };
          const parsed = new DOMParser().parseFromString(event.data.svg, 'image/svg+xml');
          const svgEl = parsed.documentElement;
          if (svgEl && svgEl.tagName.toLowerCase() === 'svg') {
            cancelActiveDrag();
            instantHost.replaceChildren(document.importNode(svgEl, true));
            hasInstantSvg = true;
            const ms = typeof event.data.elapsedMs === 'number' ? event.data.elapsedMs.toFixed(1) : '0';
            lastInstantMeta = { ms, theme: event.data.theme };
            showInstantView();
          }
        } else {
          cancelActiveDrag();
          hasInstantSvg = false;
          lastInstantMeta = null;
          instantHost.style.display = 'none';
          isShowingExact = false;
          modeBadge.textContent = image.naturalWidth ? i18n.previousCompiledPreview : i18n.waitingForCompilation;
          updateModeBadgeHint();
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
