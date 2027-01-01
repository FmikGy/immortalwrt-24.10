// SPDX-License-Identifier: GPL-2.0-only
// Run after installing the 24.10 LuCI feed. Playwright is a host-only dependency.
'use strict';
const { strict: assert } = require('node:assert');
const { resolve } = require('node:path');
const { chromium } = require('playwright');

const luci = resolve(__dirname, '../../../../../feeds/luci');
const resources = resolve(luci, 'modules/luci-base/htdocs/luci-static/resources');
const theme = resolve(luci, 'themes/luci-theme-bootstrap/htdocs/luci-static/bootstrap');
const app = process.env.AC2100_ROOT;
const view = resolve(app || resolve(__dirname, '../htdocs'), (app ? 'www/' : '') + 'luci-static/resources/view/ac2100-hnat');
const menu = require(resolve(app || resolve(__dirname, '../root'), 'usr/share/luci/menu.d/luci-app-ac2100-hnat.json'));
const traffic = require('./traffic-browser');
const base = 'admin/network/ac2100-hnat';
const entry = 'http://router.test/cgi-bin/luci/' + base;

// Populate the normal theme tree from the packaged menu, including untitled legacy aliases.
const tree = { children: {} };
for (const [path, spec] of Object.entries(menu)) {
	let node = tree;
	for (const part of path.split('/'))
		node = node.children[part] ??= { title: part, children: {}, satisfied: true };
	delete node.title;
	Object.assign(node, spec);
}

const fixture = {
	config: { revision: '1001', mode: 'hnat', fullcone: '1', native: false, conflict: false },
	tables: { fw4: false, other: false },
	driver: {
		active: true, registered: true, requested: true, pending: false,
		ports: [{ name: 'ra0', role: 'ap' }, { name: 'rai0', role: 'ap' }, { name: 'apclii0', role: 'apcli' }],
		counters: {
			entries: '8192', bound: '1256', bound_v4: '21468', bound_v6: '3214',
			bound_wifi: '16812', bound_apcli: '856', ext_rx: '8531852', ext_return: '312055',
			ext_tx: '7288992', ext_drop: '6'
		}
	}
};

const pageHTML = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="stylesheet" href="/cascade.css"><link rel="stylesheet" href="/mobile.css" media="(max-width: 600px)">
<script src="/res/cbi.js"></script></head><body class="lang_zh_Hans">
<div hidden><ul id="modemenu"></ul><ul id="topmenu"></ul></div>
<div id="maincontent" class="container"><div id="tabmenu"></div><div id="view"></div></div>
<script src="/res/luci.js"></script><script>
window._ = s => s;
window.calls = [];
const route = ` + JSON.stringify(menu) + `;
let path = location.pathname.slice('/cgi-bin/luci/'.length);
if (route[path].action.type === 'alias')
	path = route[path].action.path;
if (route[path].action.type === 'firstchild')
	path = Object.keys(route).filter(k => k.startsWith(path + '/') && route[k].title)
		.sort((a, b) => route[a].order - route[b].order)[0];
window.sample = path.endsWith('/overview') ? ` + JSON.stringify(fixture) + ` : ` + JSON.stringify(traffic.fixture) + `;
LuCI.prototype.probeRPCBaseURL = () => Promise.resolve('/ubus');
LuCI.prototype.probeSystemFeatures = () => Promise.resolve({});
LuCI.prototype.hasSystemFeature = key => key === 'fullcone' && location.search !== '?ro';
LuCI.prototype.probePreloadClasses = () => Promise.resolve([]);
LuCI.prototype.initDOM = () => {
	L.loaded = true;
	document.dispatchEvent(new CustomEvent('luci-loaded'));
};
window.L = new LuCI({ base_url: '/res', resource: '/res', media: '/bootstrap',
	scriptname: '/cgi-bin/luci', requestpath: path.split('/'), dispatchpath: path.split('/'), pathinfo: '', documentroot: '',
	pollinterval: 5, ubuspath: '/ubus/', sessionid: '0'.repeat(32), token: '',
	nodespec: { satisfied: true, readonly: location.search == '?ro' } });
