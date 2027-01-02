// Exercise the shipped factory with real React, pointer capture, SVG and Canvas.
// Stub only the Harness slots, primitives and transport.
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import path from 'node:path';

const source = 'A = (0, 1)\nB = (-1, 0)\nC = (1, 0)\nA--B--C--cycle / blue\n';
const bundle = await build({
	stdin: { contents: `
		import React from 'react';
		import { createRoot } from 'react-dom/client';
		import * as jsx from 'react/jsx-runtime';
		const root = createRoot(document.getElementById('root'));
		const ui = new Proxy({
			Button: ({children,onClick,disabled}) => <button {...{onClick,disabled}}>{children}</button>,
			Menu: ({items,onSelect,anchor}) => <>{anchor}{items.flatMap(i=>i.submenu||i).map(i=>
				<button key={i.id} data-menu={i.id} onClick={()=>onSelect(i.id)} />)}</>,
			SegmentedControl: ({onChange}) => <button id="code" onClick={()=>onChange('code')}/>,
		}, {get:(o,k)=>o[k]||(()=>null)});
		window.__ModuleLoader__ = {load: ({factory}) => {
			const plugin = factory(id => ({react:React,'react/jsx-runtime':jsx})[id] || ui);
			plugin.apply({effect:f=>f(),sidebarRightTabs:{register(){}},slots:{
				inject:(name,f)=>f(),register:(slot,Body)=>{
					window.show = (sessionId, file='a.tsqx') => root.render(<Body sessionId={sessionId}
						useTabInfo={()=>({tab:{visible:true,navigation:{address:'dsh-resource://file/session/'+sessionId+'/'+file}}})}/>);
				}
			}});
		}};
	`, resolveDir: process.cwd(), loader: 'jsx' },
	define: { 'process.env.NODE_ENV': '"production"' }, bundle: true, write: false,
});
const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || '/usr/bin/chromium' });
try {
	const page = await browser.newPage();
	page.setDefaultTimeout(3500);
	page.on('pageerror', e => console.error(e.message));
	await page.setContent('<base href="https://localhost/"><div id="root" style="height:700px"></div>');
	await page.evaluate(source => {
		window.disk = { 's1/a.tsqx': source, 's2/a.tsqx': source, 's1/b.tsqx': source };
		window.writes = [];
		window.fetch = async (_, options) => {
			const { sessionId, action, path, content, base } = JSON.parse(options.body);
			const key = sessionId + '/' + path;
			const reply = (data, status=200) => ({ status, json:async()=>data });
			if (action === 'list') return reply({ files:['a.tsqx', 'b.tsqx'] });
			if (action === 'read') return reply({ content:disk[key], version:disk[key] });
			if (action !== 'write') return reply({}, 400);
			writes.push(key);
			if (window.pause) await new Promise(resolve => window.resume = resolve);
			if (base !== disk[key]) return reply({}, 409);
			disk[key] = content;
			return reply({version:content});
		};
	}, source);
	await page.addScriptTag({ content: bundle.outputFiles[0].text });
	await page.addScriptTag({ path:path.resolve(process.argv[2], 'lib/client.js') });
	const point = page.locator('.is-point').first();
	const show = async (session, file) => {
		await page.evaluate(([s,f]) => window.show(s,f), [session,file]);
		await page.evaluate(() => new Promise(r => requestAnimationFrame(()=>requestAnimationFrame(()=>r()))));
		await point.waitFor();
	};
	const start = async () => {
		const box = await point.boundingBox();
		const x = box.x + box.width/2, y = box.y + box.height/2;
		await page.mouse.move(x,y);
		await page.mouse.down();
		await page.mouse.move(x+45,y+22);
		await page.locator('.is-dragging').waitFor();
		return {x,y};
	};
	const failures = [];
	const expectNoWrite = async label => {
		await page.mouse.up();
		if (await page.evaluate(()=>writes.length)) failures.push(label);
		await page.evaluate(source => { for(const k in disk) disk[k]=source; writes.length=0; },source);
	};
	await show('s1');
	const {x,y} = await start();
	await page.mouse.move(x,y);
	await expectNoWrite('origin');
	await start();
	await show('s2');
	await expectNoWrite('session switch');
	for (const type of ['pointercancel','lostpointercapture']) {
		await start();
		await point.dispatchEvent(type,{pointerId:1});
		await expectNoWrite(type);
	}
	assert.deepEqual(failures, []);
	await show('s1');
	await start();
	await show('s1','b.tsqx');
	await expectNoWrite('file switch');
	assert.deepEqual(failures, []);
	await show('s1');
	await start();
	await page.mouse.up();
	const changed = await page.evaluate(()=>disk['s1/a.tsqx']);
	assert.notEqual(changed,source);
	await page.locator('[aria-label="撤销"]').click();
	assert.equal(await page.evaluate(()=>disk['s1/a.tsqx']),source);
	await page.locator('[aria-label="重做"]').click();
	assert.equal(await page.evaluate(()=>disk['s1/a.tsqx']),changed);
	await page.evaluate(()=>window.pause=true);
	await page.locator('[aria-label="撤销"]').click();
	await show('s2');
	await page.evaluate(()=>{window.pause=false;resume();});
	assert.equal(await page.evaluate(()=>disk['s2/a.tsqx']),source);
	assert.ok(await page.locator('[aria-label="重做"]').isDisabled());
	await page.locator('#code').click();
	const editor = page.locator('textarea');
	await editor.fill(source+'# draft');
	await show('s1');
	await show('s2');
	await page.locator('#code').click();
	assert.equal(await editor.inputValue(),source+'# draft');
	await page.evaluate(()=>disk['s2/a.tsqx']+='# agent');
	await editor.press('Control+s');
	await page.getByText('用磁盘版本').waitFor();
	assert.equal(await page.evaluate(()=>disk['s2/a.tsqx']),source+'# agent');
	await page.getByText('用磁盘版本').click();
	await page.waitForFunction(()=>document.querySelector('textarea')?.value.endsWith('# agent'));
	await page.evaluate(async () => {
		window.saved = [];
		URL.createObjectURL = blob => { saved.push(blob); return 'blob:mock'; };
		HTMLAnchorElement.prototype.click = ()=>{};
		Object.defineProperty(navigator,'clipboard',{value:{writeText:t=>window.copied=t}});
	});
	const select = id=>page.locator('[data-menu="'+id+'"]').evaluate(node=>node.click());
	await select('copy:tsqx');
	assert.equal(await page.evaluate(()=>window.copied),source+'# agent');
	await select('copy:asy');
	assert.match(await page.evaluate(()=>window.copied),/draw/);
	await select('transparent');
	await select('svg');
	await page.waitForFunction(()=>saved.length===1);
	assert.doesNotMatch(await page.evaluate(()=>saved[0].text()),/data-tsqx|pointer-events="all"/);
	await select('png');
	await page.waitForFunction(()=>saved.length===2);
	const png = await page.evaluate(async()=>{
		const img=await createImageBitmap(saved[1]);
		const ctx=document.createElement('canvas').getContext('2d');
		ctx.drawImage(img,0,0);
		const b=new Uint8Array(await saved[1].arrayBuffer());
		return [ctx.getImageData(0,0,1,1).data[3],new DataView(b.buffer).getUint32(new TextDecoder('latin1').decode(b).indexOf('pHYs')+4)];
	});
	assert.deepEqual(png,[0,35433]);
	// A slow PNG must not trigger a download after switching documents.
	await page.evaluate(()=>{
		const original = HTMLCanvasElement.prototype.toBlob;
		HTMLCanvasElement.prototype.toBlob = function(...args) {
			window.finishPng = () => original.apply(this,args);
		};
	});
	await select('png');
	await page.waitForFunction(()=>window.finishPng);
	await show('s1');
	await page.evaluate(()=>finishPng());
	await page.waitForTimeout(400);
	assert.equal(await page.evaluate(()=>saved.length),2);
	console.log('Canvas bundle passed');
} finally { await browser.close(); }
