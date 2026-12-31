// SPDX-License-Identifier: GPL-2.0-only
'use strict';

import { cursor } from 'uci';

let c = cursor(ARGV[0]);
assert(c.load(ARGV[0] + '/wireless'));
let scenario = ARGV[1];
let missing = scenario == 'missing2g' ? '2g' : '5g';
let kept = missing == '2g' ? '5g' : '2g';
let device = 'ac2100_' + missing, name = 'ac2100_ap' + missing;
let other = 'ac2100_' + kept, main = 'ac2100_ap' + kept;
let channel = kept == '2g' ? '11' : '44';
let password = 'Saved-password-2100';

if (scenario == 'flags') {
	if (ARGV[2] == 'prepare') {
		assert(c.set('wireless', device, 'disabled', 'on'));
		assert(c.set('wireless', other, 'disabled', 'no'));
		assert(c.set('wireless', name, 'disabled', 'yes'));
		assert(c.set('wireless', main, 'disabled', 'off'));
		let guest = c.add('wireless', 'wifi-iface');
		for (let k, v in { device, mode: 'ap', disabled: 'on', hidden: 'yes', isolate: 'true',
		                   ieee80211k: 'no', bss_transition: 'off', ssid: 'yes' })
			assert(c.set('wireless', guest, k, v));
		for (let id in ['client', 'other']) {
			assert(c.set('wireless', id, 'wifi-iface'));
			assert(c.set('wireless', id, 'mode', 'sta'));
			assert(c.set('wireless', id, 'device', id == 'client' ? other : 'radio0'));
			assert(c.set('wireless', id, 'disabled', 'yes'));
		}
		assert(c.commit('wireless'));
	}
	else {
		for (let id in [name, device, 'client'])
			assert(c.get('wireless', id, 'disabled') === '1', id);
		for (let id in [main, other])
			assert(c.get('wireless', id, 'disabled') === '0', id);
		assert(c.get('wireless', 'other', 'disabled') === 'yes');
		assert(c.get('wireless', 'client', 'hidden') == null);
		let guest;
		c.foreach('wireless', 'wifi-iface', (v) => { if (v.ssid === 'yes') guest = v; });
		assert(guest.disabled === '1' && guest.hidden === '1' && guest.isolate === '1');
		assert(guest.ieee80211k === '0' && guest.bss_transition === '0');
	}
	exit(0);
}

// 两个完整主网络的布尔值迁移与手工输入越界场景。
let overrides = {
	'true': { bandsteering: 'true' }, yes: { bandsteering: 'yes' }, on: { bandsteering: 'on' },
	'false': { bandsteering: 'false' }, no: { bandsteering: 'no' }, off: { bandsteering: 'off' },
	absent: {}, disabled_ap: {}, invalid_dwell: { steer_dwell: '1' },
	invalid_cooldown: { steer_cooldown: '3601' }, invalid_rssi: { steer_rssi: '-10' },
	reversed: { steer_rssi: '-80' }
};
if (exists(overrides, scenario)) {
	let values = overrides[scenario];
	let expected = index(['true', 'yes', 'on', 'absent'], scenario) >= 0 ? '1' : '0';
	if (ARGV[2] == 'prepare') {
		for (let id in [device, other]) {
			assert(c.set('wireless', id, 'disabled', 'false'));
			assert(c.set('wireless', id, 'bandsteering', expected == '1' ? 'true' : '1'));
		}
		for (let k, v in values)
			assert(c.set('wireless', other, k, v));
		if (scenario == 'absent')
			assert(c.delete('wireless', other, 'bandsteering'));
		if (scenario == 'disabled_ap')
			assert(c.set('wireless', name, 'disabled', 'true'));
		assert(c.set('wireless', device, 'irq_affinity', expected == '1' ? 'yes' : 'off'));
		assert(c.commit('wireless'));
	}
	else {
		for (let id in [device, other]) {
			assert(c.get('wireless', id, 'disabled') === '0', scenario);
			assert(c.get('wireless', id, 'bandsteering') === expected, scenario);
		}
		assert(c.get('wireless', device, 'irq_affinity') === expected, scenario);
		for (let k, v in values)
			if (k != 'bandsteering')
				assert(c.get('wireless', other, k) === v, scenario);
	}
	exit(0);
}

