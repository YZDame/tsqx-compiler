// Everything geometric goes through the public tsqx-core SDK.
import { analyzeTsqx, createEditPatch, createFreePointDragSession, encodeLabelDirection } from 'tsqx-core';

export function preview(source, theme) {
	try {
		const result = analyzeTsqx(source, { theme });
		const error = result.diagnostics.find(d => d.severity === 'error' || d.fallbackRequired);
		if (result.supported && !error && result.svg && result.constraintReport.status !== 'degenerate') {
			return { svg: result.svg, result };
		}
		const reason = error?.message || result.fallbackReason
			|| (result.constraintReport.status === 'degenerate' ? '构造退化，请检查重合点或交点。' : '快速预览不支持这个写法。');
		return { error: reason, line: error?.line, result };
	} catch (error) {
		return { error: String(error?.message ?? error) };
	}
}

const READONLY = {
	'template-generated': '由模板生成的点，不能拖动',
	constructed: '构造点，跟随它依赖的点移动',
};

/** Drag handles and locked points described by the data-tsqx-* attributes in the SDK's SVG. */
export function readHandles(svg) {
	const root = new DOMParser().parseFromString(svg, 'image/svg+xml').documentElement;
	const [, , width, height] = root.getAttribute('viewBox').split(' ').map(Number);
	const handles = [];
	const locked = [];
	for (const node of root.querySelectorAll('[data-tsqx-kind="dot"], [data-tsqx-kind="label"]')) {
		const d = node.dataset;
		const isLabel = d.tsqxKind === 'label';
		const circle = node.querySelector('circle');
		const x = isLabel ? +d.tsqxLabelX : Number(circle?.getAttribute('cx'));
		const y = isLabel ? +d.tsqxLabelY : Number(circle?.getAttribute('cy'));
		if (!Number.isFinite(x + y)) continue;
		const draggable = d.tsqxEditable === 'true' && d.tsqxTargetId
			&& (isLabel || ['coords', 'dir'].includes(d.tsqxFreeKind));
		if (!draggable) {
			const reason = !isLabel && READONLY[d.tsqxReadonlyReason];
			if (reason) locked.push({ key: d.tsqxId, x, y, reason: `${d.tsqxPointName}：${reason}` });
			continue;
		}
		handles.push({
			x, y, isLabel, key: d.tsqxId, id: d.tsqxTargetId, name: d.tsqxPointName, offset: +d.tsqxOffsetPt,
			originX: isLabel ? x - d.tsqxAnchorX : +d.tsqxWorldX,
			originY: isLabel ? d.tsqxAnchorY - y : +d.tsqxWorldY,
			scale: isLabel ? 1 : +root.dataset.tsqxScale,
		});
	}
	// Labels first, so that a point stays on top where the two hit areas overlap.
	handles.sort((a, b) => b.isLabel - a.isLabel);
	return { width, height, handles, locked };
}

export function beginDrag(source, handle, theme) {
	if (handle.isLabel) return { source };
	const created = createFreePointDragSession(source, handle.id, { theme });
	return created.ok ? { source, session: created.session } : { message: created.reason };
}

/** Turn a pointer offset in SVG units into patched source plus the frame to show while dragging. */
export function dragTo(drag, handle, dx, dy, theme) {
	const x = handle.originX + dx / handle.scale;
	const y = handle.originY - dy / handle.scale;
	if (handle.isLabel) {
		const direction = encodeLabelDirection(x, y, { offsetPt: handle.offset }).token;
		const result = createEditPatch(drag.source, { kind: 'setLabelDirection', targetIdOrSymbol: handle.id, direction }, { theme });
		return result.ok
			? { source: result.source, svg: preview(result.source, theme).svg }
			: { message: result.diagnostic?.message };
	}
	const result = drag.session.buildCommitIntent(x, y);
	if (!result.ok) return { message: result.message ?? result.reason };
	// The drag session keeps the viewport fixed, so the figure does not jump under the pointer.
	return { source: result.patchResult.source, svg: drag.session.previewAt(x, y).svg };
}
