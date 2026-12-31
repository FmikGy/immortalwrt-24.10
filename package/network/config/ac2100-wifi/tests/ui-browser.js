// SPDX-License-Identifier: GPL-2.0-only
'use strict';

/*
 * Load the real 24.10 LuCI form implementation and the custom wireless view in
 * headless Chromium, using the real UCI and UI modules with in-memory RPC data. This test is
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

const rpcStub = String.raw`'use strict';
'require baseclass';
return baseclass.extend({
	declare(spec) {
		return async (config, section, values) => {
			if (spec.object !== 'uci') return {};
			const data = window.db[config] || {};
			switch (spec.method) {
			case 'get': return structuredClone(data);
			case 'set': Object.assign(data[section], values); break;
			case 'delete':
				for (const field of values) delete data[section][field];
				break;
			}
			return {};
		};
	},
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

const harness = String.raw`<!doctype html>
<html><head><meta charset="utf-8"></head><body><div id="maincontent"><div id="view"></div></div>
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
window.db = { wireless: {}, network: { lan: { '.name': 'lan', '.type': 'interface', '.index': 0 } } };
let n = 0;
for (const band of ['2g', '5g']) {
	const radio = 'ac2100_' + band, ap = 'ac2100_ap' + band, low = band === '2g';
	db.wireless[radio] = {
		'.name': radio, '.type': 'wifi-device', '.index': n++, type: 'mtwifi', band, country: 'CN',
		channel: low ? '6' : '36', htmode: low ? 'HT20' : 'VHT80', disabled: low ? 'false' : '0',
		bandsteering: low ? 'yes' : 'on', irq_affinity: 'true'
	};
	db.wireless[ap] = {
		'.name': ap, '.type': 'wifi-iface', '.index': n++, device: radio, mode: 'ap',
		ssid: 'Home_' + band, network: 'lan', encryption: 'psk2', key: 'test-password'
	};
}
db.wireless.ac2100_ap5g.disabled = 'yes';
LuCI.prototype.initDOM = function() {
	L.loaded = true;
	document.dispatchEvent(new CustomEvent('luci-loaded'));
};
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
		const poll = await L.require('poll');
		poll.add = () => {};
		await L.require('view.network.wireless');
		window.__done = true;
	}
	catch (e) {
		window.__error = (e && e.stack) || String(e);
		window.__done = true;
	}
})();`;

const overrides = {
	'rpc.js': rpcStub,
	'fs.js': fsStub,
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
	await page.locator('#view .cbi-map').waitFor();
	const state = await page.evaluate(async () => {
		if (window.__error)
			return { error: window.__error };
		const form = await L.require('form');
		const dom = await L.require('dom');
		const map = dom.findClassInstance(document.querySelector('#view .cbi-map'));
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
	assert.match(await page.locator('#view').innerText(), /已停用/);
	assert.equal(await page.locator('#view .cbi-button-remove').count(), 0);
	await page.locator('#view button').filter({ hasText: 'Edit' }).nth(1).click();
	const toggle = page.locator('.modal input[data-widget-id$=".ac2100_ap5g.disabled"]');
	assert(!await toggle.isChecked());
	await toggle.evaluate(el => el.click());
	await page.locator('.modal button').filter({ hasText: 'Save' }).first().click();
	await page.waitForFunction(() => db.wireless.ac2100_ap5g.disabled === '0', null, { timeout: 5000 });
	const saved = await page.evaluate(() => db.wireless);
	assert.equal(saved.ac2100_ap2g.ssid, 'Home_5g');
	assert.equal(saved.ac2100_5g.bandsteering, '1');
	assert.equal(saved.ac2100_5g.disabled, '0');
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
	console.log('browser UI dependencies, disabled main AP edit and steering sync passed');
})().catch(err => {
	server.close();
	console.error(err);
	process.exit(1);
});
