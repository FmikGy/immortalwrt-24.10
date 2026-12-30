// SPDX-License-Identifier: GPL-2.0-only
'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const { resolve } = require('node:path');

const [program, ...args] = process.argv.slice(2);
assert(program, '需要指定 ucode 命令和模块搜索路径');
args.push(resolve(__dirname, '../files/usr/share/ac2100/reload.uc'));

const ssid = randomBytes(8).toString('hex');
const key = randomBytes(16).toString('hex');

function update(config, vifs, state) {
	const interfaces = Object.fromEntries(vifs.map((v, i) => [String(i), v]));
	const result = spawnSync(program, args, {
		input: JSON.stringify({ config, interfaces, data: { ac2100_state: state } }),
		encoding: 'utf8'
	});
	if (result.error) throw result.error;
	assert.equal(result.status, 0, result.stderr);
	assert(!result.stdout.includes(key) && !result.stdout.includes(ssid));
	return JSON.parse(result.stdout);
}

for (const band of ['2g', '5g']) {
	const five = band === '5g';
	const config = { band, channel: five ? '36' : '6', country: 'CN',
		htmode: five ? 'VHT80' : 'HT20', bandsteering: true };
	const ap = { mode: 'ap', ssid, key, encryption: 'psk2', network: ['lan'] };
	const main = { bridge: 'br-lan', 'bridge-ifname': 'br-lan', config: ap, vlans: {}, stas: {} };
	const open = { ...main, config: { mode: 'ap', ssid, encryption: 'none', network: ['lan'] } };
	const fresh = update(config, [open]);
	assert.equal(update(config, [open], fresh.state).live, true);
	const secured = update(config, [main], fresh.state);
	assert.equal(secured.live, false);
	assert.equal(update(config, [open], secured.state).live, false);
	const client = { config: { ...ap, mode: 'sta', network: ['wan'] }, vlans: {}, stas: {} };
	const extra = { ...main, config: { ...ap, ssid: ssid + '-2' } };
	const vifs = [main, client, extra];
	const initial = update(config, vifs);
	assert.equal(initial.live, false);
	assert.deepEqual(initial.commands, []);
	const state = initial.state;
	const unchanged = { live: true, commands: [], state };
	assert.deepEqual(update(config, vifs, state), unchanged);
	for (const value of ['1', 'yes', 'true', 'on'])
		assert.deepEqual(update({ ...config, bandsteering: value }, vifs, state), unchanged);
	for (const value of ['0', 'no', 'false', 'off'])
		assert.equal(update({ ...config, bandsteering: value }, vifs, state).live, false);
	assert.deepEqual(update({ ...config, steer_rssi: five ? -76 : -59, steer_dwell: 12,
		steer_cooldown: 120 }, vifs, state), unchanged);

	// 初次 setup 后 netifd 会附加每个接口的运行状态，包括 STA。
	const names = five ? ['rai0', 'apclii0', 'rai1'] : ['ra0', 'apcli0', 'ra1'];
	const running = vifs.map((v, i) => ({ ...v, data: { ifname: names[i] } }));
	assert.deepEqual(update(config, running, state), unchanged);
	if (five)
		assert.deepEqual(update({ ...config, irq_affinity: true }, running, state), unchanged);
	const isolated = [running[0], running[1], { ...running[2], config: { ...extra.config, isolate: true } }];
	const changed = update(config, isolated, state);
	assert.equal(changed.live, true);
	const expected = value => five ? [
		{ name: 'rai1', setting: 'NoForwarding=' + value },
		{ name: 'rai1', setting: 'NoForwardingMBCast=' + value }
	] : [{ name: 'ra1', setting: 'NoForwarding=' + value }];
	assert.deepEqual(changed.commands, expected(1));
	assert.deepEqual(update(config, isolated, changed.state).commands, []);
	assert.deepEqual(update(config, vifs, changed.state).commands, expected(0));

	const rrm = update(config, [main, client, { ...extra, config: { ...extra.config, ieee80211k: true } }], state);
	assert.equal(rrm.live, five);
	assert.deepEqual(rrm.commands, five ? [{ name: 'rai1', setting: 'RrmEnable=1' }] : []);
	for (const [radio, ifaces] of [
		[{ ...config, channel: five ? '44' : '11' }, isolated],
		[{ ...config, bandsteering: false }, vifs],
		[config, [main, client]],
		[config, [main, extra, client]],
		[config, [main, client, { ...extra, bridge: 'br-guest' }]],
		[config, [main, client, { ...extra, 'bridge-ifname': 'br-guest' }]],
		[config, [main, client, { ...extra, vlans: { '0': { config: { vid: 10 } } } }]],
		[config, [main, client, { ...extra, config: { ...extra.config, network: ['guest'] } }]],
		[config, [main, client, { ...extra, config: { ...extra.config, key: key + '1' } }]]
	]) {
		const result = update(radio, ifaces, state);
		assert.equal(result.live, false);
		assert.deepEqual(result.commands, []);
	}
}
