// SPDX-License-Identifier: GPL-2.0-only
'use strict';

/*
 * Load the real 24.10 LuCI form implementation and the custom wireless view in
 * headless Chromium, using small in-memory RPC/UCI/UI stubs. This test is
 * intentionally separate from image.sh because Playwright is a developer-only
 * dependency. Run with:
 *   NODE_PATH=/path/to/playwright/node_modules node tests/ui-browser.js
 * Set AC2100_CHROMIUM to a Chromium executable when only the full browser
 * (rather than Playwright's separate headless_shell) is installed.
 */

const assert = require('node:assert/strict');
const http = require('node:http');
const { readFileSync, existsSync } = require('node:fs');
const { resolve, extname } = require('node:path');
const { chromium } = require('playwright');

const tree = resolve(__dirname, '../../../../..');
const resources = resolve(tree, 'feeds/luci/modules/luci-base/htdocs/luci-static/resources');
assert(existsSync(resources), 'LuCI resources not found; run feeds install first');

const customView = readFileSync(resolve(__dirname, '../wireless.js'));

const uciStub = String.raw`'use strict';
'require baseclass';
const data = {
	ac2100_2g: { '.type': 'wifi-device', type: 'mtwifi', band: '2g', disabled: 'false', bandsteering: 'yes' },
	ac2100_5g: { '.type': 'wifi-device', type: 'mtwifi', band: '5g', disabled: '0', bandsteering: 'on', irq_affinity: 'true' },
	ac2100_ap2g: { '.type': 'wifi-iface', device: 'ac2100_2g', mode: 'ap' },
	ac2100_ap5g: { '.type': 'wifi-iface', device: 'ac2100_5g', mode: 'ap' }
};
return baseclass.extend({
	load() { return Promise.resolve(); },
	loadPackage() { return Promise.resolve(); },
	get(config, section, option) {
		const value = data[section] || {};
		return option == null ? value : value[option];
	},
	sections(config, type) {
		if (config === 'network')
			return [ { '.name': 'lan' }, { '.name': 'wan' } ];
		return Object.entries(data).filter(([, v]) => v['.type'] === type)
			.map(([name, v]) => Object.assign({ '.name': name }, v));
	},
	set() { return true; },
	unset() { return true; },
	commit() { return true; },
	save() { return true; }
});`;

const rpcStub = String.raw`'use strict';
'require baseclass';
return baseclass.extend({
	declare() { return async () => ({}); },
	setBaseURL() {},
	addInterceptor() {},
	removeInterceptor() {}
});`;

const fsStub = String.raw`'use strict';
'require baseclass';
return baseclass.extend({
	read() { return Promise.resolve('{}'); },
	exec() { return Promise.resolve({ code: 1, stdout: '{}' }); }
});`;

const uiStub = String.raw`'use strict';
'require baseclass';
const Widget = baseclass.extend({});
return baseclass.extend({
	AbstractElement: Widget,
	AbstractValue: Widget,
	Textfield: Widget, Textarea: Widget, Dropdown: Widget, Select: Widget,
	Combobox: Widget, Checkbox: Widget, Hiddenfield: Widget, FileUpload: Widget,
	RangeSlider: Widget, DynamicList: Widget, Table: Widget,
	showIndicator() {}, hideIndicator() {}, addNotification() {},
	createHandlerFn(fn, name, ...args) { return fn[name].bind(fn, ...args); },
	addValidator() {}, showModal() {}, hideModal() {},
	tabs: { initTabGroup() {}, updateTabs() {} }
});`;

const harness = String.raw`<!doctype html>
<html><head><meta charset="utf-8"></head><body><div id="main"></div>
<script src="/luci-static/resources/luci.js"></script>
<script src="/luci-static/resources/cbi.js"></script>
<script src="/harness.js"></script>
</body></html>`;

const harnessJs = String.raw`window.cbi_init = () => {};
window._ = s => s;
window.cbi_update_table = () => {};
LuCI.prototype.probeRPCBaseURL = () => Promise.resolve('/ubus');
LuCI.prototype.probeSystemFeatures = () => Promise.resolve({});
LuCI.prototype.probePreloadClasses = () => Promise.resolve([]);
LuCI.prototype.initDOM = function() {};
window.L = new LuCI({
	base_url: '/luci-static/resources',
	resource: '/luci-static/resources',
	media: '/luci-static',
	scriptname: '/cgi-bin/luci',
	requestpath: '/',
	pathinfo: '',
	documentroot: '',
	pollinterval: 5,
	ubuspath: '/ubus/',
	sessionid: '00000000000000000000000000000000',
	token: '',
	nodespec: { satisfied: true, readonly: false }
});
window.E = (...args) => L.dom.create(...args);
(async () => {
	try {
		const form = await L.require('form');
		form.Map.prototype.render = async function() {
			window.__formMap = this;
			return E('div');
		};
		const view = await L.require('view.network.wireless');
		await view.render();
		window.__done = true;
	}
	catch (e) {
		window.__error = (e && e.stack) || String(e);
		window.__done = true;
	}
})();`;

