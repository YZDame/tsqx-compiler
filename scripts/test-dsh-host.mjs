import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { dispatch, registerCanvasHost } from '../plugins/dsh-tsqx-compiler/canvas-host.mjs';

const rootDir = await mkdtemp(path.join(tmpdir(), 'canvas-'));
const name = 'a.tsqx';
const file = path.join(rootDir, name);
const signal = new AbortController().signal;
const files = {
	scopeOf: async id => id === 'missing' ? undefined : { roots: [{ rootDir, host: {kind: id === 'remote' ? 'exec-host' : 'local'} }] },
	readBytes: async (_, loc) => ({ eof: true, data: await readFile(loc.path), version:'v1' }),
};
const send = (action, extra={}) => dispatch(files, {sessionId:'a', action, path:name, content:'old', ...extra}, signal);
try {
	let route;
	registerCanvasHost({inject:(_,f)=>f({effect:g=>g(), webServer:{register:r=>route=r}})});
	assert.equal(route.auth,'required');
	await route.handler({}, { writeHead: status=>assert.equal(status,403), end(){} });
	await assert.rejects(send('list',{sessionId:'missing'}),{status:404});
	await assert.rejects(send('list',{sessionId:'remote'}),{status:501});
	await assert.rejects(send('render',{content:'!draw(unitcircle);'}),{status:400});
	await send('create');
	await assert.rejects(send('create'),{status:409});
	await assert.rejects(send('create',{path:'../a.tsqx'}),{status:400});
	await assert.rejects(send('read',{path:'a'.repeat(4096)+'.tsqx'}),{status:400});
	await symlink(file,path.join(rootDir,'link.tsqx'));
	await assert.rejects(send('read',{path:'link.tsqx'}),{status:403});
	const base = (await send('read')).version;
	await assert.rejects(send('write',{sessionId:'b',base}),{status:409});
	const writes = await Promise.allSettled(['x','y'].map(content=>send('write',{content,base})));
	assert.equal(writes.filter(w=>w.status==='fulfilled').length,1);
	const current = await send('read');
	await writeFile(file,'agent');
	await assert.rejects(send('write',{base:current.version}),{status:409});
	assert.equal(await readFile(file,'utf8'),'agent');
	files.stat = async()=>({version:'v1'});
	files.writeBytes = async (_,loc,data,intent)=>{
		assert.deepEqual(intent,{kind:'replace',baseVersion:'v1'});
		throw Object.assign(new Error(),{code:'workspace-file/conflict'});
	};
	await assert.rejects(send('write',{base:(await send('read')).version}),{status:409});
	console.log('Canvas host passed');
} finally { await rm(rootDir,{recursive:true,force:true}); }
