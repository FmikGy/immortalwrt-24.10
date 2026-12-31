// SPDX-License-Identifier: GPL-2.0-only
// Run after installing the 24.10 LuCI feed. Playwright is a host-only dependency.
'use strict';
const { strict: assert } = require('node:assert');
const { resolve } = require('node:path');
const { chromium } = require('playwright');

const luci = resolve(__dirname, '../../../../../feeds/luci');
const resources = resolve(luci, 'modules/luci-base/htdocs/luci-static/resources');
const theme = resolve(luci, 'themes/luci-theme-bootstrap/htdocs/luci-static/bootstrap');
const view = resolve(__dirname, '../htdocs/luci-static/resources/view/ac2100-hnat.js');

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
<div id="maincontent" class="container"><div id="view"></div></div>
<script src="/res/luci.js"></script><script>
window._ = s => s;
window.calls = [];
window.sample = ` + JSON.stringify(fixture) + `;
LuCI.prototype.probeRPCBaseURL = () => Promise.resolve('/ubus');
LuCI.prototype.probeSystemFeatures = () => Promise.resolve({});
LuCI.prototype.hasSystemFeature = key => key === 'fullcone' && location.search !== '?ro';
LuCI.prototype.probePreloadClasses = () => Promise.resolve([]);
LuCI.prototype.initDOM = () => {
	L.loaded = true;
	document.dispatchEvent(new CustomEvent('luci-loaded'));
};
window.L = new LuCI({ base_url: '/res', resource: '/res', media: '/bootstrap',
	scriptname: '/cgi-bin/luci', requestpath: '/', pathinfo: '', documentroot: '',
	pollinterval: 5, ubuspath: '/ubus/', sessionid: '0'.repeat(32), token: '',
	nodespec: { satisfied: true, readonly: location.search == '?ro' } });
window.E = (...args) => L.dom.create(...args);
L.require('poll').then(poll => {
	poll.add = (fn, seconds) => { window.refresh = fn; window.seconds = seconds; };
	return L.require('view.ac2100-hnat');
}).then(v => { window.app = v; });
</script></body></html>`;

const rpc = `'use strict';
'require baseclass';
return baseclass.extend({
	setBaseURL() {}, addInterceptor() {}, removeInterceptor() {},
	declare(spec) { return async (...args) => {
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
			if (path === '/') return route.fulfill({ contentType: 'text/html', body: pageHTML });
			if (path === '/cascade.css' || path === '/mobile.css')
				return route.fulfill({ path: theme + path, contentType: 'text/css' });
			if (path === '/res/rpc.js') return route.fulfill({ contentType: 'text/javascript', body: rpc });
			if (path === '/res/view/ac2100-hnat.js') return route.fulfill({path: view});
			if (/^\/res\/[\w-]+\.js$/.test(path))
				return route.fulfill({ path: resources + path.slice(4) });
			return route.abort();
		});
		await page.goto('http://router.test/');
		const body = () => page.locator('#view').innerText();
		const mode = page.locator('select');
		const fullcone = page.locator('input[type=checkbox]');
		const button = page.locator('.cbi-button-apply');
		await mode.waitFor();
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
		await page.goto('http://router.test/?ro');
		await mode.waitFor();
		assert(await mode.isDisabled() && await fullcone.isDisabled());
		assert.match(await body(), /未检测到 FullCone/);
		assert.equal(await button.count(), 0);
		await page.evaluate(async () => {
			sample.tables = { fw4: false, other: true, names: ['inet fw4 extra'], recovery: 'inet fw4 extra#5' };
			await refresh();
		});
		assert(await recover.isHidden());
		assert.deepEqual(errors, []);
		console.log('PASS LuCI 24.10 native widgets, 1120/390/320 px, live status, 64-bit values, edit preservation, apply, rollback, stale config, offline and read-only');
	}
	finally {
		await browser.close();
	}
}
main().catch(e => { console.error(e); process.exitCode = 1; });
