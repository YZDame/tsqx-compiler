// The web route handles documents only. Compilation belongs to the session shell.
import { createHash, randomUUID } from 'node:crypto';
import { readdir, realpath, stat, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { realpathSync, openSync, closeSync, constants, fstatSync, readSync, renameSync } from 'node:fs';

export const ROUTE = '/tsqx/api';
const MAX_BYTES = 200_000;
const SKIP = new Set(['node_modules', 'dist', 'out', 'target']);

const version = text => createHash('sha256').update(text).digest('hex').slice(0, 16);
const fail = (status, message, extra) => Object.assign(new Error(message), { status, extra });
const isTsqx = name => typeof name === 'string' && name.toLowerCase().endsWith('.tsqx');
const inside = (root, file) => {
	const relative = path.relative(root, file);
	return relative !== '' && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
};

/** Resolve an existing .tsqx file; symlinks that leave the workspace are refused. */
export async function resolveFile(root, name) {
	if (!isTsqx(name) || name.length > 4096 || /[\x00-\x1f]/.test(name)) throw fail(400, 'Only .tsqx files can be opened.');
	const file = await realpath(path.resolve(root, name)).catch(() => { throw fail(404, 'File not found.'); });
	if (path.resolve(root, name) !== file || !inside(root, file) || !isTsqx(file)) throw fail(403, 'File is outside the workspace.');
	const info = await stat(file);
	if (!info.isFile() || info.size > MAX_BYTES) throw fail(413, 'Not a regular file under 200 KB.');
	return { file, mode: info.mode };
}

export async function listFiles(root) {
	const found = [];
	let visited = 0;
	async function walk(dir, depth) {
		const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
		for (const entry of entries) {
			if (found.length >= 200 || ++visited > 5000) return;
			if (entry.name.startsWith('.') || SKIP.has(entry.name)) continue;
			const full = path.join(dir, entry.name);
			if (entry.isDirectory() && depth < 4) await walk(full, depth + 1);
			else if (entry.isFile() && isTsqx(entry.name)) found.push(path.relative(root, full).split(path.sep).join('/'));
		}
	}
	await walk(root, 0);
	return found.sort();
}

async function readBody(request) {
	const chunks = [];
	let size = 0;
	for await (const chunk of request) {
		size += chunk.length;
		if (size > MAX_BYTES * 2) throw fail(413, 'Request is too large.');
		chunks.push(chunk);
	}
	try {
		return JSON.parse(Buffer.concat(chunks).toString('utf8'));
	} catch {
		throw fail(400, 'Invalid JSON.');
	}
}

// Harness 0.4.0-rc.2 has scopeOf/readBytes but no writeBytes. Refuse
// concurrent saves, stage in the same directory and recheck the actual
// bytes immediately before rename. External tools do not share this lock.
const writing = new Set();
function diskVersion(file) {
	const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
	try {
		const info = fstatSync(fd);
		if (!info.isFile() || info.size > MAX_BYTES) throw fail(413, 'Invalid file.');
		const buffer = Buffer.alloc(info.size + 1);
		if (readSync(fd, buffer) !== info.size) throw fail(409, 'File changed on disk.');
		return version(buffer.subarray(0, info.size));
	} finally {
		closeSync(fd);
	}
}
async function saveLocal(file, content, base, token, create, signal) {
	if (writing.has(file)) throw fail(409, 'Another save is in progress.');
	writing.add(file);
	const temp = path.join(path.dirname(file), '.' + randomUUID() + '.tmp');
	try {
		signal.throwIfAborted();
		if (create) {
			await writeFile(file, content, { flag: 'wx', mode: 0o600 });
		} else {
			const info = await stat(file);
			await writeFile(temp, content, { mode: info.mode & 0o777, flag: 'wx' });
			signal.throwIfAborted();
			if (realpathSync(file) !== file || realpathSync(temp) !== temp || token(diskVersion(file)) !== base) {
				throw fail(409, 'File changed on disk.');
			}
			renameSync(temp, file);
		}
		return { version: token(version(content)) };
	} catch (error) {
		if (error.code === 'EEXIST') throw fail(409, 'File already exists.');
		throw error;
	} finally {
		writing.delete(file);
		if (!create) await rm(temp, { force: true });
	}
}

// scopeOf resolves the authorized roots. The DSH file service accepts absolute
// paths outside those roots too, so impose our narrower canvas policy first.
export async function dispatch(files, body, signal) {
	const { sessionId, action, path: name, content, base } = body;
	if (!sessionId || typeof sessionId !== 'string') throw fail(400, 'Missing session.');
	const scope = await files.scopeOf(sessionId, signal);
	const primary = scope?.roots?.[0];
	if (!primary) throw fail(404, 'Unknown session.');
	if (primary.host.kind !== 'local') throw fail(501, 'Only local workspaces are supported.');
	const root = await realpath(primary.rootDir);
	if (action === 'list') return { files: await listFiles(root) };
	if (!['read', 'create', 'write'].includes(action)) throw fail(400, 'Unknown action.');
	const create = action === 'create';
	if (create && (!isTsqx(name) || name.length > 255 || /[\\/:\x00-\x1f]/.test(name) || name.startsWith('.'))) {
		throw fail(400, 'Invalid file name.');
	}
	const file = create ? path.join(root, name) : (await resolveFile(root, name)).file;
	const location = { path: file };
	const token = id => version(JSON.stringify([sessionId, file, id]));
	if (action === 'read') {
		const read = await files.readBytes(scope, location, {}, signal);
		if (read.data.byteLength > MAX_BYTES || !read.eof) throw fail(413, 'File too large.');
		return { content: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(read.data), version: token(files.writeBytes ? read.version : version(read.data)) };
	}
	if (typeof content !== 'string' || Buffer.byteLength(content) > MAX_BYTES) throw fail(413, 'Content is too large.');
	if (!files.writeBytes) return saveLocal(file, content, base, token, create, signal);
	let intent = { kind: 'create' };
	if (!create) {
		const current = await files.stat(scope, location, signal);
		if (token(current.version) !== base) throw fail(409, 'File changed on disk.');
		intent = { kind: 'replace', baseVersion: current.version };
	}
	try {
		const result = await files.writeBytes(scope, location, Buffer.from(content).toString('base64'), intent, signal);
		return { version: token(result.version) };
	} catch (error) {
		if (error.code === 'workspace-file/conflict') throw fail(409, 'File changed on disk.');
		throw error;
	}
}

export function registerCanvasHost(ctx) {
	ctx.inject(['webServer', 'workspaceFiles'], child => {
		let active = 0;
		child.effect(() => child.webServer.register({
			kind: 'exact', path: ROUTE, auth: 'required',
			async handler(request, response, peer) {
				const send = (status, body) => {
					response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
					response.end(JSON.stringify(body));
				};
				if (peer?.principal?.kind !== 'owner') return send(403, { error: 'Owner required.' });
				if (request.method !== 'POST' || request.headers['x-dsh-tsqx'] !== '1') return send(405, {});
				if (active >= 16) return send(429, { error: 'Canvas busy.' });
				active++;
				const signal = AbortSignal.any([peer.signal, AbortSignal.timeout(15_000)]);
				const abort = () => request.destroy();
				signal.addEventListener('abort', abort);
				try {
					send(200, await dispatch(child.workspaceFiles, await readBody(request), signal));
				} catch (error) {
					send(error.status ?? 500, { error: error.status ? error.message : 'Workspace request failed.' });
				} finally {
					signal.removeEventListener('abort', abort);
					active--;
				}
			},
		}));
	});
}
