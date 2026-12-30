// SPDX-License-Identifier: GPL-2.0-only
'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const { mkdtempSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { resolve } = require('node:path');

const [program, ...args] = process.argv.slice(2);
assert(program, '需要指定 ucode 命令和模块搜索路径');
const dir = mkdtempSync(resolve(tmpdir(), 'ac2100-profile-'));
process.on('exit', () => rmSync(dir, { recursive: true, force: true }));
args.push(resolve(__dirname, '../files/usr/share/ac2100/profile.uc'), dir);

function run(config, vifs, expected, rejection, sections = vifs) {
	// Section names belong to UCI. netifd passes only per-device numeric ids to setup.
	const interfaces = Object.fromEntries(vifs.map(({ id, config, vlans = {}, stas = {} }, i) =>
		[String(id ?? i), { config, vlans, stas }]));
	if (config.bandsteering) {
		const wireless = sections.map(({ section, config: cfg }, i) => [
			"config wifi-iface '" + (section || 'other' + i) + "'",
			" option device 'ac2100_" + config.band + "'",
			...Object.entries(cfg).map(([k, v]) => " option " + k + " '" +
				(Array.isArray(v) ? v.join(' ') : v) + "'")
		].join('\n')).join('\n');
		writeFileSync(resolve(dir, 'wireless'), wireless + '\n', { mode: 0o600 });
	}
	const result = spawnSync(program, args, {
		input: JSON.stringify({ config, interfaces }), encoding: 'utf8'
	});
	if (result.error) throw result.error;
	assert.equal(result.signal, null);
	if (rejection) {
		assert.notEqual(result.status, 0);
		assert(result.stderr.includes(rejection), result.stderr);
		assert.equal(result.stdout, '');
		return;
	}
	assert.equal(result.status, 0, result.stderr);
	assert(result.stdout.startsWith('Default\n'));
	for (const field of expected)
		assert(result.stdout.includes('\n' + field + '\n'), '驱动参数校验失败');
	return result.stdout;
}

const name = randomBytes(6).toString('hex');
const key = randomBytes(16).toString('hex');
const ap = {mode: 'ap', encryption: 'psk2', key, ssid: name, network: ['lan']};
const extra = {config: {mode: 'ap', encryption: 'none', ssid: name + '-2', network: ['guest'], hidden: true, isolate: true}};
const client = {config: {...ap, mode: 'sta', ssid: name + '-3'}};

for (const [band, channel, htmode, streams] of [
	['2g', '6', 'HT40', 2], ['5g', '36', 'VHT80', 4]
]) {
	const config = {band, channel, htmode, country: 'US'};
	const main = {section: 'ac2100_ap' + band, config: {...ap, ieee80211w: 2}};
	const open = {section: main.section, config: {mode: 'ap', ssid: 'AC2100', network: ['lan'], encryption: 'none'}};
	const profile = run({...config, country: 'CN', htmode: band === '2g' ? 'HT20' : 'VHT80', bandsteering: true},
		[open], ['SSID1=AC2100', 'AuthMode=OPEN', 'EncrypType=NONE', 'PMFMFPC=0', 'PMFMFPR=0',
			'BandSteering=1', 'BndStrgBssIdx=1', 'RRMEnable=1', 'WNMEnable=1']);
	assert(!profile.includes('WPAPSK'), '开放网络不能写入无线密码');
	run(config, [main], ['BandSteering=0', 'BndStrgBssIdx=0', 'ApCliEnable=0',
		'BssidNum=1', 'SSID1=' + name, 'WPAPSK1=' + key, 'HT_TxStream=' + streams,
		'RRMEnable=0', 'WNMEnable=0', 'Channel=' + channel, 'HT_BW=1']);
	run({...config, bandsteering: true}, [main, extra, client], [
		'BssidNum=2', 'BandSteering=1', 'BndStrgBssIdx=1;0', 'RRMEnable=1;0', 'WNMEnable=1;0',
		'HT_MCS=33;33',
		...(band === '5g' ? ['HT_GI=1;1', 'HT_AMSDU=1;1', 'VHT_SGI=1;1', 'VHT_LDPC=1;1'] : ['HT_GI=1']),
		'SSID2=' + extra.config.ssid, 'AuthMode=WPA2PSK;OPEN', 'EncrypType=AES;NONE',
		'PMFMFPC=1;0', 'PMFMFPR=1;0', 'HideSSID=0;1', 'NoForwarding=0;1',
		...(band === '5g' ? ['NoForwardingMBCast=0;1'] : []),
		'ApCliEnable=1', 'ApCliSsid=' + client.config.ssid, 'ApCliWPAPSK=' + key]);
	run(config, [main, client, client], [], 'Only one station');
	run(config, [{...main, vlans: {guest: {}}}], [], 'dynamic VLANs');
	run(config, [client], [], 'one to eight access points');
	run(config, Array(9).fill(main), [], 'one to eight access points');
	run({...config, bandsteering: true}, [extra, main], [], 'main access point first');
	const steering = {...config, bandsteering: true};
	for (const value of ['1', 'yes', 'true', 'on'])
		run({...config, bandsteering: value}, [main], ['BandSteering=1', 'BndStrgBssIdx=1']);
	for (const value of ['0', 'no', 'false', 'off'])
		run({...config, bandsteering: value}, [main], ['BandSteering=0', 'BndStrgBssIdx=0']);
	const disabled = {config: {...extra.config, disabled: '1'}};
	run(steering, [client, main, extra], ['SSID1=' + name, 'BndStrgBssIdx=1;0'],
		null, [disabled, client, main, extra]);
	// A temporarily down network leaves a hole in netifd's per-radio interface ids.
	run(steering, [{...main, id: 1}], ['BndStrgBssIdx=1'], null, [client, main]);
	run(steering, [{...extra, id: 1}], [], 'main access point first', [main, extra]);
	run(steering, [{config: main.config}, main], [], 'main access point first');
	run(steering, [extra], [], 'main access point first', [main]);
	run(steering, [main], [], 'main access point first', [{...main, config: {...main.config, network: ['guest']}}]);
	run(steering, [main], [], 'main access point first', [{...main, config: {...main.config, disabled: '1'}}]);
	run(steering, [main], [], 'main access point first', [{...main, section: 'ac2100_ap' + (band === '2g' ? '5g' : '2g')}]);
	run({...config, channel: channel + 'x'}, [main], [], 'Invalid channel number');
	run(config, [{config: {...ap, key: key + '\nChannel=1'}}], [], 'Invalid WPA2 key');
	run(config, [{config: {...ap, ssid: name + '\0'}}], [], 'SSID must contain');
	run(config, [{config: {...ap, ssid: '频'.repeat(11)}}], [], 'SSID must contain');
	run(config, [{config: {...ap, key: ''}}], [], 'Invalid WPA2 key');
	run({...config, country: ''}, [main], [], 'two-letter country code');
}

const upper = {country: 'US', band: '5g', channel: '165', htmode: 'VHT20'};
run(upper, [extra], ['CountryRegionABand=4', 'HT_BW=0', 'VHT_BW=0']);
run({...upper, channel: '36', htmode: 'VHT80'}, [extra], ['CountryRegionABand=6', 'VHT_BW=1']);
run({...upper, htmode: 'VHT80'}, [extra], [], 'Channel 165');
run({...upper, channel: '100'}, [extra], [], 'non-DFS');
run({...upper, country: 'DE'}, [extra], [], 'Upper channel group');
