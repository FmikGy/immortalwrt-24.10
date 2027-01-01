// SPDX-License-Identifier: GPL-2.0-only
// Run by ui-browser.js with the same LuCI session and menu as acceleration.
'use strict';
const { strict: assert } = require('node:assert');
const trafficURL = 'http://router.test/cgi-bin/luci/admin/network/ac2100-hnat/traffic';

const fixture = {
	enabled: true, active: true, present: true, device: 'br-lan', session: '4321', ms: 10000, used: 2, capacity: 30,
	hosts: [
		{ ip: '192.168.31.22', cpu_up: '4096', cpu_down: '111', ppe_up: '9007199254740993',
			ppe_down: '8192', first: 2, last: 9, group: 1 },
		{ ip: '2001:db8::a', cpu_up: '0', cpu_down: '2', ppe_up: '0', ppe_down: '100', first: 1, last: 5, group: 3 },
		{ ip: 'other', cpu_up: '1', cpu_down: '2', ppe_up: '7', ppe_down: '16', first: 2, last: 4, group: 0 }
	]
};

async function checkDevices(page) {
	await page.goto(trafficURL);
	const grouping = page.getByLabel('显示方式');
	const search = page.getByLabel('筛选');
	const list = page.locator('tbody');
	const rows = list.locator('.bw-row');
	const phone = rows.filter({ hasText: '客厅' });
	const refresh = page.getByRole('button', { name: '立即刷新' });
	await grouping.waitFor();
	assert.equal(await grouping.inputValue(), 'device');
	const models = await page.evaluate(async () => {
		const devices = await L.require('view.ac2100-hnat.devices');
		return [ 'iPhone', 'iPhone-2024', 'android-98ac2d', 'iPhone15ProMax', 'Redmi-Note13-Pro-5G.lan',
			'HUAWEI-Mate60Pro', 'SM-S9180', 'MacBook-Air-M2', 'Galaxy_S24_Ultra', 'vivo-X100Pro' ]
			.map(name => devices.reportedModel(name));
	});
	assert.deepEqual(models, [ '', '', '', 'iPhone 15 Pro Max', 'Redmi Note 13 Pro 5G',
		'HUAWEI Mate 60 Pro', 'SM-S9180', 'MacBook Air M2', 'Galaxy S24 Ultra', 'vivo X100 Pro' ]);
	await page.getByLabel('速率单位').selectOption('B');
	await page.evaluate(() => {
		window.hints = {
			'22:33:44:55:66:77': { name: 'Redmi-K70-Pro.lan', ipaddrs: ['192.168.31.22'], ipv4: '192.168.31.22',
				ip6addrs: ['2001:0DB8:0:0:0:0:0:A'] },
			'02:00:00:11:66:77': { name: 'Redmi-K70-Pro', ipaddrs: ['192.168.31.23'] },
			'12:34:56:78:90:ab': { name: 'Pixel-8', ipaddrs: ['192.168.31.24'] },
			'00:00:00:00:00:00': { name: 'invalid', ipaddrs: ['192.168.31.25', '192.168.31.26'] },
			'02:11:22:33:44:55': { name: 'iPhone', ipaddrs: ['192.168.31.27', '192.168.31.28'] },
			'02:22:33:44:55:66': { name: 'iPhone-15-Pro-Max', ipaddrs: ['192.168.31.28', '192.168.31.29'] }
		};
		sample.ms += 1000;
		sample.hosts[0].cpu_down = '1135';
		sample.hosts[1].cpu_down = '2050';
		for (let i = 23; i <= 29; i++)
			sample.hosts.push({ ...sample.hosts[1], ip: '192.168.31.' + i, cpu_down: '0' });
	});
	await refresh.click();
	await phone.getByText('Redmi K70 Pro').waitFor();
	assert.equal(await rows.count(), 9);
	assert.equal(await rows.filter({hasText: 'Redmi K70 Pro'}).count(), 2);
	assert.match(await phone.innerText(), /556677/);
	assert.match(await list.innerText(), /116677/);
	assert.match(await list.innerText(), /小米电视 S 65/);
	assert.doesNotMatch(await list.innerText(), /Pixel|invalid|192\.168\.31\.22|2001:db8/);
	assert.equal(await rows.filter({hasText: '未识别设备'}).count(), 2);
	assert.equal(await rows.filter({hasText: '地址归属不明'}).count(), 1);
	assert.equal(await phone.locator('.bw-rx').innerText(), '3.00 KiB/s');
	assert.equal(await phone.locator('.bw-total').getAttribute('title'), '9007199254756566 B');
	assert.equal(await phone.locator('.bw-ppe').getAttribute('title'), '9007199254749285 B');
	const net = await page.locator('tfoot .bw-total').getAttribute('title');
	await phone.click();
	const extra = page.locator('.bw-extra');
	assert.equal(await extra.locator('.bw-address').count(), 2);
	assert.match(await extra.innerText(), /型号来自主机名/);
	assert.match(await extra.innerText(), /192\.168\.31\.22/);
	assert.match(await extra.innerText(), /2001:db8::a/);
	assert.match(await extra.locator('a').getAttribute('href'), /#device-22:33:44:55:66:77$/);
	await page.evaluate(() => {
		sample.hosts.reverse();
		sample.ms += 1000;
	});
	await refresh.click();
	assert.equal(await phone.locator('button').getAttribute('aria-expanded'), 'true');
	assert.equal(await phone.locator('.bw-rx').innerText(), '0 B/s');
	await extra.locator('a').focus();
	await page.evaluate(async () => {
		document.querySelector('select[aria-label="自动刷新"]').dispatchEvent(new Event('change'));
		await window.refresh();
	});
	assert(await extra.locator('a').evaluate(el => document.activeElement === el));
	await page.getByLabel('地址类型').selectOption('6');
	assert.equal(await rows.count(), 1);
	assert.equal(await phone.locator('.bw-total').getAttribute('title'), '2150 B');
	assert.equal(await extra.locator('.bw-address').count(), 1);
	await page.getByLabel('地址类型').selectOption('all');
	await search.fill('2001:db8::a');
	assert.equal(await phone.locator('.bw-total').getAttribute('title'), '9007199254756566 B');
	await search.fill('Redmi K70 Pro');
	assert.equal(await rows.count(), 2);
	await search.fill('');
	await phone.click();
	await grouping.selectOption('ip');
	assert.equal(await rows.count(), 10);
	assert.equal(await page.locator('tfoot .bw-total').getAttribute('title'), net);
	await page.locator('button[data-key=ip]').click();
	await grouping.selectOption('device');
	assert.equal(await page.locator('th.bw-client').getAttribute('aria-sort'), 'ascending');
	assert.equal(await page.locator('tfoot .bw-total').getAttribute('title'), net);
	await search.fill('iPhone');
	assert.equal(await rows.count(), 2);
	await list.locator('.bw-host span').getByText('iPhone', {exact: true}).click();
	assert.match(await extra.innerText(), /未获取型号/);
	await search.fill('15 Pro Max');
	assert.equal(await rows.count(), 1);
	await search.fill('小米电视');
	await rows.first().click();
	assert.match(await extra.innerText(), /手动设置的型号/);
	await page.setViewportSize({width: 320, height: 820});
	await search.fill('客厅');
	await phone.click();
	assert(await page.evaluate(() => document.body.scrollWidth <= innerWidth + 1 &&
		document.querySelector('.bw-list').scrollWidth <= document.querySelector('.bw-list').clientWidth + 1));
	await page.setViewportSize({width: 1120, height: 820});
}

async function checkTraffic(page) {
	await page.locator('#tabmenu').getByText('流量统计').click();
	await page.locator('#tabmenu li.active').getByText('流量统计').waitFor();
	const body = () => page.locator('#view').innerText();
	const tick = () => page.evaluate(async () => {
		const input = document.querySelector('select[aria-label="自动刷新"]');
		input.dispatchEvent(new Event('change'));
		await window.refresh();
	});
	const tx = page.locator('tbody tr:first-child .bw-tx');
	const first = page.locator('.bw-host').first();
	const refresh = page.getByRole('button', {name: '立即刷新'});
	const reset = page.getByRole('button', {name: '清零统计'});
	const summary = page.locator('.bw-overview');
	const fits = () => page.evaluate(() => {
		const list = document.querySelector('.bw-list');
		return document.body.scrollWidth <= innerWidth + 1 && list.scrollWidth <= list.clientWidth + 1;
	});
	await first.waitFor();
	await page.waitForFunction(() => document.querySelector('#wrtbwmon link')?.sheet);
	assert.match(await body(), /客厅/);
	assert.match(await body(), /<img src=x>/);
	assert.equal(await page.locator('#view img').count(), 0);
	assert.match(await body(), /合计（3 项）/);
	assert.equal(await tx.innerText(), '—');
	assert.match(await summary.innerText(), /100\.0%/);
	assert.equal(await page.locator('tbody tr:first-child .bw-ppe small').innerText(), '100.0%');
	await first.focus();
	await page.keyboard.press('Enter');
	assert.match(await page.locator('.bw-extra').innerText(), /22:33:44:55:66:77/);
	await page.evaluate(() => {
		sample.ms += 1000;
		sample.hosts[0].ppe_up = '9007199254740994';
		sample.hosts[0].cpu_down = '1135';
	});
	await tick();
	assert.equal(await first.getAttribute('aria-expanded'), 'true');
	assert(await first.evaluate(el => document.activeElement === el));
	assert.equal(await page.locator('.bw-extra dd[title="9007199254740994 B"]').count(), 1);
	await first.click();
	assert.equal(await page.locator('.bw-extra').count(), 0);
	assert.match(await body(), /1 B\/s/);
	assert.match(await body(), /1.00 KiB\/s/);
	await page.evaluate(() => {
		sample.ms += 1000;
		sample.hosts[0].ppe_up = '9007199254740995';
		sample.hosts[0].cpu_down = '2159';
	});
	await tick();
	assert.equal(await summary.locator('svg polyline').count(), 2);
	await page.getByLabel('速率单位').selectOption('b');
	assert.match(await body(), /8 bit\/s/);
	const globalTotals = await summary.innerText();
	await page.getByLabel('地址类型').selectOption('6');
	assert.match(await body(), /合计（1 项）/);
	assert.doesNotMatch(await body(), /192\.168/);
	assert.equal(await summary.innerText(), globalTotals);
	await page.getByLabel('地址类型').selectOption('all');
	for (const query of ['22:33:44', '223344556677', '22-33-44', 'tv', '客厅']) {
		await page.getByLabel('筛选').fill(query);
		assert.match(await body(), /合计（1 项）/);
		assert.match(await first.innerText(), /客厅/);
	}
	await page.getByLabel('筛选').fill('no-match');
	assert.match(await body(), /没有匹配的设备/);
	await page.getByText('清除筛选').click();
	await page.locator('button[data-key=total]').dblclick();
	assert.match(await first.innerText(), /其他/);
	await page.locator('button[data-key=rx]').click();
	for (const width of [1120, 900, 768, 600, 414, 390, 360, 320]) {
		await page.setViewportSize({width, height: 820});
		assert(await fits(), 'overflow at ' + width);
		assert(await page.locator('th.bw-rx').isVisible());
		if (width < 500) {
			assert(!(await page.locator('th.bw-total').isVisible()));
			await page.getByRole('button', {name: '累计', exact: true}).click();
			assert(await page.locator('th.bw-ppe').isVisible());
			assert.equal(await page.locator('th.bw-total').getAttribute('aria-sort'), 'descending');
			await first.click();
			assert(await page.locator('.bw-extra').isVisible());
			assert(await fits(), 'overflow after expanding at ' + width);
			await first.click();
			await page.getByRole('button', {name: '实时', exact: true}).click();
		}
		if (process.env.BW_PREVIEW && width !== 320)
			await page.screenshot({path: process.env.BW_PREVIEW + width + '.png', fullPage: true});
	}
	await page.evaluate(() => {
		sample.session = '6789';
		sample.ms += 3000;
		for (const h of sample.hosts)
			h.ppe_up = h.ppe_down = '0';
	});
	await tick();
	assert.match(await body(), /尚未读到硬件流量/);
	assert.equal(await tx.innerText(), '—');
	assert.equal(await summary.locator('svg').count(), 0);
	await page.evaluate(() => {
		sample.ms += 66000;
		sample.hosts[1].last = 80;
		sample.software = true;
		sample.active = false;
	});
	await tick();
	assert.match(await body(), /软件流量卸载/);
	await page.getByLabel('近 1 分钟活跃').check();
	assert.match(await body(), /合计（1 项）/);
	assert.match(await first.innerText(), /EEFF/);
	await page.getByLabel('自动刷新').selectOption('0');
	const before = await page.evaluate(() => calls.length);
	await tick();
	assert.equal(await page.evaluate(() => calls.length), before);
	await page.evaluate(() => { window.offline = true; });
	await refresh.click();
	assert.match(await body(), /上次成功刷新/);
	assert.match(await first.innerText(), /EEFF/);
	assert(await reset.isDisabled());
	await page.evaluate(() => { window.offline = false; });
	await refresh.click();
	assert.equal(await page.evaluate(() => calls.length), before + 2);
	await reset.click();
	await page.locator('.modal').getByText('取消').click();
	assert.equal(await page.evaluate(() => calls.length), before + 2);
	await reset.click();
	assert.match(await page.locator('.modal').innerText(), /筛选隐藏的记录/);
	await page.locator('.modal').getByText('确认清零').click();
	await page.getByText('等待局域网设备产生转发流量').waitFor();
	assert.deepEqual(await page.evaluate(() => calls.at(-1)), ['remove_db', '6789']);
	await page.getByLabel('自动刷新').selectOption('10');
	await page.evaluate(() => { sample = {enabled: false}; });
	await tick();
	assert.match(await body(), /未启用/);
	await page.evaluate(() => { sample = {error: 'driver'}; });
	await tick();
	assert.match(await body(), /未找到统计接口/);
	await page.goto(trafficURL + '?ro');
	await page.getByText('客厅').waitFor();
	assert.equal(await page.getByText('清零统计').count(), 0);
	await first.click();
	assert.equal(await page.getByText('设置型号和备注').count(), 0);
	await first.click();
	assert.equal(await page.getByLabel('速率单位').inputValue(), 'b');
	assert.equal(await page.getByLabel('自动刷新').inputValue(), '10');
	await page.evaluate(() => { document.documentElement.dataset.darkmode = 'true'; });
	await page.evaluate(() => {
		sample.hosts = Array.from({length: 128}, (_, i) => ({
			...sample.hosts[1], ip: '2001:db8:1111:2222:3333:4444:5555:' + (1000 + i)
		})).concat(sample.hosts[2]);
	});
	await tick();
	assert.equal(await page.locator('.bw-row').count(), 129);
	await first.click();
	assert(await fits(), 'full IPv6 table at 320px');
	await page.setViewportSize({width: 1120, height: 820});
	await checkDevices(page);
	await page.getByRole('link', { name: '统计设置' }).click();
	await page.locator('input[value="br-lan"]').waitFor();
	assert.equal(await page.locator('#tabmenu li.active').innerText(), '统计设置');
	assert.match(await body(), /启用统计/);
	assert.match(await body(), /设备型号和备注/);
	await page.getByText('添加设备').click();
	const modal = page.locator('.modal');
	await modal.locator('.cbi-dropdown').first().waitFor();
	assert.match(await modal.textContent(), /AA:BB:CC:DD:EE:FF/);
	assert.equal(await modal.locator('img').count(), 0);
	const dropdown = modal.locator('.cbi-dropdown').first();
	await dropdown.click();
	await dropdown.locator('ul.dropdown li[data-value="22:33:44:55:66:77"]').click();
	await modal.locator('input[placeholder="例如客厅电视"]').fill('电视盒子');
	await modal.getByText('Save', {exact: true}).click();
	await modal.locator('[data-tooltip*="已有记录"]').waitFor();
	await dropdown.click();
	await dropdown.locator('ul.dropdown li[data-value="AA:BB:CC:DD:EE:FF"]').click();
	assert.equal(await dropdown.locator('li[selected]').first().getAttribute('data-value'), 'AA:BB:CC:DD:EE:FF');
	assert.equal(await modal.locator('[data-tooltip*="已有记录"]').count(), 0);
	await modal.getByText('Save', {exact: true}).click();
	await page.waitForFunction(() => calls.some(call => call[0] === 'add'));
	assert.deepEqual(await page.evaluate(() => calls.find(c => c[0] === 'add')[4]),
		{mac: 'AA:BB:CC:DD:EE:FF', name: '电视盒子'});
	await page.goto(trafficURL);
	await page.locator('button[data-client="mac/22:33:44:55:66:77"]').click();
	await page.getByRole('link', {name: '设置型号和备注'}).click();
	assert.equal(await modal.locator('input[placeholder="例如客厅电视"]').inputValue(), '客厅');
	await modal.locator('input[placeholder="例如 Redmi K70 Pro"]').fill('电视 X1');
	await modal.getByText('Save', {exact: true}).click();
	await page.waitForFunction(() => calls.some(call => call[0] === 'set'));
	assert.deepEqual(await page.evaluate(() => calls.find(c => c[0] === 'set')),
		['set', 'wrtbwmon', 'label', {model: '电视 X1'}]);
	await page.goto(trafficURL);
	await page.locator('button[data-client="mac/AA:BB:CC:DD:EE:FF"]').click();
	await page.getByRole('link', {name: '设置型号和备注'}).click();
	assert.equal(await modal.locator('li[selected]').first().getAttribute('data-value'), 'AA:BB:CC:DD:EE:FF');
	await modal.getByText('Save', {exact: true}).click();
	await modal.locator('[data-tooltip*="请至少填写"]').waitFor();
	await modal.locator('input[placeholder="例如 Redmi K70 Pro"]').fill('iPhone 15');
	await modal.getByText('Save', {exact: true}).click();
	await page.waitForFunction(() => calls.some(call => call[0] === 'add'));
	assert.deepEqual(await page.evaluate(() => calls.find(c => c[0] === 'add')[4]),
		{mac: 'AA:BB:CC:DD:EE:FF', model: 'iPhone 15'});
	await page.locator('#tabmenu').getByText('加速设置').click();
	await page.locator('.cbi-button-apply').waitFor();
	assert.equal(await page.locator('#tabmenu li.active').innerText(), '加速设置');
}

module.exports = { fixture, checkTraffic };
