import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
	Button, IconChevronDownOutlineRegular, IconDownloadOutlineRegular, IconEllipsisOutlineRegular,
	IconSparkleRegular, Menu, SegmentedControl, Toast, Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives/client';
import { TSQX_THEME_PRESETS } from 'tsqx-core';
import { api, fileFromAddress } from './api';
import { preview } from './core';
import { Editor } from './editor';
import { asySource, download, figureBlob } from './export';
import { Figure } from './figure';

const THEME_NAMES = {
	none: '无', latte: 'Catppuccin Latte', 'tol-muted': 'Paul Tol Muted', 'okabe-ito': 'Okabe–Ito',
	'okabe-ito-v1': 'Okabe–Ito 初版', matlab: 'MATLAB', colormath: 'Colormath', classic: 'Classic',
	print: '黑白打印', flexoki: 'Flexoki', slides: 'Slides', evan: 'Evan',
};
const DPI = [300, 600, 900, 1200];
const SAMPLE = `# 拖动蓝圈里的点和标签试试
A = dir 110
B = dir 210
C = dir 330
D = foot A B C
A--B--C--cycle / 0.1 lightblue / blue
A--D / dashed gray
`;

/** A per-viewer preference kept in this browser. */
function usePreference(key, initial) {
	const [value, setValue] = useState(() => {
		try { return JSON.parse(localStorage.getItem('tsqx.' + key)) ?? initial; } catch { return initial; }
	});
	const save = next => {
		setValue(next);
		try { localStorage.setItem('tsqx.' + key, JSON.stringify(next)); } catch { /* private mode */ }
	};
	return [value, save];
}

export function TsqxCanvas({ sessionId, useTabInfo, addToChat }) {
	const { tab } = useTabInfo();
	const address = tab.navigation.address;
	const drafts = useRef(new Map());
	const initial = fileFromAddress(address, sessionId);
	if (!sessionId || (address?.startsWith('dsh-resource://file/') && !initial)) {
		return <div role="alert">请在文件所属的本地会话中打开。</div>;
	}
	return <Session key={JSON.stringify([sessionId, address])} {...{ sessionId, initial, tab, addToChat, drafts }} />;
}

function Session(props) {
	const [file, setFile] = useState(props.initial);
	const id = JSON.stringify([props.sessionId, file]);
	return <Document key={id} {...props} {...{ id, file, setFile }} />;
}

