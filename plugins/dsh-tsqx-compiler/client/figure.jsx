import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { beginDrag, dragTo, preview, readHandles } from './core';
import { svgUrl } from './export';

const clamp = (value, low, high) => Math.max(low, Math.min(high, value));

export function Figure({ svg, source, theme, stale, overlay, onBusy, onCommit, onMessage, onUndo, onRedo, canUndo, canRedo }) {
	const [dragged, setDragged] = useState(null); // { svg, scale }
	const [size, setSize] = useState({ width: 0, height: 0 });
	const [zoom, setZoom] = useState(1);
	const drag = useRef(null);
	const stage = useRef(null);
	const shown = dragged?.svg ?? svg;
	const graph = useMemo(() => (shown ? readHandles(shown) : null), [shown]);

	useLayoutEffect(() => {
		const node = stage.current;
		const observer = new ResizeObserver(() => setSize({ width: node.clientWidth, height: node.clientHeight }));
		observer.observe(node);
		return () => observer.disconnect();
	}, []);
	// Pinch and Ctrl/Cmd + wheel zoom; must be non-passive to stop the page from zooming.
	useEffect(() => {
		const node = stage.current;
		const wheel = event => {
			if (!event.ctrlKey && !event.metaKey) return;
			event.preventDefault();
			setZoom(value => clamp(value * Math.exp(-event.deltaY * 0.01), 0.25, 6));
		};
		node.addEventListener('wheel', wheel, { passive: false });
		return () => node.removeEventListener('wheel', wheel);
	}, []);

	const fit = graph && size.width
		? clamp(Math.min((size.width - 56) / graph.width, (size.height - 104) / graph.height), 0.4, 3.5)
		: 1;
	// The scale stays fixed during a drag even when the figure's bounds change.
	const scale = dragged?.scale ?? fit * zoom;

	const start = (event, handle) => {
		if (drag.current || !event.isPrimary || event.button !== 0) return;
		const begun = beginDrag(source, handle, theme);
		if (begun.message) return onMessage(begun.message);
		event.currentTarget.setPointerCapture(event.pointerId);
		if (!onBusy(true)) return;
		drag.current = { ...begun, pointer: event.pointerId, handle, x: event.clientX, y: event.clientY, scale, next: null };
	};
	const move = event => {
		const d = drag.current;
		if (!d || event.pointerId !== d.pointer) return;
		const dx = (event.clientX - d.x) / d.scale;
		const dy = (event.clientY - d.y) / d.scale;
		d.next = null;
		setDragged(null);
		if (!Number.isFinite(Math.hypot(dx, dy)) || Math.hypot(dx, dy) < 0.5) return;
		try {
			const result = dragTo(d, d.handle, dx, dy, theme);
			if (!result.source || !result.svg) return onMessage(result.message || '这个位置无法应用');
			d.next = result.source;
			setDragged({ svg: result.svg, scale: d.scale });
		} catch {
			onMessage('这个位置无法应用');
		}
	};
	const end = event => {
		const d = drag.current;
		if (!d || event.pointerId !== d.pointer) return;
		const save = event.type === 'pointerup';
		if (save) move(event);
		drag.current = null;
		setDragged(null);
		onBusy(false);
		if (save && d.next && d.next !== d.source) {
			const final = preview(d.next, theme);
			if (final.svg) onCommit(d.next);
			else onMessage(final.error);
		}
	};
	useLayoutEffect(() => () => {
		if (drag.current) {
			drag.current = null;
			onBusy(false);
			setDragged(null);
		}
	}, [source, theme, stale]);
	const keys = event => {
		const key = event.key.toLowerCase();
		if ((event.metaKey || event.ctrlKey) && (key === 'z' || key === 'y')) {
			event.preventDefault();
			if (key === 'y' || event.shiftKey) onRedo(); else onUndo();
		} else if (key === '0') setZoom(1);
		else if (key === '=' || key === '+') setZoom(value => clamp(value * 1.2, 0.25, 6));
		else if (key === '-') setZoom(value => clamp(value / 1.2, 0.25, 6));
	};
	const at = item => ({ left: `${(item.x / graph.width) * 100}%`, top: `${(item.y / graph.height) * 100}%` });

	return (
		<div className="tsq-figure">
			<div ref={stage} className="tsq-stage" tabIndex={0} onKeyDown={keys} aria-label="画布">
				<div className="tsq-center">
					{graph && (
						<div className={`tsq-paper${stale ? ' is-stale' : ''}${dragged ? ' is-dragging' : ''}`} style={{ width: graph.width * scale, height: graph.height * scale }}>
							<img alt="TSQX 图形" draggable={false} src={svgUrl(shown)} />
							{!stale && graph.locked.map(item => <span key={item.key} className="tsq-locked" title={item.reason} style={at(item)} />)}
							{!stale && graph.handles.map(h => (
								<button
									key={h.key} type="button" className={`tsq-handle ${h.isLabel ? 'is-label' : 'is-point'}`}
									aria-label={(h.isLabel ? '标签 ' : '自由点 ') + h.name}
									title={h.isLabel ? `拖动调整 ${h.name} 的标签位置` : `拖动点 ${h.name}`}
									onPointerDown={event => start(event, h)} onPointerMove={move} onPointerUp={end} onPointerCancel={end} onLostPointerCapture={end}
									style={at(h)}
								/>
							))}
						</div>
					)}
					{overlay}
				</div>
			</div>
			<div className="tsq-bar">
				<button type="button" aria-label="撤销" title="撤销（⌘Z / Ctrl+Z）" disabled={!canUndo} onClick={onUndo}>
					<svg viewBox="0 0 16 16"><path d="M6 3 3 6l3 3M3 6h6.5a3.5 3.5 0 0 1 0 7H7" /></svg>
				</button>
				<button type="button" aria-label="重做" title="重做（⇧⌘Z / Ctrl+Y）" disabled={!canRedo} onClick={onRedo}>
					<svg viewBox="0 0 16 16"><path d="m10 3 3 3-3 3m3-3H6.5a3.5 3.5 0 0 0 0 7H9" /></svg>
				</button>
				<i />
				<button type="button" aria-label="缩小" title="缩小" onClick={() => setZoom(value => clamp(value / 1.2, 0.25, 6))}>
					<svg viewBox="0 0 16 16"><path d="M4 8h8" /></svg>
				</button>
				<button type="button" className="tsq-zoom" title="适应窗口" onClick={() => setZoom(1)}>{Math.round(zoom * 100)}%</button>
				<button type="button" aria-label="放大" title="放大" onClick={() => setZoom(value => clamp(value * 1.2, 0.25, 6))}>
					<svg viewBox="0 0 16 16"><path d="M4 8h8M8 4v8" /></svg>
				</button>
			</div>
		</div>
	);
}