if (scenario == 'legacy') {
	if (ARGV[2] == 'prepare') {
		for (let section in [name, device, main, other])
			assert(c.delete('wireless', section));
		assert(c.set('wireless', 'radio0', 'wifi-device'));
		assert(c.set('wireless', 'radio0', 'type', 'mac80211'));
		assert(c.set('wireless', 'home', 'wifi-iface'));
		for (let k, v in { device: 'radio0', mode: 'ap', network: 'lan', ssid: 'Home', encryption: 'psk2', key: password })
			assert(c.set('wireless', 'home', k, v));
		assert(c.commit('wireless'));
	}
		else {
			assert(c.get('wireless', 'home', 'key') === password);
			let keys = [];
			for (let id in [name, main]) {
				let ap = c.get_all('wireless', id);
				assert(ap.encryption === 'psk2' && match(ap.key, /^[0-9a-f]{24}$/));
				push(keys, ap.key);
			}
			assert(keys[0] === keys[1], '缺失配置的新频段应共享随机密钥');
			assert(c.get('wireless', device, 'disabled') === '1' &&
			       c.get('wireless', other, 'disabled') === '1');
		}
	exit(0);
}

if (ARGV[2] == 'prepare') {
	// 模拟用户已经启用了两个频段并开启过双频引导的旧版厂商配置。
	for (let id in [device, other]) {
		assert(c.set('wireless', id, 'disabled', '0'));
		assert(c.set('wireless', id, 'bandsteering', '1'));
	}
	assert(c.set('wireless', other, 'channel', channel));
	for (let id in [main, name]) {
		assert(c.set('wireless', id, 'encryption', 'psk2'));
		assert(c.set('wireless', id, 'key', password));
		assert(c.set('wireless', id, 'ieee80211w', '2'));
		assert(c.set('wireless', id, 'ssid', 'Home'));
	}
	if (scenario == 'mismatch')
		assert(c.set('wireless', name, 'key', password + '-5g'));
	else if (scenario != 'protected') {
		assert(c.delete('wireless', name));
		if (scenario == 'missing2g' || scenario == 'independent')
			assert(c.delete('wireless', device));
		if (scenario == 'independent')
			assert(c.set('wireless', other, 'bandsteering', '0'));
		if (scenario == 'disabled')
			assert(c.set('wireless', device, 'disabled', '1'));
		assert(c.set('wireless', 'guest', 'wifi-iface'));
		for (let k, v in { device, mode: 'ap', network: 'guest', ssid: 'Guest', encryption: 'none' })
			assert(c.set('wireless', 'guest', k, v));
	}
	assert(c.commit('wireless'));
	exit(0);
}

let radio = c.get_all('wireless', device);
let ap = c.get_all('wireless', name);
let peer = c.get_all('wireless', main);
let steering = scenario == 'missing5g' || scenario == 'protected';
let disabled = scenario == 'missing2g' || scenario == 'independent' || scenario == 'disabled';
assert(c.get('wireless', other, 'channel') == channel);
assert(peer.ssid == 'Home' && peer.ieee80211w == '2');
assert(peer.encryption === 'psk2' && peer.key === password);
assert(radio.band == missing && radio.type == 'mtwifi');
	assert(radio.disabled === (disabled ? '1' : '0'));
assert(radio.bandsteering === (steering ? '1' : '0'));
assert(c.get('wireless', other, 'bandsteering') === radio.bandsteering);
assert(ap.device == device && ap.mode == 'ap' && ap.network == 'lan');
assert(ap.encryption === 'psk2');
if (steering) {
	assert(ap.ssid == peer.ssid && ap.key == peer.key && ap.ieee80211w == '2');
	let first;
	c.foreach('wireless', 'wifi-iface', (vif) => {
		if (!first && vif.device == device)
			first = vif['.name'];
	});
	assert(first == name, '主网络需要排在附加网络之前');
}
else if (scenario == 'mismatch')
	assert(ap.ssid === 'Home' && ap.key === password + '-5g');
else
	assert(ap.ssid === 'AC2100' && match(ap.key, /^[0-9a-f]{24}$/) && ap.key !== peer.key);
if (scenario != 'mismatch' && scenario != 'protected')
	assert(c.get('wireless', 'guest', 'network') == 'guest');