window.E = (...args) => L.dom.create(...args);
L.require('poll').then(poll => {
	poll.add = (fn, seconds) => { window.refresh = fn; window.seconds = seconds; };
	return L.require('menu-bootstrap').then(() => L.require('view.' + route[path].action.path.replaceAll('/', '.')));
}).then(v => { window.app = v; });
</script></body></html>`;

const rpc = `'use strict';
'require baseclass';
return baseclass.extend({
	setBaseURL() {}, addInterceptor() {}, removeInterceptor() {},
	declare(spec) { return async (...args) => {
		if (spec.object === 'uci' && spec.method === 'get')
			return {
				general: { '.name': 'general', '.type': 'wrtbwmon', '.index': 0, enabled: '1', lan: 'br-lan' },
				label: { '.name': 'label', '.type': 'alias', '.index': 1, name: '客厅', mac: '22:33:44:55:66:77' },
				manual: { '.name': 'manual', '.type': 'alias', '.index': 2, model: '小米电视 S 65', mac: '12:34:56:78:90:AB' }
			};
		if (spec.object === 'uci' && ['add', 'set', 'delete'].includes(spec.method)) {
			window.calls.push([spec.method, ...args]);
			return spec.method === 'add' ? 'newAlias' : 0;
		}
		if (spec.method === 'getHostHints')
			return window.hints || {
				'22:33:44:55:66:77': { name: 'TV', ipaddrs: ['192.168.31.22'] },
				'AA:BB:CC:DD:EE:FF': { name: '<img src=x>', ip6addrs: ['2001:db8::a'] }
			};
		if (spec.object === 'luci.wrtbwmon') {
			window.calls.push([spec.method, ...args]);
			if (window.offline) throw new Error('offline');
			if (spec.method === 'remove_db') {
				sample.session = '7890';
				sample.hosts = [];
			}
			return structuredClone(sample);
		}
		if (spec.object !== 'luci.ac2100-hnat') return {};
		if (spec.method === 'apply') {
			window.calls.push(args);
			if (window.failure === 'dynamic') {
				sample.tables = { fw4: false, other: true, names: ['inet fw4 dynamic_extra'],
					recovery: 'inet fw4 dynamic_extra#42' };
				return { error: 'conflict', restored: false, config_restored: true, missing_fw4: true,
					conflicts: sample.tables.names };
			}
			if (window.failure) return {error: window.failure, restored: true};
			sample.config = { mode: args[0], fullcone: args[1], revision: '0100' };
			sample.driver.active = sample.driver.requested = false;
			sample.tables.fw4 = true;
		}
		if (spec.method === 'recover') {
			window.calls.push([spec.method, ...args]);
			sample.tables = { fw4: true, other: false, names: [] };
		}
		if (window.disconnected) throw new Error('unavailable');
		return structuredClone(sample);
	}; }
});`;

async function main() {
	const browser = await chromium.launch({ executablePath: process.env.AC2100_CHROMIUM, headless: true });
	try {
		const page = await browser.newPage({ viewport: { width: 1120, height: 820 } });
		page.setDefaultTimeout(7000);
		const errors = [];
		page.on('pageerror', err => { errors.push(err.message); console.error(err); });
		page.on('console', msg => { if (msg.type() === 'error') console.error(msg.text()); });
		await page.route('**/*', route => {
			const url = new URL(route.request().url());
			const path = url.pathname;
			if (url.origin !== 'http://router.test') return route.abort();
			if (path.startsWith('/cgi-bin/luci/') && menu[path.slice('/cgi-bin/luci/'.length)])
				return route.fulfill({ contentType: 'text/html', body: pageHTML });
			if (path === '/cgi-bin/luci/admin/menu')
				return route.fulfill({ json: tree });
			if (path === '/res/menu-bootstrap.js')
				return route.fulfill({ path: resolve(theme, '../resources/menu-bootstrap.js') });
			if (path === '/cascade.css' || path === '/mobile.css')
				return route.fulfill({ path: theme + path, contentType: 'text/css' });
			if (path === '/res/rpc.js') return route.fulfill({ contentType: 'text/javascript', body: rpc });
			if (/^\/res\/view\/ac2100-hnat\/(overview\.js|traffic\.css|traffic\.js|devices\.js|config\.js)$/.test(path))
				return route.fulfill({ path: view + path.slice(path.lastIndexOf('/')) });
			if (/^\/res\/[\w-]+\.js$/.test(path))
				return route.fulfill({ path: resources + path.slice(4) });
			return route.abort();
		});
		await page.goto(entry);
		const body = () => page.locator('#view').innerText();
		const mode = page.locator('select');
		const fullcone = page.locator('input[type=checkbox]');
		const button = page.locator('.cbi-button-apply');
		await mode.waitFor();
		await page.locator('#tabmenu li.active').waitFor();
		assert.deepEqual(await page.locator('#tabmenu a').allTextContents(), ['加速设置', '流量统计', '统计设置']);
		assert.deepEqual(await page.locator('#topmenu .dropdown-menu a').allTextContents(), ['网络加速']);
		assert.equal(await page.locator('#tabmenu li.active').innerText(), '加速设置');
		assert.equal(await mode.inputValue(), 'hnat');
		assert(await fullcone.isChecked());
		assert.doesNotMatch(await body(), /未检测到 FullCone/);
		assert.match(await body(), /硬件加速运行中/);
		assert.match(await body(), /apclii0（中继）/);
		assert.match(await body(), /21,468/);
		assert.equal(await page.evaluate(() => seconds), 10);
		for (const width of [1120, 390, 320]) {
			await page.setViewportSize({ width, height: 820 });
			assert(await page.evaluate(() => document.body.scrollWidth <= innerWidth + 1), 'overflow at ' + width);
			if (process.env.HNAT_PREVIEW && width > 320)
				await page.locator('#maincontent').screenshot({path: process.env.HNAT_PREVIEW + '-' + width + '.png'});
		}
		await mode.selectOption('software');
		await fullcone.uncheck();
		await page.evaluate(async () => {
			sample.driver.counters.bound_v4 = '9007199254740993';
			sample.driver.pending = true;
			sample.driver.active = false;
			await refresh();
		});
		assert.match(await body(), /等待以太网接口/);
		assert.match(await body(), /9,007,199,254,740,993/);
		assert.equal(await mode.inputValue(), 'software');
		assert(!await fullcone.isChecked());
		await page.evaluate(() => { sample.driver.pending = false; });
		await button.click();
		await page.waitForFunction(() => window.calls.length === 1);
		assert.deepEqual(await page.evaluate(() => calls[0]), ['software', '0', '1001']);
		assert.match(await body(), /软件流量卸载运行中/);
		await mode.selectOption('hnat');
		await page.evaluate(() => { window.failure = 'conflict'; });
		await button.click();
		await page.waitForFunction(() => window.calls.length === 2);
		assert.deepEqual(await page.evaluate(() => calls[1]), ['hnat', '0', '0100']);
		assert.match(await page.locator('body').innerText(), /已恢复原设置/);
		assert.equal(await mode.inputValue(), 'hnat');
		await page.evaluate(() => { window.failure = 'dynamic'; });
		await button.click();
		const recover = page.getByRole('button', {name: '恢复软件卸载…'});
		await recover.waitFor();
		assert.match(await page.locator('body').innerText(), /原配置已恢复，但软件卸载流表尚未恢复/);
		assert.match(await body(), /inet fw4 dynamic_extra/);
		await recover.click();
		assert.match(await page.locator('.modal').innerText(), /清空动态集合/);
		await page.getByRole('button', {name: '取消'}).click();
		assert.equal(await page.evaluate(() => calls.length), 3);
		await recover.click();
		await page.getByRole('button', {name: '确认重建'}).click();
		await page.waitForFunction(() => window.calls.length === 4);
		assert.deepEqual(await page.evaluate(() => calls[3]), ['recover', '0100', 'inet fw4 dynamic_extra#42']);
		assert.match(await body(), /软件流量卸载运行中/);
		assert.equal(await mode.inputValue(), 'software');
		assert(await recover.isHidden());
		assert.match(await page.locator('body').innerText(), /软件流量卸载已恢复/);
		await page.evaluate(async () => {
			sample.driver = { requested: false, ports: [], counters: {} };
			sample.config.revision = '0000';
			await refresh();
		});
		assert.match(await body(), /debugfs/);
		assert.match(await body(), /配置已在其他页面更改/);
		await page.evaluate(async () => { window.disconnected = true; await refresh(); });
		assert.match(await body(), /稍后自动重试/);
		await page.goto(entry + '?ro');
		await mode.waitFor();
		assert(await mode.isDisabled() && await fullcone.isDisabled());
		assert.match(await body(), /未检测到 FullCone/);
		assert.equal(await button.count(), 0);
		await page.evaluate(async () => {
			sample.tables = { fw4: false, other: true, names: ['inet fw4 extra'], recovery: 'inet fw4 extra#5' };
			await refresh();
		});
		assert(await recover.isHidden());
		await page.goto(entry);
		await page.setViewportSize({ width: 1120, height: 820 });
		await traffic.checkTraffic(page);
		assert.deepEqual(errors, []);
		console.log('PASS single menu, native LuCI tabs, device models, per-IP totals, mobile filters, reset, read-only, aliases and 129 rows (320–1120px)');
		console.log('PASS LuCI 24.10 native widgets, 1120/390/320 px, live status, 64-bit values, edit preservation, apply, rollback, stale config, offline and read-only');
	}
	finally {
		await browser.close();
	}
}
main().catch(e => { console.error(e); process.exitCode = 1; });
