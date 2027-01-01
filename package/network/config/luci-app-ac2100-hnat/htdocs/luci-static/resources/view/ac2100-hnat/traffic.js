// SPDX-License-Identifier: Apache-2.0
// Adapted from luci-app-wrtbwmon 2.0.13 for the AC2100 kernel collector.
'use strict';
'require dom';
'require poll';
'require rpc';
'require session';
'require uci';
'require ui';
'require view';
'require view.ac2100-hnat.devices as devices';

const getStats = rpc.declare({ object: 'luci.wrtbwmon', method: 'get_db_raw', raise: true });
const getHints = rpc.declare({ object: 'luci-rpc', method: 'getHostHints', raise: true });
const clearStats = rpc.declare({
	object: 'luci.wrtbwmon', method: 'remove_db', params: [ 'session' ], raise: true, nobatch: true
});
const errors = {
	driver: _('未找到统计接口，请检查 mtkhnat 驱动版本及 debugfs 挂载状态。'),
	invalid: _('统计数据格式不匹配，请检查驱动和插件版本。'),
	service: _('统计配置尚未生效，请检查设备名和 wrtbwmon 服务。'),
	stale: _('统计已在其他位置重置，请刷新后重试。'),
	reset: _('无法清零，请检查统计服务状态。'),
	rpc: _('无法读取统计，请检查 rpcd 服务。')
};

function format(value, bits) {
	if (value == null)
		return '—';
	const units = bits ? [ 'bit', 'kbit', 'Mbit', 'Gbit', 'Tbit', 'Pbit' ] : [ 'B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB' ];
	const base = bits ? 1000 : 1024;
	let n = Number(value) * (bits ? 8 : 1), i = 0;
	while (n >= base && i < units.length - 1) {
		n /= base;
		i++;
	}
	return n.toFixed(i && n < 100 ? 2 : 0) + ' ' + units[i];
}

function elapsed(seconds) {
	if (seconds < 60)
		return _('刚刚');
	if (seconds < 3600)
		return _('%d 分钟前').format(Math.floor(seconds / 60));
	if (seconds < 86400)
		return _('%d 小时前').format(Math.floor(seconds / 3600));
	return _('%d 天前').format(Math.floor(seconds / 86400));
}

function clients(hints) {
	return devices.identities(hints, uci.sections('wrtbwmon', 'alias'));
}

function labels(h, byDevice) {
	if (h.ip === 'other')
		return [ _('其他'), _('合并统计') ];
	if (!byDevice)
		return [ h.ip, [ h.name, h.model && h.alias !== h.name && h.alias ].filter(Boolean).join(' · ') || h.mac ];
	if (!h.mac)
		return [ h.conflict ? _('地址归属不明') : _('未识别设备'), h.ip ];
	const note = h.alias && h.alias !== h.name ? h.alias : '';
	const tail = _('尾号 %s').format(h.suffix);
	const subtitle = note && h.duplicate ? h.suffix + ' · ' + note : note || tail;
	return [ h.name || _('未命名设备'), subtitle ];
}

// Subtract before converting to Number so a byte still counts above 2^53.
function rates(data, previous, names) {
	const ms = data.session === previous?.session ? data.ms - previous.ms : 0;
	const result = new Map();
	for (const h of data.hosts) {
		const old = previous?.rows.get(h.ip);
		const rate = (n, before) => ms > 0 && n >= before
			? Number(n - before) * 1000 / ms : null;
		const up = BigInt(h.cpu_up) + BigInt(h.ppe_up);
		const down = BigInt(h.cpu_down) + BigInt(h.ppe_down);
		const ppe = BigInt(h.ppe_up) + BigInt(h.ppe_down);
		const hint = names.get(devices.addressKey(h.ip));
		result.set(h.ip, {
			...h, name: '', mac: '', ...hint, conflict: hint === null, up, down, ppe, total: up + down,
			rx: rate(down, old?.down ?? BigInt(0)), tx: rate(up, old?.up ?? BigInt(0))
		});
	}
	return result;
}

const columns = {
	name: _('设备型号'), ip: _('IP 地址'), rx: _('下载速率'), tx: _('上传速率'),
	down: _('累计下载'), up: _('累计上传'), total: _('总流量'), ppe: _('硬件转发'), last: _('最近活动')
};