const overrides = {
	'uci.js': uciStub,
	'rpc.js': rpcStub,
	'fs.js': fsStub,
	'ui.js': uiStub,
	'view/network/wireless.js': customView
};

const server = http.createServer((req, res) => {
	const url = new URL(req.url, 'http://localhost');
	if (url.pathname === '/harness.html') {
		res.writeHead(200, { 'Content-Type': 'text/html' });
		res.end(harness);
		return;
	}
	if (url.pathname === '/harness.js') {
		res.writeHead(200, { 'Content-Type': 'application/javascript' });
		res.end(harnessJs);
		return;
	}
	if (url.pathname === '/favicon.ico') {
		res.writeHead(204);
		res.end();
		return;
	}
	const prefix = '/luci-static/resources/';
	if (!url.pathname.startsWith(prefix)) {
		res.writeHead(404);
		res.end('not found');
		return;
	}
	const rel = decodeURIComponent(url.pathname.slice(prefix.length));
	let body = overrides[rel];
	if (!body) {
		const file = resolve(resources, rel);
		if (!file.startsWith(resources + '/') || !existsSync(file)) {
			console.error('missing LuCI resource:', rel);
			res.writeHead(404);
			res.end('not found: ' + rel);
			return;
		}
		body = readFileSync(file);
	}
	res.writeHead(200, { 'Content-Type': extname(rel) === '.js' ? 'application/javascript' : 'text/plain' });
	res.end(body);
});

(async () => {
	await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
	const port = server.address().port;
	const browser = await chromium.launch({
		headless: true,
		executablePath: process.env.AC2100_CHROMIUM || undefined
	});
	const page = await browser.newPage();
	const errors = [];
	page.on('pageerror', e => errors.push(e.stack || String(e)));
	page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
	await page.goto(`http://127.0.0.1:${port}/harness.html`);
	try {
		await page.waitForFunction(() => window.__done === true, null, { timeout: 30000 });
	}
	catch (e) {
		const debug = await page.evaluate(() => ({
			done: window.__done, error: window.__error, hasL: !!window.L,
			hasForm: !!(window.L && window.L.form), loaded: window.L && window.L.loaded
		}));
		console.error('browser debug:', debug);
		console.error('browser errors:', errors);
		throw e;
	}
	const state = await page.evaluate(async () => {
		if (window.__error)
			return { error: window.__error };
		const form = await L.require('form');
		const map = window.__formMap;
		const section = map.children.find(s => s instanceof form.NamedSection);
		const fields = section.children.filter(f => f.option != null);
		const domIds = new Set(fields.map(f => f.cbid(section.section)));
		const deps = {};
		for (const field of fields)
			deps[field.option] = field.transformDepList(section.section).map(d => Object.keys(d)[0]);
		const result = {
			sectionId: section.section,
			flags: Object.fromEntries(await Promise.all(fields.filter(f => f instanceof form.Flag)
				.map(async f => [f.option, await f.load(section.section)]))),
			ids: [...domIds],
			deps,
			fields: fields.map(f => ({ option: f.option, ucisection: f.ucisection, ucioption: f.ucioption }))
		};
		for (const field of fields)
			for (const dep of deps[field.option])
				result.missing = (result.missing || []).concat(domIds.has(dep) ? [] : [field.option + ' -> ' + dep]);
		return result;
	});
	await browser.close();
	server.close();
	assert(!state.error, state.error);
	assert.deepEqual(errors, [], errors.join('\n'));
	assert.equal(state.sectionId, 'ac2100_2g');
	assert.deepEqual(state.flags, { '2g_disabled': '0', '5g_disabled': '0',
		'5g_irq_affinity': '1', bandsteering: '1' });
	assert.deepEqual(state.missing || [], [], 'unresolved dependencies');
	const fields = Object.fromEntries(state.fields.map(f => [f.option, f]));
	for (const name of ['5g_country', '5g_channel', '5g_htmode', '5g_irq_affinity'])
		assert(fields[name], 'missing field ' + name);
	assert.equal(fields['5g_irq_affinity'].ucisection, 'ac2100_5g');
	assert.equal(fields['5g_irq_affinity'].ucioption, 'irq_affinity');
	assert.equal(fields['steer_rssi_5g'].ucisection, 'ac2100_5g');
	assert.equal(fields['steer_rssi_5g'].ucioption, 'steer_rssi');
	assert.deepEqual(state.deps['5g_country'], ['cbid.wireless.ac2100_2g.5g_disabled']);
	assert.deepEqual(state.deps['5g_channel'], ['cbid.wireless.ac2100_2g.5g_disabled']);
	assert.deepEqual(state.deps['5g_htmode'], ['cbid.wireless.ac2100_2g.5g_disabled']);
	assert.deepEqual(state.deps['steer_rssi_5g'], ['cbid.wireless.ac2100_2g.bandsteering']);
	console.log('browser UI dependency tests passed');
})().catch(err => {
	server.close();
	console.error(err);
	process.exit(1);
});