// Each mounted document owns its requests, history, handles and SVG cache.
// Only unsaved drafts survive navigation, scoped to this tab and document.
function Document({ id, file, setFile, sessionId, drafts, tab, addToChat }) {
	const [files, setFiles] = useState(null);
	const [doc, updateDoc] = useState(() => drafts.current.get(id) ?? null);
	const docRef = useRef(doc);
	const active = useRef(false);
	const generation = useRef(0);
	useLayoutEffect(() => {
		active.current = tab.visible;
		return () => { active.current = false; generation.current++; };
	}, [tab.visible]);
	const setDoc = useCallback(next => {
		docRef.current = next;
		generation.current++;
		if (next && next.content !== next.saved) drafts.current.set(id, next);
		else drafts.current.delete(id);
		updateDoc(next);
	}, [drafts, id]);
	const [view, setView] = useState('figure');
	const [conflict, setConflict] = useState(false);
	const [error, setError] = useState('');
	const [toast, setToast] = useState(null);
	const [menu, setMenu] = useState('');
	const [history, setHistory] = useState({ file: '', undo: [], redo: [] });
	const [theme, setTheme] = usePreference('theme', 'auto');
	const [dpi, setDpi] = usePreference('dpi', 900);
	const [transparent, setTransparent] = usePreference('transparent', false);
	const [dim, setDim] = usePreference('dim', false);
	const busy = useRef(false); // true while dragging or saving: polling must not overwrite
	const shown = doc && doc.file === file ? doc : null;
	const dirty = shown !== null && shown.content !== shown.saved;
	const current = useMemo(() => (shown ? preview(shown.content, theme) : null), [shown?.content, theme]);
	const lastSvg = useRef({ file: '', svg: '' });
	if (current?.svg) lastSvg.current = { file, svg: current.svg };
	const notify = (text, tone) => setToast({ text, tone, id: Date.now() });


	const refresh = useCallback(async () => {
		const ticket = generation.current;
		const list = await api({ sessionId, action: 'list' });
		if (!active.current || ticket !== generation.current) return;
		if (!list.files) return setError(list.error);
		setFiles(list.files);
		setFile(value => value || list.files[0] || '');
		if (!file || busy.current) return;
		const before = docRef.current?.base;
		const read = await api({ sessionId, action: 'read', path: file });
		// A save finished while this read was in flight: the answer is stale.
		if (!active.current || ticket !== generation.current || busy.current || docRef.current?.base !== before) return;
		if (read.error) return setError(read.error);
		setError('');
		const held = docRef.current;
		if (held && held.file === file) {
			if (held.base === read.version) return setConflict(false);
			if (held.content === read.content) {
				setConflict(false);
				return setDoc({ ...held, saved: read.content, base: read.version });
			}
			// Unsaved edits stay on screen until the user picks a side.
			if (held.content !== held.saved) return setConflict(true);
		}
		setHistory({ file, undo: [], redo: [] });
		setConflict(false);
		setDoc({ file, content: read.content, saved: read.content, base: read.version });
	}, [sessionId, file, setDoc]);

	useEffect(() => {
		if (!tab.visible) return undefined;
		let stopped = false;
		let timer;
		const loop = async () => {
			await refresh().catch(cause => setError(String(cause.message ?? cause)));
			if (!stopped) timer = setTimeout(loop, 1200);
		};
		loop();
		return () => { stopped = true; clearTimeout(timer); };
	}, [refresh, tab.visible]);

	// Write `content` if the disk still has version `base`. Returns whether it was saved.
	const write = async (content, base) => {
		const held = docRef.current;
		if (!active.current || !held || busy.current || held.content !== shown?.content) return false;
		busy.current = true;
		setDoc({ ...held, content });
		try {
			const result = await api({ sessionId, action: 'write', path: held.file, content, base: base ?? held.base });
			if (!active.current) return false;
			if (result.status === 409) setConflict(true);
			else if (result.status !== 200) setError(result.error);
			else {
				setError('');
				setConflict(false);
				// Keep anything typed while the save was in flight.
				setDoc({ ...held, content: docRef.current.content, saved: content, base: result.version });
				return true;
			}
		} catch (cause) {
			setError(`保存失败：${cause.message ?? cause}`);
		} finally {
			busy.current = false;
		}
		return false;
	};
	const commit = async content => {
		const before = docRef.current?.saved;
		if (content === before || !await write(content)) return;
		setHistory(h => ({ file, undo: [...(h.file === file ? h.undo : []), { before, after: content }].slice(-100), redo: [] }));
	};
	const travel = async direction => {
		const other = direction === 'undo' ? 'redo' : 'undo';
		const entry = history.file === file ? history[direction].at(-1) : undefined;
		if (!entry || dirty || busy.current) return;
		const [from, to] = direction === 'undo' ? [entry.after, entry.before] : [entry.before, entry.after];
		// Someone else changed the file since: the history no longer applies.
		if (docRef.current.saved !== from) return setHistory({ file, undo: [], redo: [] });
		if (await write(to)) {
			setHistory(h => ({ ...h, [direction]: h[direction].slice(0, -1), [other]: [...h[other], entry] }));
		}
	};
	const reload = () => { if (busy.current) return; setDoc(null); setConflict(false); refresh().catch(cause => setError(cause.message)); };
	const overwrite = async () => {
		const snapshot = docRef.current;
		try {
			const read = await api({ sessionId, action: 'read', path: file });
			if (!active.current || snapshot !== docRef.current) return;
			if (!read.version) return setError(read.error);
			if (window.confirm('覆盖当前磁盘版本？\n' + read.content.slice(0, 400))) await write(snapshot.content, read.version);
		} catch (cause) { setError(cause.message); }
	};
	const create = async () => {
		const taken = new Set(files);
		let name = 'figure.tsqx';
		for (let i = 2; taken.has(name); i += 1) name = `figure-${i}.tsqx`;
		const result = await api({ sessionId, action: 'create', path: name, content: SAMPLE })
			.catch(cause => ({ error: cause.message }));
		if (!active.current || docRef.current?.content !== docRef.current?.saved) return;
		if (result.status !== 200) return setError(result.error);
		setFiles([...files, name]);
		setFile(name);
	};

	const exportOptions = () => ({
		source: shown.content, theme, dpi, transparent, previewSvg: current?.svg,
	});
	const basename = file.split('/').pop().replace(/\.tsqx$/i, '');
	const build = async format => {
		const ticket = ++generation.current;
		const blob = await figureBlob(format, exportOptions());
		if (!active.current || generation.current !== ticket) throw new Error('文件或设置已更改，请重新导出。');
		return blob;
	};
	const exportAs = async format => {
		try {
			const blob = await build(format);
			if (active.current) download(blob, `${basename}.${format}`);
			notify(`已导出 ${basename}.${format}`, 'success');
		} catch (cause) {
			setError(`导出失败：${cause.message ?? cause}`);
		}
	};
	const copy = async kind => {
		try {
			if (kind === 'image') {
				// The promise form keeps the click gesture alive while the image is built.
				await navigator.clipboard.write([new ClipboardItem({ 'image/png': build('png') })]);
			} else {
				await navigator.clipboard.writeText(kind === 'asy' ? asySource(shown.content, theme) : shown.content);
			}
			notify({ image: '已复制图片', tsqx: '已复制 TSQX 源码', asy: '已复制 Asymptote 源码' }[kind], 'success');
		} catch (cause) {
			setError(`复制失败：${cause.message ?? cause}`);
		}
	};
	const fileItems = [
		...[...new Set([file, ...(files ?? [])])].filter(Boolean).map(name => ({ id: 'file:' + name, label: name, disabled: dirty && name !== file })),
		{ type: 'separator', id: 'sep' },
		{ id: 'new', label: '新建图形', disabled: dirty },
	];
	const exportItems = [
		{ id: 'svg', label: 'SVG 矢量图（预览）' },
		{ id: 'png', label: `PNG 预览 · ${dpi} DPI` },
		{ id: 'typeset', label: 'TeX 精排（添加到对话）', disabled: dirty, submenu: ['pdf', 'svg', 'png'].map(value => ({ id: 'typeset:' + value, label: value.toUpperCase() })) },
		{ id: 'asy', label: 'Asymptote 源码' },
		{ id: 'tsqx', label: 'TSQX 源码' },
		{ type: 'separator', id: 's1' },
		{ id: 'copy:image', label: '复制图片' },
		{ id: 'copy:tsqx', label: '复制 TSQX' },
		{ id: 'copy:asy', label: '复制 Asymptote' },
		{ type: 'separator', id: 's2' },
		{ id: 'dpi', label: 'PNG 分辨率', submenu: DPI.map(value => ({ id: 'dpi:' + value, label: `${value} DPI` })) },
		{ id: 'transparent', label: '透明背景' },
	];
	const moreItems = [
		{ id: 'theme', label: '语义配色', submenu: ['auto', ...TSQX_THEME_PRESETS].map(id => ({ id: 'theme:' + id, label: id === 'auto' ? '自动' : THEME_NAMES[id] ?? id })) },
		{ id: 'dim', label: '画布反色（深色界面）' },
		{ id: 'reload', label: '重新读取文件', disabled: dirty },
	];
	const select = id => {
		if (!active.current || (dirty && (id === 'reload' || id.startsWith('file:') || id === 'new'))) return;
		generation.current++;
		const [kind, value] = [id.slice(0, id.indexOf(':')), id.slice(id.indexOf(':') + 1)];
		if (id === 'transparent') return setTransparent(!transparent);
		if (kind === 'typeset') {
			setMenu('');
			const request = `请检查此文件，在会话终端按权限要求用 Asymptote 和 TeX 导出 ${value.toUpperCase()}（配色 ${theme}，PNG ${dpi} DPI，${transparent ? '透明' : '白色'}背景）。`;
			if (dirty || !addToChat(sessionId, file, request)) return setError('请先保存文件并打开对话。');
			return notify('已加入对话草稿。确认导出要求后请发送。');
		}
		if (kind === 'dpi') return setDpi(Number(value));
		setMenu('');
		if (kind === 'file') setFile(value);
		else if (kind === 'theme') setTheme(value);
		else if (kind === 'copy') copy(value);
		else if (id === 'new') create();
		else if (id === 'dim') setDim(!dim);
		else if (id === 'reload') reload();
		else exportAs(id);
	};
	const toggle = name => setMenu(menu === name ? '' : name);

	const report = current?.result?.constraintReport;
	const checks = report?.checks ?? [];
	const failed = checks.filter(check => !check.passed);
	const svg = (lastSvg.current.file === file ? lastSvg.current.svg : '');
	const unsupported = Boolean(current?.error);

	return (
		<div data-tsqx-canvas="" className={`tsq${view === 'code' ? ' is-code' : ''}${dim ? ' is-dimmed' : ''}`}>
			<div className="tsq-head">
				<span className="tsq-file">
					<Menu
						open={menu === 'file'} onClose={() => setMenu('')} onSelect={select} items={fileItems} selectedId={'file:' + file} portal
						anchor={(
							<Button size="sm" variant="ghost" aria-label="TSQX 文件" aria-haspopup="menu" aria-expanded={menu === 'file'} onClick={() => toggle('file')}>
								<span className="tsq-name">{file || '选择文件'}</span> <IconChevronDownOutlineRegular />
							</Button>
						)}
					/>
				</span>
				<span className="tsq-space" />
				<SegmentedControl id="tsq-view" label="视图" value={view} onChange={setView} options={[{ value: 'figure', label: '图形' }, { value: 'code', label: '代码' }]} />
				<Tooltip label="让 AI 修改：把这个文件放进对话框" side="bottom" portal>
					<Button size="sm" variant="ghost" className="tsq-icon" aria-label="让 AI 修改" disabled={!shown} onClick={() => { if (!addToChat(sessionId, file)) setError('现在无法往对话框里添加文件。'); }}>
						<IconSparkleRegular />
					</Button>
				</Tooltip>
				<Menu
					open={menu === 'more'} onClose={() => setMenu('')} onSelect={select} items={moreItems} align="end" portal
					selectedIds={['theme:' + theme, ...(dim ? ['dim'] : [])]}
					anchor={(
						<Button size="sm" variant="ghost" className="tsq-icon" aria-label="更多" aria-haspopup="menu" aria-expanded={menu === 'more'} onClick={() => toggle('more')}>
							<IconEllipsisOutlineRegular />
						</Button>
					)}
				/>
				<Menu
					open={menu === 'export'} onClose={() => setMenu('')} onSelect={select} items={exportItems} align="end" portal
					selectedIds={['dpi:' + dpi, ...(transparent ? ['transparent'] : [])]}
					anchor={(
						<Button size="sm" variant="primary" className="tsq-export" aria-label="导出" aria-haspopup="menu" aria-expanded={menu === 'export'} disabled={!shown} icon={<IconDownloadOutlineRegular />} onClick={() => toggle('export')}>
							<span className="tsq-wide">导出</span>
						</Button>
					)}
				/>
			</div>
			{conflict && (
				<div className="tsq-note" role="alert">
					<span>磁盘上的文件已被别处修改。</span>
					<Button size="sm" variant="outline" onClick={reload}>用磁盘版本</Button>
					<Button size="sm" variant="ghost" onClick={overwrite}>保留我的</Button>
				</div>
			)}
			{dirty && !conflict && (
				<div className="tsq-note" role="status">
					<span>有未保存的修改</span>
					<Button size="sm" variant="ghost" onClick={reload}>撤回</Button>
					<Button size="sm" variant="primary" onClick={() => commit(shown.content)}>保存</Button>
				</div>
			)}
			{current?.error && (
				<div className="tsq-note is-error" role="alert">
					<span>{current.line ? `第 ${current.line} 行：` : ''}{current.error}</span>
				</div>
			)}
			{error && (
				<div className="tsq-note is-error" role="alert">
					<span>{error}</span>
					<Button size="sm" variant="ghost" onClick={() => setError('')}>关闭</Button>
				</div>
			)}
			<div className="tsq-body">
				{files && !file && !shown ? (
					<div className="tsq-empty">
						<svg viewBox="0 0 48 48"><circle cx="24" cy="26" r="17" /><path d="M24 9 9.5 34.5h29z" /></svg>
						<div>工作区里还没有 .tsqx 图形</div>
						<Button size="sm" variant="primary" onClick={create}>新建示例图形</Button>
						<div>也可以直接在对话里让 AI 画一个</div>
					</div>
				) : (
					<>
						<div className="tsq-status">
							{checks.length > 0 && (
								<span
									className={`tsq-chip ${failed.length ? 'is-bad' : 'is-ok'}`}
									title={checks.map(check => `${check.passed ? '✓' : '✗'} ${check.label}`).join('\n') + '\n数值校验，不等于证明'}
								>
									{failed.length ? `✗ ${failed.length} 项校验未通过` : `✓ ${checks.length} 项校验通过`}
								</span>
							)}
						</div>
						{shown && view === 'code' && (
							<Editor
								value={shown.content} errorLine={current?.line}
								onChange={content => setDoc({ ...shown, content })} onSave={() => commit(shown.content)}
							/>
						)}
						<Figure
							key={file} svg={svg} source={shown?.content ?? ''} theme={theme} stale={unsupported || !tab.visible}
							overlay={!svg && unsupported ? <div>这张图需要 Asymptote 才能显示</div> : null}
							onBusy={value => {
								if (value && (busy.current || dirty || !active.current)) return false;
								busy.current = value;
								return true;
							}} onCommit={commit} onMessage={setError}
							onUndo={() => travel('undo')} onRedo={() => travel('redo')}
							canUndo={!dirty && history.file === file && history.undo.length > 0}
							canRedo={!dirty && history.file === file && history.redo.length > 0}
						/>
					</>
				)}
			</div>
			{toast && <Toast key={toast.id} text={toast.text} tone={toast.tone} holdMs={1800} onDone={() => setToast(null)} />}
		</div>
	);
}