function share(h) {
	return h.total ? (100 * Number(h.ppe) / Number(h.total)).toFixed(1) + '%' : '—';
}

function select(label, items, onchange, initial) {
	const el = E('select', { 'class': 'cbi-input-select', 'aria-label': label, title: label, change: onchange },
		items.map(([value, text]) => E('option', { value }, text)));
	if (items.some(([value]) => value === initial))
		el.value = initial;
	return el;
}

function button(label, action, cls, attrs) {
	return E('button', { type: 'button', 'class': cls || '', click: action, ...attrs }, label);
}

function text(value) {
	return document.createTextNode(String(value));
}

// Samples use kernel uptime, not the browser's clock. Draw only the time
// actually covered by the snapshots, without inventing earlier points.
function trend(history, key, bits) {
	const peak = Math.max(0, ...history.map(p => p[key]));
	if (history.length < 2 || !peak)
		return null;
	const end = history[history.length - 1].ms;
	const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
	const line = document.createElementNS(svg.namespaceURI, 'polyline');
	svg.setAttribute('viewBox', '0 0 72 28');
	svg.setAttribute('aria-hidden', 'true');
	line.setAttribute('points', history.map(p =>
		(71 - 70 * (end - p.ms) / 60000) + ',' + (26 - 24 * p[key] / peak)).join(' '));
	svg.appendChild(line);
	return E('span', { 'class': 'bw-trend', title: _('最近 60 秒内的采样峰值 %s/s').format(format(peak, bits)) }, [ svg ]);
}

function overview(sum, history, bits) {
	function item(key, title, extra) {
		const speed = key === 'rx' || key === 'tx';
		const [n, unit] = format(sum[key], speed && bits).split(' ');
		return E('div', { 'class': 'bw-metric bw-' + key }, [
			E('div', { 'class': 'bw-caption' }, [ title, ...(extra ? [ extra ] : []) ]),
			E('div', { 'class': 'bw-value' }, [
				E('strong', {}, n), unit ? E('span', {}, unit + (speed ? '/s' : '')) : '',
				speed ? trend(history, key, bits) || '' : ''
			])
		]);
	}
	return [
		item('rx', _('下载速率')), item('tx', _('上传速率')), item('total', _('累计流量')),
		item('ppe', _('硬件转发'), E('span', { title: _('硬件转发占累计流量的比例') }, share(sum)))
	];
}

function hostInfo(h, age, bits) {
	const field = (label, value, title) => E('div', {}, [
		E('dt', {}, label), E('dd', { title: title || '' }, text(value || '—'))
	]);
	const amount = (label, value) => field(label, format(value), value + ' B');
	const other = h.ip === 'other';
	const groups = a => a.group ? _('上行 %d，下行 %d').format(a.group, a.group + 1) : _('无独立计数组');
	const many = h.members.length > 1;
	const rate = value => value == null ? '—' : format(value, bits) + '/s';
	return E('tr', { 'class': 'bw-extra' }, [
		E('td', { colspan: 8 }, [
			other ? E('p', {}, _('超出计数容量的流量合并在此，无法再分配给单个地址。')) : '',
			h.conflict ? E('p', {}, _('有多个 MAC 对应此地址，流量已单独列出。')) : '',
			...(h.mac ? [ E('div', { 'class': 'bw-ident' }, [
				E('span', {}, text([
					h.manual ? _('手动设置的型号') : h.model ? _('型号来自主机名') : _('未获取型号'),
					many ? _('%d 个地址').format(h.members.length) : ''
				].filter(Boolean).join(' · '))),
				...(L.hasViewPermission() ? [ E('a', {
					href: L.url('admin/network/ac2100-hnat/config') + '#device-' + h.mac, 'data-client': h.key
				}, _('设置型号和备注')) ] : [])
			]) ] : []),
			E('dl', {}, [
				...(h.mac ? [
					field(_('设备型号'), h.model), field(_('备注'), h.alias),
					field(_('主机名'), h.hostname), field(_('MAC 地址'), h.mac)
				] : []),
				amount(_('累计下载'), h.down), amount(_('累计上传'), h.up),
				field(_('首次活动'), age(h.first)), field(_('最近活动'), age(h.last)),
				amount(_('硬件下载'), h.ppe_down), amount(_('硬件上传'), h.ppe_up),
				amount(_('CPU 下载'), h.cpu_down), amount(_('CPU 上传'), h.cpu_up)
			]),
			...(other ? [] : h.members.map(a => E('dl', { 'class': 'bw-address' }, [
				field(_('IP 地址'), a.ip), field(_('硬件计数组'), groups(a)),
				...(many ? [
					amount(_('累计下载'), a.down), amount(_('累计上传'), a.up),
					amount(_('硬件下载'), a.ppe_down), amount(_('硬件上传'), a.ppe_up)
				] : []),
				field(_('下载速率'), rate(a.rx)), field(_('上传速率'), rate(a.tx))
			])))
		])
	]);
}

