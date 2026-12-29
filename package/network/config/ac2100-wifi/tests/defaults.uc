// SPDX-License-Identifier: GPL-2.0-only
'use strict';

import { cursor } from 'uci';

let c = cursor(ARGV[0]);
assert(c.load(ARGV[0] + '/wireless'));
let keys = [];
for (let band in ['2g', '5g']) {
	let device = 'ac2100_' + band;
	let radio = c.get_all('wireless', device);
	let ap = c.get_all('wireless', 'ac2100_ap' + band);
	assert(radio && radio['.type'] == 'wifi-device' && radio.type == 'mtwifi', device);
	// 首次启动必须保持无线关闭，并且不能产生无密码网络。
	assert(radio.band == band && radio.disabled === '1', device + ' disabled');
	assert(radio.bandsteering === '0', device + ' bandsteering');
	assert(radio.country == 'CN' && radio.channel == (band == '2g' ? '6' : '36'));
	assert(radio.htmode == (band == '2g' ? 'HT20' : 'VHT80'));
	assert(ap && ap['.type'] == 'wifi-iface' && ap.device == device && ap.mode == 'ap');
	assert(ap.disabled != '1' && ap.hidden != '1' && ap.network == 'lan');
	assert(ap.ssid === 'AC2100' && ap.encryption === 'psk2', band + ' WPA2 默认值');
	assert(match(ap.key, /^[0-9a-f]{24}$/), band + ' 随机密钥');
	push(keys, ap.key);
}
assert(keys[0] === keys[1], '两个频段必须共享首次启动密钥');
