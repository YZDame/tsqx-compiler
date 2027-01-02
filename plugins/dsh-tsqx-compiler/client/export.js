import { analyzeTsqx, inlineLdgeoContentIntoAsy } from 'tsqx-core';
import ldgeo from '../../../assets/ldgeo.asy';


export const svgUrl = svg => 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);

/** Standalone Asymptote with the theme library inlined, as in the extension's export. */
export function asySource(source, theme) {
	const result = analyzeTsqx(source, { theme, renderSvg: false });
	const asy = result.transpiled?.asy;
	if (!asy) throw new Error('这份源码无法转成 Asymptote，请先修正错误。');
	return inlineLdgeoContentIntoAsy(asy, ldgeo, result.theme);
}

/** Remove editing metadata and hit areas from the preview SVG. */
function cleanSvg(svg, transparent) {
	const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
	for (const rect of doc.querySelectorAll('rect[pointer-events="all"]')) rect.remove();
	if (transparent) doc.querySelector('rect[width="100%"]')?.remove();
	for (const node of [doc.documentElement, ...doc.querySelectorAll('*')]) {
		for (const name of node.getAttributeNames()) {
			if (name.startsWith('data-')) node.removeAttribute(name);
		}
	}
	return new XMLSerializer().serializeToString(doc);
}

async function rasterize(svg, dpi) {
	const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
	const root = doc.documentElement;
	const [, , w, h] = root.getAttribute('viewBox').split(' ').map(Number);
	const scale = dpi / 72;
	if (!(scale > 0) || Math.max(w, h) * scale > 8000 || w * h * scale ** 2 > 32_000_000) {
		throw new Error('图片太大，请调低 PNG 分辨率。');
	}
	root.setAttribute('width', String(Math.round(w * scale)));
	root.setAttribute('height', String(Math.round(h * scale)));
	const image = new Image();
	image.src = svgUrl(new XMLSerializer().serializeToString(doc));
	await image.decode();
	const canvas = document.createElement('canvas');
	canvas.width = Math.round(w * scale);
	canvas.height = Math.round(h * scale);
	canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
	const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
	if (!blob) throw new Error('图片太大，请调低 PNG 分辨率。');
	return density(blob, scale * 72);
}

// Browsers normally encode 96 DPI even for a high resolution canvas.
// Replace or insert PNG pHYs before IDAT with the actual pixel density.
async function density(blob, dpi) {
	const bytes = new Uint8Array(await blob.arrayBuffer());
	const data = new DataView(bytes.buffer);
	const chunk = new Uint8Array(21);
	const view = new DataView(chunk.buffer);
	view.setUint32(0, 9);
	view.setUint32(4, 0x70485973);
	view.setUint32(8, Math.round(dpi / 0.0254));
	view.setUint32(12, view.getUint32(8));
	chunk[16] = 1;
	let crc = -1;
	for (const byte of chunk.subarray(4, 17)) {
		crc ^= byte;
		for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
	}
	view.setUint32(17, ~crc);
	for (let offset = 8; offset + 12 <= bytes.length; offset += data.getUint32(offset) + 12) {
		const type = data.getUint32(offset + 4);
		if (type === 0x70485973 || type === 0x49444154) {
			const end = type === 0x70485973 ? offset + 12 + data.getUint32(offset) : offset;
			return new Blob([bytes.subarray(0, offset), chunk, bytes.subarray(end)], { type: 'image/png' });
		}
	}
	throw new Error('PNG 编码失败');
}

export async function figureBlob(format, { source, theme, dpi, transparent, previewSvg }) {
	if (format === 'tsqx') return new Blob([source], { type: 'text/plain' });
	if (format === 'asy') return new Blob([asySource(source, theme)], { type: 'text/plain' });
	if (!['svg', 'png'].includes(format)) throw new Error('请在会话终端精排。');
	if (!previewSvg) throw new Error('快速预览画不出这张图，请用 Asymptote 导出。');
	const svg = cleanSvg(previewSvg, transparent);
	return format === 'svg' ? new Blob([svg], { type: 'image/svg+xml' }) : rasterize(svg, dpi);
}

export function download(blob, name) {
	const url = URL.createObjectURL(blob);
	const link = Object.assign(document.createElement('a'), { href: url, download: name });
	document.body.append(link);
	link.click();
	link.remove();
	setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
