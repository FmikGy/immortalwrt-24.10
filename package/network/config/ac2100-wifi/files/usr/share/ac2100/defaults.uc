// SPDX-License-Identifier: GPL-2.0-only
'use strict';

import { readfile } from 'fs';
import { cursor } from 'uci';

let c = cursor(ARGV[0]);
assert(c.load(ARGV[0] + '/wireless'), 'Cannot load wireless configuration');

function enabled(value) {
	return index(['1', 'on', 'true', 'yes'], value) >= 0;
}

function in_range(radio, option, min, max) {
	let value = radio[option];
	if (value == null || value === '')
		return true;
	if (type(value) == 'string' && match(value, /^-?[0-9]+$/) &&
	    int(value, 10) >= min && int(value, 10) <= max)
		return true;
	warn(sprintf('Disabling steering, %s.%s must be an integer in %d..%d\n',
	             radio['.name'], option, min, max));
	return false;
}

function blank(section, fields) {
	for (let k, v in section)
		if (substr(k, 0, 1) != '.' && fields[k] !== v)
			return false;
	return true;
}

function read_band(band, channel, htmode) {
	let device = 'ac2100_' + band;
	let name = 'ac2100_ap' + band;
	let radio = c.get_all('wireless', device) || {};
	let ap = c.get_all('wireless', name) || {};
	assert(!radio['.type'] || radio['.type'] == 'wifi-device', device);
	assert(!ap['.type'] || ap['.type'] == 'wifi-iface', name);
	let missing = blank(ap, { device, mode: 'ap' });
	let fresh = missing && blank(radio, { type: 'mtwifi', band, disabled: '1' });
	return { device, name, radio, ap, missing, fresh, band, channel, htmode };
}

let changed = false;
function configure(name, type, section, fields) {
	if (!section['.type']) {
		assert(c.set('wireless', name, type), name);
		section['.type'] = type;
	}
	for (let k, v in fields)
		if (section[k] !== v) {
			assert(c.set('wireless', name, k, v), name + '.' + k);
			section[k] = v;
			changed = true;
		}
}

let low = read_band('2g', '6', 'HT20');
let high = read_band('5g', '36', 'VHT80');
let shared = ['ssid', 'network', 'encryption', 'key', 'ieee80211w'];
let defaults = { network: 'lan', ssid: 'AC2100', encryption: 'psk2' };
// 只允许未设置的频段继承另一频段的开关，显式关闭优先。
let lo = low.radio.bandsteering, hi = high.radio.bandsteering;
let steering = (enabled(lo) || enabled(hi)) &&
	(lo == null || enabled(lo)) && (hi == null || enabled(hi));
if (steering) {
	steering = in_range(low.radio, 'steer_rssi', -100, -20) &&
		in_range(high.radio, 'steer_rssi', -105, -25) &&
		in_range(low.radio, 'steer_dwell', 2, 300) &&
		in_range(low.radio, 'steer_cooldown', 20, 3600);
	if (steering && int(low.radio.steer_rssi || '-58', 10) <= int(high.radio.steer_rssi || '-74', 10)) {
		warn('Disabling steering, ac2100_2g.steer_rssi must be greater than ac2100_5g.steer_rssi\n');
		steering = false;
	}
}
if (high.radio.irq_affinity != null)
	configure(high.device, 'wifi-device', high.radio, { irq_affinity: enabled(high.radio.irq_affinity) ? '1' : '0' });

// 仅在原配置要求双频引导时，向缺失的主网络共享已有的 WPA2 设置。
for (let b in [low, high]) {
	if (enabled(b.radio.disabled) && !b.fresh || enabled(b.ap.disabled))
		steering = false;
}
for (let b in [low, high]) {
	let radio = b.radio, ap = b.ap;
	let peer = b == low ? high : low;
	configure(b.device, 'wifi-device', radio, {
		type: radio.type || 'mtwifi', band: radio.band || b.band, country: radio.country || 'CN',
		channel: radio.channel || b.channel, htmode: radio.htmode || b.htmode,
		disabled: b.fresh || enabled(radio.disabled) ? '1' : '0'
	});
	if (radio.disabled == '1')
		steering = false;

	let primary = { device: ap.device || b.device, mode: ap.mode || 'ap' };
	if (b.missing) {
		if (steering && !peer.missing &&
		    peer.ap.ssid && peer.ap.network && peer.ap.encryption == 'psk2' && peer.ap.key) {
			for (let field in shared)
				if (peer.ap[field] != null)
					primary[field] = peer.ap[field];
		}
		else {
			if (!defaults.key) {
				let entropy = readfile('/dev/urandom', 12);
				assert(length(entropy) == 12, 'Cannot generate wireless key');
				defaults.encryption = 'psk2';
				defaults.key = hexenc(entropy);
			}
			primary = { ...primary, ...defaults };
		}
	}
	configure(b.name, 'wifi-iface', ap, primary);
	if (radio.type != 'mtwifi' || radio.band != b.band || ap.mode != 'ap' || ap.device != b.device ||
	    !ap.ssid || !ap.network || !(ap.encryption == 'none' || (ap.encryption == 'psk2' && ap.key)))
		steering = false;
}

// 同时迁移主网络、附加网络和客户端，保留未设置的字段和其他驱动的配置。
let devices = map(filter([low, high], (b) => b.radio.type == 'mtwifi'), (b) => b.device);
c.foreach('wireless', 'wifi-iface', (vif) => {
	let targets = type(vif.device) == 'array' ? vif.device : [vif.device];
	for (let device in targets)
		if (index(devices, device) < 0)
			return;
	let fields = {};
	for (let key in ['disabled', 'hidden', 'isolate', 'ieee80211k', 'bss_transition']) {
		let v = vif[key];
		if (index(['true', 'yes', 'on', 'false', 'no', 'off'], v) >= 0)
			fields[key] = enabled(v) ? '1' : '0';
	}
	configure(vif['.name'], 'wifi-iface', vif, fields);
});

for (let field in shared) {
	let empty = field == 'ieee80211w' ? '0' : '';
	if (sprintf('%J', low.ap[field] || empty) != sprintf('%J', high.ap[field] || empty))
		steering = false;
}

for (let b in [low, high]) {
	configure(b.device, 'wifi-device', b.radio, { bandsteering: steering ? '1' : '0' });
	if (!steering)
		continue;
	// netifd 按配置顺序分配接口，双频引导要求主网络使用 ra0 或 rai0。
	let first;
	c.foreach('wireless', 'wifi-iface', (vif) => {
		if (!first && vif.device == b.device && vif.mode == 'ap' && !enabled(vif.disabled))
			first = vif;
	});
	if (first['.name'] != b.name) {
		assert(c.reorder('wireless', b.name, first['.index']), b.name);
		changed = true;
	}
}
if (changed)
	assert(c.commit('wireless'), 'Cannot commit wireless configuration');