return view.extend({
	handleSave: null,
	handleSaveApply: null,
	handleReset: null,

	load: function() {
		return Promise.all([
			L.resolveDefault(getStats(), { error: 'rpc' }),
			L.resolveDefault(getHints(), {}), uci.load('wrtbwmon')
		]);
	},

	render: function([data, hints]) {
		const prefs = session.getLocalData('wrtbwmon') || {};
		const open = new Set(), history = [];
		let snapshot, names = clients(hints), hintsDue = Date.now() + 30000;
		let busy = false, confirming = false, stale = false, next;
		let sort = Object.keys(columns).includes(prefs.sort) ? prefs.sort : 'rx';
		let descending = prefs.descending !== false;
		const state = E('div', { 'class': 'bw-state' });
		const stamp = E('span', { 'class': 'bw-stamp' });
		const notice = E('div', { role: 'status' });
		const summary = E('div', { 'class': 'bw-overview', 'aria-label': _('全部地址合计') });
		const interval = select(_('自动刷新'), [
			[ '5', _('5 秒刷新') ], [ '3', _('3 秒刷新') ], [ '10', _('10 秒刷新') ],
			[ '30', _('30 秒刷新') ], [ '0', _('暂停刷新') ]
		], () => { next = 0; remember(); }, prefs.interval);
		const manual = button([ E('span', { 'aria-hidden': 'true' }, '↻'), E('span', {}, _('刷新')) ],
			() => refresh('manual'), 'cbi-button bw-refresh', { 'aria-label': _('立即刷新'), title: _('立即刷新') });
		const grouping = select(_('显示方式'), [
			[ 'device', _('按设备') ], [ 'ip', _('按 IP') ]
		], () => {
			if (sort === 'name' || sort === 'ip')
				sort = grouping.value === 'device' ? 'name' : 'ip';
			open.clear();
			remember();
			draw();
		}, prefs.grouping);
		if (sort === 'name' || sort === 'ip')
			sort = grouping.value === 'device' ? 'name' : 'ip';
		const filter = E('input', { 'class': 'cbi-input-text', type: 'search', autocomplete: 'off',
			placeholder: _('搜索设备'), title: _('型号、备注、主机名、IP 或 MAC'), 'aria-label': _('筛选'), input: draw });
		const family = select(_('地址类型'), [
			[ 'all', _('全部地址') ], [ '4', 'IPv4' ], [ '6', 'IPv6' ]
		], draw);
		const active = E('input', { type: 'checkbox', change: draw });
		const unit = select(_('速率单位'), [ [ 'B', 'B/s' ], [ 'b', 'bit/s' ] ], () => {
			remember();
			paintSummary();
			draw();
		}, prefs.unit);
		const matchCount = E('span');
		const undo = button(_('清除筛选'), () => {
			filter.value = '';
			family.value = 'all';
			active.checked = false;
			draw();
			filter.focus();
		}, 'bw-link');
		const reset = button(_('清零统计'), confirmReset, 'bw-link bw-clear');
		const live = button(_('实时'), () => switchMode(false, true));
		const cumulative = button(_('累计'), () => switchMode(true, true));
		const body = E('tbody'), foot = E('tfoot');
		const headings = {};
		const head = key => headings[key] = button(columns[key], () => orderBy(key), 'bw-sort', { 'data-key': key });
		const table = E('table', { 'class': 'bw-table' }, [
			E('thead', {}, [ E('tr', {}, [
				E('th', { scope: 'col', 'class': 'bw-client' }, [ head('name'), head('ip') ]),
				...Object.keys(columns).slice(2).map(k => E('th', { scope: 'col', 'class': 'bw-' + k }, [ head(k) ]))
			]) ]), body, foot
		]);
		const panel = E('div', {}, [
			summary,
			E('div', { 'class': 'bw-filters' }, [
				grouping, E('div', { 'class': 'bw-search' }, [ filter ]), family,
				E('label', {}, [ active, _('近 1 分钟活跃') ]),
				E('span', { 'class': 'bw-spacer' }), unit,
				E('div', { 'class': 'bw-switch', role: 'group', 'aria-label': _('显示内容') }, [ live, cumulative ])
			]),
			E('div', { 'class': 'bw-results' }, [ matchCount, undo ]),
			E('div', { 'class': 'bw-list' }, [ table ]),
			E('div', { 'class': 'bw-bottom' }, [
				E('details', {}, [
					E('summary', {}, _('统计说明')),
					E('p', {}, _('型号取自手动设置或主机名。点开设备可以补全型号和备注。尾号取自 MAC，用来区分同款设备。')),
					E('p', {}, _('按设备显示时，当前对应同一 MAC 的地址合并统计。地址重新分配后，历史流量仍跟随 IP。切换到“按 IP”可逐个查看。')),
					E('p', {}, _('顶部汇总全部地址，表尾只合计当前列表。横条表示本行占列表同方向速率的比例。')),
					E('p', {}, _('硬件转发已计入总流量。超出容量的部分归入“其他”，仅在全部地址中显示。硬件活动时间以读取计数的时间为准。')),
					E('p', {}, _('数据保存在内存中。重启、停用统计或更换局域网设备会清零。'))
				]),
				...(L.hasViewPermission() ? [ reset ] : [])
			])
		]);

		function remember() {
			session.setLocalData('wrtbwmon', { grouping: grouping.value, unit: unit.value, interval: interval.value, sort, descending });
		}

		function switchMode(showTotals, user) {
			table.classList.toggle('bw-cumulative', showTotals);
			live.setAttribute('aria-pressed', String(!showTotals));
			cumulative.setAttribute('aria-pressed', String(showTotals));
			if (user && sort !== 'ip' && sort !== 'name' && !headings[sort].offsetWidth)
				orderBy(showTotals ? 'total' : 'rx');
		}

		function orderBy(key) {
			descending = key === sort ? !descending : key !== 'name' && key !== 'ip';
			sort = key;
			remember();
			draw();
		}

		function paintSummary() {
			if (snapshot)
				dom.content(summary, overview(snapshot.sum, history, unit.value === 'b'));
		}

		function draw() {
			if (!snapshot)
				return;
			const age = t => elapsed(Math.max(0, snapshot.ms / 1000 - t));
			const byDevice = grouping.value === 'device';
			table.setAttribute('aria-label', byDevice ? _('按设备统计流量') : _('按 IP 统计流量'));
			headings.name.hidden = !byDevice;
			headings.ip.hidden = byDevice;
			const query = filter.value.trim().toLowerCase();
			const macQuery = query.replace(/[:-]/g, '');
			const all = Array.from(snapshot.rows.values());
			const candidates = family.value === 'all' ? all : all.filter(h =>
				h.ip !== 'other' && (h.ip.includes(':') ? '6' : '4') === family.value);
			const visible = devices.group(candidates, byDevice).filter(h => {
				if (active.checked && snapshot.ms / 1000 - h.last > 60)
					return false;
				if (macQuery.length >= 4 && h.mac.replace(/:/g, '').toLowerCase().includes(macQuery))
					return true;
				return !query || [ ...labels(h, byDevice), h.mac, h.name, h.alias, h.hostname, ...h.members.map(a => a.ip) ]
					.some(v => v && v.toLowerCase().includes(query));
			});
			const filtered = query || family.value !== 'all' || active.checked;
			undo.parentElement.hidden = !filtered;
			matchCount.textContent = _('显示 %d / %d 项，顶部仍为全部地址合计').format(visible.length,
				byDevice ? snapshot.devices : snapshot.rows.size);
			visible.sort((a, b) => {
				const x = a[sort], y = b[sort];
				const cmp = typeof x === 'string' ? x.localeCompare(y, undefined, { numeric: true }) :
					x == null || y == null ? 0 : x < y ? -1 : x > y ? 1 : 0;
				if ((x == null) !== (y == null))
					return x == null ? 1 : -1;
				return (descending ? -cmp : cmp) || (a.total < b.total ? 1 : a.total > b.total ? -1 : 0);
			});

			for (const [key, btn] of Object.entries(headings)) {
				btn.classList.toggle('bw-selected', key === sort);
				btn.parentElement.removeAttribute('aria-sort');
			}
			headings[sort].parentElement.setAttribute('aria-sort', descending ? 'descending' : 'ascending');
			const sum = devices.totals(visible);
			const bits = unit.value === 'b';
			const bytes = (key, h) => {
				const cell = E('td', { 'class': 'bw-' + key, title: h[key] + ' B' }, format(h[key]));
				if (key === 'ppe' && h.ppe && h !== sum && h.ip !== 'other')
					cell.appendChild(E('small', { title: _('占本行累计流量的比例') }, share(h)));
				return cell;
			};
			const speed = (key, h) => {
				const n = h[key], ratio = n && sum[key] ? n * 100 / sum[key] : 0;
				const label = n == null ? '—' : format(n, bits) + '/s';
				return E('td', { 'class': 'bw-' + key,
					title: h === sum || !ratio ? '' : _('占列表%s的 %s%%').format(columns[key], ratio.toFixed(1)) }, [
					label, ...(h !== sum && ratio ? [ E('i', { 'aria-hidden': 'true',
						style: 'width:calc((100% - 16px) * ' + ratio / 100 + ')' }) ] : [])
				]);
			};
			const values = h => [ speed('rx', h), speed('tx', h), bytes('down', h), bytes('up', h),
				bytes('total', h), bytes('ppe', h), E('td', { 'class': 'bw-last' }, h === sum ? '' : age(h.last)) ];
			const focus = body.contains(document.activeElement) ? document.activeElement : null;
			const rows = [];
			for (const h of visible) {
				const [name, subtitle] = labels(h, byDevice);
				const toggle = button([
					E('span', {}, text(name)), ...(subtitle ? [ E('small', {}, text(subtitle)) ] : [])
				], null, 'bw-host', {
					'data-client': h.key, 'aria-expanded': String(open.has(h.key)),
					'aria-label': _('%s 的流量明细').format([ name, subtitle ].filter(Boolean).join(' ')),
					title: [ name, subtitle, h.mac ].filter(Boolean).filter((v, i, a) => a.indexOf(v) === i).join(' · ')
				});
				const tr = E('tr', { 'class': 'bw-row', click: () => {
					if (!window.getSelection().isCollapsed)
						return;
					const expanded = !open.has(h.key);
					if (expanded) {
						open.add(h.key);
						tr.after(hostInfo(h, age, bits));
					} else {
						open.delete(h.key);
						tr.nextElementSibling.remove();
					}
					toggle.setAttribute('aria-expanded', String(expanded));
				} }, [ E('td', { 'class': 'bw-client' }, [ toggle ]), ...values(h) ]);
				rows.push(tr);
				if (open.has(h.key))
					rows.push(hostInfo(h, age, bits));
			}
			if (!rows.length)
				rows.push(E('tr', {}, [ E('td', { 'class': 'bw-empty', colspan: 8 },
					snapshot.rows.size ? (byDevice ? _('没有匹配的设备') : _('没有匹配的地址')) : _('等待局域网设备产生转发流量')) ]));
			dom.content(body, rows);
			dom.content(foot, visible.length ? E('tr', {}, [
				E('td', { 'class': 'bw-client' }, _('合计（%d 项）').format(visible.length)), ...values(sum)
			]) : []);
			if (focus?.dataset.client)
				body.querySelector(focus.localName + '[data-client="' + CSS.escape(focus.dataset.client) + '"]')?.focus({ preventScroll: true });
		}

		function show(d) {
			stale = !!d.error;
			dom.content(notice, []);
			if (stale) {
				dom.content(notice, E('p', { 'class': 'alert-message warning' }, [
					errors[d.error] || errors.rpc, snapshot ? _(' 当前显示上次成功刷新的数据。') : ''
				]));
				if (!snapshot)
					state.textContent = _('无法读取统计');
				return;
			}
			panel.hidden = !d.enabled;
			if (!d.enabled) {
				snapshot = null;
				open.clear();
				history.length = 0;
				dom.content(body, []);
				dom.content(foot, []);
				dom.content(summary, []);
				dom.content(state, [
					_('流量统计未启用。'),
					...(L.hasViewPermission() ? [ E('a', { href: L.url('admin/network/ac2100-hnat/config') },
						_('前往统计设置')) ] : [])
				]);
				stamp.textContent = '';
				return;
			}
			if (snapshot?.session !== d.session) {
				open.clear();
				history.length = 0;
			}
			const rows = rates(d, snapshot, names);
			const sum = devices.totals(rows.values());
			if (!rows.size)
				sum.rx = sum.tx = null;
			snapshot = { session: d.session, ms: d.ms, rows, sum, devices: devices.markClients(rows) };
			if (sum.rx != null && sum.tx != null)
				history.push({ ms: d.ms, rx: sum.rx, tx: sum.tx });
			while (history.length && history[0].ms < d.ms - 60000)
				history.shift();

			dom.content(state, [
				E('span', { 'class': d.active ? 'bw-on' : 'bw-off' }, d.active ? _('HNAT 运行中') : _('HNAT 未运行')),
				text(d.device), E('span', { title: _('已分配的硬件计数组') }, _('计数组 %d/%d 对').format(d.used, d.capacity))
			]);
			stamp.textContent = _('%s 更新').format(new Date().toTimeString().slice(0, 8));
			if (!d.present || d.software)
				dom.content(notice, E('p', { 'class': 'alert-message warning' }, !d.present
					? _('局域网设备不存在，请检查统计设置。') : _('软件流量卸载会绕过转发统计，流量可能偏低。')));
			else if (d.active && d.used && !sum.ppe)
				dom.content(notice, E('p', { 'class': 'cbi-section-descr' },
					_('已分配计数组，尚未读到硬件流量。请在持续传输时核对“硬件转发”一列。')));
			paintSummary();
			draw();
		}

		function confirmReset() {
			if (busy || stale || !snapshot || !L.hasViewPermission())
				return;
			confirming = true;
			const cancel = button(_('取消'), () => {
				confirming = false;
				ui.hideModal();
				reset.focus();
			}, 'btn cbi-button');
			ui.showModal(_('清零全部流量统计？'), [
				E('p', {}, _('所有地址的累计流量都会清零，包括筛选隐藏的记录。硬件会重新学习现有连接。此操作无法撤销。')),
				E('div', { 'class': 'right' }, [ cancel, ' ',
					button(_('确认清零'), () => {
						confirming = false;
						ui.hideModal();
						refresh('clear');
					}, 'btn cbi-button cbi-button-negative')
				])
			]);
			cancel.focus();
		}

		function updateActions() {
			manual.disabled = busy;
			reset.disabled = busy || stale || !snapshot?.rows.size;
			panel.setAttribute('aria-busy', String(busy));
		}

		async function refresh(action) {
			if (busy || confirming || (!action && (document.hidden || !Number(interval.value) || Date.now() < next)))
				return;
			busy = true;
			updateActions();
			try {
				let d;
				if (action === 'clear') {
					d = await clearStats(snapshot.session);
					if (d.error) {
						ui.addNotification(null, E('p', {}, errors[d.error] || errors.reset), 'error');
						d = await getStats();
					}
				} else {
					const lookup = action === 'manual' || Date.now() >= hintsDue;
					const [stats, hosts] = await Promise.all([
						getStats(), lookup ? L.resolveDefault(getHints(), null) : null
					]);
					if (hosts)
						names = clients(hosts);
					if (lookup)
						hintsDue = Date.now() + 30000;
					d = stats;
				}
				show(d);
			} catch (e) {
				show({ error: 'rpc' });
			} finally {
				busy = false;
				updateActions();
				next = Date.now() + Number(interval.value) * 1000 - 250;
			}
		}

		panel.hidden = true;
		switchMode([ 'up', 'down', 'total', 'ppe' ].includes(sort));
		show(data);
		updateActions();
		next = Date.now() + Number(interval.value) * 1000 - 250;
		poll.add(() => refresh(), 1);
		return E('div', { id: 'wrtbwmon' }, [
			E('link', { rel: 'stylesheet', href: L.resource('view/ac2100-hnat/traffic.css') }),
			E('div', { 'class': 'bw-title' }, [
				E('h2', {}, _('流量统计')), E('span', { 'class': 'bw-spacer' }), interval, manual
			]),
			E('div', { 'class': 'bw-status' }, [ state, stamp ]), notice, panel
		]);
	}
});
