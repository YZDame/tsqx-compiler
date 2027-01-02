// Browser half of the TSQX canvas: a right-sidebar tab with live preview, source view, dragging and export.
import { ADDRESS, fileFromAddress } from './api';
import { TsqxCanvas } from './canvas';
import css from './styles.css';

const ID = 'dsh-tsqx-compiler';

export const inject = ['slots', 'sidebarRight', 'sidebarRightTabs'];

export function apply(ctx) {
	ctx.effect(() => {
		const style = Object.assign(document.createElement('style'), { textContent: css });
		document.head.append(style);
		return () => style.remove();
	}, 'dsh-tsqx-compiler.style');

	// Reference the file in the session's draft, the same way the file menu's "add to chat" does.
	const addToChat = (sessionId, path, request) => {
		if (/[\u0000-\u001f"]/.test(path)) return false;
		const binding = ctx.get('sessions')?.binding(sessionId);
		const input = binding && ctx.get('conversation')?.input.for(binding.ctx);
		const ref = /\s/.test(path) ? `@"${path}"` : `@${path}`;
		if (!input?.canInsertReferences() || !input.addReferences([{
			source: 'reference', ref, label: path.split('/').pop(), appearance: 'file', clipboardText: ref,
		}])) return false;
		if (request) input.insertQuote?.(request);
		input.focus();
		return true;
	};
	const Body = props => <TsqxCanvas {...props} addToChat={addToChat} />;

	ctx.effect(() => ctx.sidebarRightTabs.register({
		id: ID,
		kind: 'tsqx-canvas',
		multiple: true,
		keepMounted: true,
		priority: 'extension',
		patterns: ['*.tsqx'],
		canOpen: address => address.startsWith(ADDRESS),
		title: address => fileFromAddress(address).split('/').pop() || 'TSQX 画布',
		guide: [{ id: 'canvas', order: 30, title: () => 'TSQX 画布', description: () => '画几何图：拖动调整、看代码、导出' }],
	}), 'dsh-tsqx-compiler.type');
	ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register(
		{ name: 'sidebar.right.pane.tab', key: ID }, Body,
	)), 'dsh-tsqx-compiler.body');
}
