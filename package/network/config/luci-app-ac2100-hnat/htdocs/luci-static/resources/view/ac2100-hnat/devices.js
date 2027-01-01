// SPDX-License-Identifier: Apache-2.0
'use strict';
'require baseclass';
'require validation';

// Private Wi-Fi addresses are valid identifiers on this LAN. Never use a
// multicast address or the all-zero placeholder to combine unrelated clients.
function macAddress(value) {
	const mac = String(value || '').toUpperCase();
	return /^[0-9A-F][02468ACE](:[0-9A-F]{2}){5}$/.test(mac) && mac !== '00:00:00:00:00:00' ? mac : '';
}

function addressKey(ip) {
	return ip.includes(':') ? validation.parseIPv6(ip)?.join(':') || ip : ip;
}

// Use only a model explicitly present in the advertised hostname. A generic
// "iPhone", a random Android name or a MAC prefix cannot identify a model.
function reportedModel(hostname) {
	// Preserve the actual Samsung model code, including the region suffix.
	const code = hostname.match(/^(?:Samsung[-_ ])?(SM-[A-Z]\d{3}[A-Z0-9]{1,3})(?:[._ -]|$)/i);
	if (code)
		return code[1].toUpperCase();

	const label = hostname.trim().split('.')[0].replace(/[-_ ]+/g, ' ');
	const brand = label.match(/^(iPhone|iPad|MacBook|ThinkPad|Pixel|(?:Samsung )?Galaxy|Redmi|Xiaomi|POCO|Mi|OnePlus|HUAWEI|HONOR|OPPO|vivo|realme|小米|红米|华为|荣耀|一加|三星)/i);
	if (!brand)
		return '';
	const rest = label.slice(brand[0].length).trim()
		.replace(/(\d)(Pro|Plus|Ultra|Max|Mini|Lite|Turbo)/i, '$1 $2')
		.replace(/Pro(Max|Plus)/i, 'Pro $1')
		.replace(/^(Note|Mate|Nova|Find|Magic|Pura|Air|Pro)(?=\d)/i, '$1 ');
	if (/^iPhone$/i.test(brand[0]) && !/^(?:\d{1,2}[sce]?|SE|X[SR]?)(?: |$)/i.test(rest))
		return '';
	const series = rest.match(/^(?:(?:Note|Mate|Nova|Find|Magic|Pura|Air|Pro|Z Flip|Z Fold|TV|电视) )?(?:[a-z]{0,2}\d{1,4}[a-z]?|SE|X[SR]?)(?: (?:Pro|Max|Mini|Plus|Ultra|Lite|Turbo|SE|FE|5G|4G|Fold|Flip))*(?= |$)/i);
	return series ? brand[0] + ' ' + series[0] : '';
}

function identities(hints, aliases) {
	const labels = new Map(aliases.map(a => [ macAddress(a.mac), a ]));
	const index = new Map();
	for (const [key, hint] of Object.entries(hints)) {
		const mac = macAddress(key);
		if (!mac)
			continue;
		const config = labels.get(mac);
		const hostname = hint.name || '';
		const alias = config?.name?.trim() || '';
		const manual = config?.model?.trim() || '';
		const model = manual || reportedModel(hostname);
		const client = { mac, model, alias, hostname, manual: !!manual, name: model || alias || hostname };
		for (const ip of [ ...(hint.ipaddrs || []), ...(hint.ip6addrs || []), hint.ipv4, hint.ipv6 ]) {
			if (!ip)
				continue;
			const addr = addressKey(ip);
			// Conflicting leases must not silently transfer a counter to whichever
			// MAC happens to come last in the RPC response.
			index.set(addr, index.has(addr) && index.get(addr)?.mac !== mac ? null : client);
		}
	}
	return index;
}

function totals(rows) {
	const sum = { up: BigInt(0), down: BigInt(0), ppe: BigInt(0), rx: 0, tx: 0 };
	for (const h of rows)
		for (const key of [ 'up', 'down', 'ppe', 'rx', 'tx' ])
			sum[key] = sum[key] == null || h[key] == null ? null : sum[key] + h[key];
	sum.total = sum.up + sum.down;
	return sum;
}

// Compute distinguishing suffixes before filtering, so searching for one
// address doesn't change the label of its device.
function markClients(rows) {
	const clients = new Map(), names = new Map(), suffixes = new Map();
	let unassigned = 0;
	for (const h of rows.values()) {
		if (!h.mac) {
			unassigned++;
			continue;
		}
		if (!clients.has(h.mac)) {
			const key = h.name.toLowerCase();
			names.set(key, (names.get(key) || 0) + 1);
			const digits = h.mac.replace(/:/g, '');
			clients.set(h.mac, digits);
			for (let n = 4; n <= 12; n += 2) {
				const suffix = digits.slice(-n);
				suffixes.set(suffix, (suffixes.get(suffix) || 0) + 1);
			}
		}
	}
	for (const h of rows.values()) {
		if (h.mac) {
			h.duplicate = names.get(h.name.toLowerCase()) > 1;
			const digits = clients.get(h.mac);
			let length = 4;
			while (length < 12 && suffixes.get(digits.slice(-length)) > 1)
				length += 2;
			h.suffix = digits.slice(-length);
		}
	}
	return clients.size + unassigned;
}

// Rates have already been computed per address. A changed set of IPv6
// addresses or a new MAC mapping must not create a spike in the device rate.
function group(rows, byDevice) {
	const buckets = new Map();
	for (const h of rows) {
		const key = byDevice && h.mac ? 'mac/' + h.mac : 'ip/' + h.ip;
		if (!buckets.has(key))
			buckets.set(key, []);
		buckets.get(key).push(h);
	}
	const result = [];
	for (const [key, members] of buckets) {
		const h = members[0];
		const row = { ...h, key, members };
		if (members.length > 1) {
			Object.assign(row, totals(members));
			for (const k of [ 'cpu_up', 'cpu_down', 'ppe_up', 'ppe_down' ])
				row[k] = members.reduce((n, a) => n + BigInt(a[k]), BigInt(0));
			row.first = Math.min(...members.map(a => a.first));
			row.last = Math.max(...members.map(a => a.last));
		}
		result.push(row);
	}
	return result;
}

return baseclass.extend({ macAddress, addressKey, reportedModel, identities, markClients, totals, group });
