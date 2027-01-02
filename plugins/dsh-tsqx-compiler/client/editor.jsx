import { useRef } from 'react';
import { findBuiltin } from 'tsqx-core';

const TOKEN = /(#.*$|^\s*!.*$)|(~[A-Za-z]\w*)|(-?(?:\d+\.?\d*|\.\d+))|([A-Za-z_]\w*'*)|(--|\.\.|\^\^|=|\/)/g;

function highlight(line) {
	const parts = [];
	let last = 0;
	for (const match of line.matchAll(TOKEN)) {
		const [text, comment, macro, number, word, operator] = match;
		const kind = comment ? 'comment' : macro ? 'macro' : number ? 'number' : operator ? 'op'
			: word === 'cycle' ? 'macro' : findBuiltin(word) ? 'fn' : '';
		if (!kind) continue;
		parts.push(line.slice(last, match.index), <span key={match.index} className={`tsq-${kind}`}>{text}</span>);
		last = match.index + text.length;
	}
	parts.push(line.slice(last));
	return parts;
}

/** Plain textarea over a highlighted mirror, with line numbers and the failing line marked. */
export function Editor({ value, errorLine, onChange, onSave }) {
	const mirror = useRef(null);
	const gutter = useRef(null);
	const lines = value.split('\n');
	return (
		<div className="tsq-editor">
			<div ref={gutter} className="tsq-gutter" aria-hidden="true">
				{lines.map((_, i) => <div key={i} className={i + 1 === errorLine ? 'is-error' : undefined}>{i + 1}</div>)}
			</div>
			<div className="tsq-code">
				<pre ref={mirror} aria-hidden="true">
					{lines.map((line, i) => <div key={i} className={i + 1 === errorLine ? 'is-error' : undefined}>{highlight(line)}{'\n'}</div>)}
				</pre>
				<textarea
					aria-label="TSQX 源码" spellCheck={false} wrap="off" value={value}
					onChange={event => onChange(event.target.value)}
					onScroll={event => {
						mirror.current.scrollTop = gutter.current.scrollTop = event.target.scrollTop;
						mirror.current.scrollLeft = event.target.scrollLeft;
					}}
					onKeyDown={event => {
						if ((event.ctrlKey || event.metaKey) && event.key === 's') { event.preventDefault(); onSave(); }
					}}
				/>
			</div>
		</div>
	);
}
