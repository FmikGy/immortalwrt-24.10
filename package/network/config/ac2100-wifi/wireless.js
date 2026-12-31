'use strict';
'require view';
'require form';
'require fs';
'require poll';
'require rpc';
'require uci';

const serviceList = rpc.declare({
	object: 'service', method: 'list', params: [ 'name' ]
});
const systemInfo = rpc.declare({ object: 'system', method: 'info' });

function enabled(value) {
	return ['1', 'on', 'true', 'yes'].includes(value);
}

function loadFlag(id) {
	const value = uci.get('wireless', this.ucisection || id, this.ucioption || this.option);
	return value == null ? value : (enabled(value) ? '1' : '0');
}

function syncAndValidateRadios(bands, edited) {
	const devices = bands.map(band => uci.get('wireless', 'ac2100_' + band));
	const steering = devices.every(r => enabled(r.bandsteering)) && bands.length === 2;
	if (steering) {
		if (devices.some(r => enabled(r.disabled)))
			throw new Error(_('使用双频引导需要同时启用两个频段。'));
		if (Number(devices[0].steer_rssi || -58) <= Number(devices[1].steer_rssi || -74))
			throw new Error(_('返回 5 GHz 的信号阈值应高于离开 5 GHz 的信号阈值。'));

		for (const band of bands) {
			const ap = uci.get('wireless', 'ac2100_ap' + band);
			if (!ap || ap.device !== 'ac2100_' + band || ap.mode !== 'ap' || enabled(ap.disabled))
				throw new Error(_('使用双频引导需要启用两个主网络。'));
		}
		const [from, to] = edited === 'ac2100_ap5g'
			? ['ac2100_ap5g', 'ac2100_ap2g'] : ['ac2100_ap2g', 'ac2100_ap5g'];
		const primary = uci.get('wireless', from);
		for (const field of ['ssid', 'network', 'encryption', 'key', 'ieee80211w'])
			if (primary[field] !== uci.get('wireless', to, field))
				uci.set('wireless', to, field, primary[field]);
	}
	const networks = uci.sections('wireless', 'wifi-iface');
	for (const radio of devices) {
		if (!steering && enabled(radio.bandsteering))
			uci.set('wireless', radio['.name'], 'bandsteering', '0');
		if (enabled(radio.disabled)) continue;
		const active = networks.filter(n => n.device === radio['.name'] && !enabled(n.disabled));
		const aps = active.filter(n => n.mode === 'ap');
		if (!aps.length || aps.length > 8 || active.filter(n => n.mode === 'sta').length > 1)
			throw new Error(_('每个频段需要一至八个接入点，最多支持一个无线客户端。'));
		if (steering && aps[0]['.name'] !== 'ac2100_ap' + radio.band)
			uci.move('wireless', 'ac2100_ap' + radio.band, aps[0]['.name'], false);
		for (const net of active) {
			if (!net.ssid || !net.network || !['none', 'psk2'].includes(net.encryption) ||
			    (net.encryption === 'psk2' && !net.key))
				throw new Error(_('请编辑已启用频段的无线网络，填写名称、所属网络和认证信息。'));
		}
	}
}

/*
 * A section may alias fields from the other UCI section through ucisection,
 * but LuCI still renders every field under this NamedSection's ID. Use fully
 * qualified dependency IDs instead of letting the form derive one from the
 * aliased ucisection.
 */
function dependency(sectionId, option) {
	return 'wireless.' + sectionId + '.' + option;
}

function addRadio(section, band, sectionId) {
	const five = band === '5g';
	const device = 'ac2100_' + band;
	const label = five ? '5 GHz · MT7615D' : '2.4 GHz · MT7603E';
	section.tab(band, label);
	function option(type, name, ...args) {
		const field = section.taboption(band, type, band + '_' + name, ...args);
		field.ucisection = device;
		field.ucioption = name;
		if (type === form.Flag)
			field.load = loadFlag;
		return field;
	}
	let o = option(form.Flag, 'disabled', _('启用无线'));
	o.enabled = '0';
	o.disabled = '1';
	o.rmempty = false;

	const countryField = option(form.Value, 'country', _('国家或地区代码'), _('请填写所在地区的两个字母代码。'));
	countryField.depends(dependency(sectionId, band + '_disabled'), '0');
	countryField.validate = (id, value) => /^[A-Z]{2}$/.test(value) || _('请输入两个大写字母');
	countryField.rmempty = false;
	countryField.retain = true;

	const channelField = option(form.ListValue, 'channel', _('信道'));
	channelField.depends(dependency(sectionId, band + '_disabled'), '0');
	channelField.value('', _('请选择'));
	const channels = five ? [36, 40, 44, 48, 149, 153, 157, 161, 165] :
		Array.from({ length: 13 }, (_, i) => i + 1);
	channels.forEach(c => channelField.value(String(c)));
	channelField.retain = true;
	channelField.rmempty = false;
	channelField.validate = function(id, value) {
		const country = countryField.formvalue(id);
		if (!value) return _('请指定信道');
		if (five && +value >= 149 && !['CN', 'US', 'CA', 'TW'].includes(country))
			return _('该地区未开放此信道组');
		if (!five && +value > 11 && ['US', 'CA'].includes(country))
			return _('请选择信道 1 至 11');
		return true;
	};

	o = option(form.ListValue, 'htmode', _('信道宽度'));
	o.depends(dependency(sectionId, band + '_disabled'), '0');
	o.value('', _('请选择'));
	for (const width of five ? [20, 40, 80] : [20, 40])
		o.value((five ? 'VHT' : 'HT') + width, width + ' MHz');
	o.retain = true;
	o.rmempty = false;
	o.validate = (id, value) => {
		const channel = channelField.formvalue(id);
		if (!value) return _('请指定信道宽度');
		return channel !== '165' || value === 'VHT20' || _('信道 165 仅支持 20 MHz');
	};
	if (five) {
		o = option(form.Flag, 'irq_affinity', _('中断亲和性优化'),
			_('将 5 GHz 接收中断移到空闲 CPU。关闭时恢复首次设置前的亲和性。'));
		o.rmempty = false;
	}
}

function addSteering(section, sectionId) {
	section.tab('steering', _('双频引导'));
	let o = section.taboption('steering', form.Flag, 'bandsteering', _('启用双频引导'),
		_('启用后，两个频段共用 2.4 GHz 主网络的名称、所属网络和认证设置，并自动启用 802.11k/v。编辑任一主网络时，另一频段会同步更新。'));
	o.rmempty = false;
	o.load = () => ['ac2100_2g', 'ac2100_5g'].every(device =>
		enabled(uci.get('wireless', device, 'bandsteering'))) ? '1' : '0';
	o.write = function(id, value) {
		for (const device of ['ac2100_2g', 'ac2100_5g'])
			uci.set('wireless', device, 'bandsteering', value);
	};
	for (const [name, title, hint, min, max] of [
		['steer_rssi', _('返回 5 GHz 的信号阈值（dBm）'), '-58', -100, -20],
		['steer_rssi_5g', _('离开 5 GHz 的信号阈值（dBm）'), '-74', -105, -25],
		['steer_dwell', _('信号持续时间（秒）'), '8', 2, 300],
		['steer_cooldown', _('切换间隔（秒）'), '90', 20, 3600]
	]) {
		o = section.taboption('steering', form.Value, name, title);
		if (name === 'steer_rssi_5g') {
			o.ucisection = 'ac2100_5g';
			o.ucioption = 'steer_rssi';
		}
		o.depends(dependency(sectionId, 'bandsteering'), '1');
		o.retain = true;
		o.datatype = 'and(integer,range(' + min + ',' + max + '))';
		o.placeholder = hint;
	}
}

function addNetworks(map, radios, bands) {
	const section = map.section(form.GridSection, 'wifi-iface', _('无线网络'));
	section.addremove = true;
	section.anonymous = true;
	const devices = bands.map(band => 'ac2100_' + band);
	section.filter = id => devices.includes(uci.get('wireless', id, 'device'));
	const primary = id => ['ac2100_ap2g', 'ac2100_ap5g'].includes(id);
	section.addModalOptions = function(modal, id) {
		const steering = radios.formvalue('ac2100_2g', 'bandsteering') === '1';
		if (primary(id))
			for (const field of modal.children)
				if (field.option === 'device' || field.option === 'mode')
					field.readonly = true;
		if (primary(id) && steering) {
			modal.description = _('两个主网络共用名称、所属网络和认证设置。双频引导已自动启用 802.11k/v。');
			modal.children = modal.children.filter(o => !['ieee80211k', 'bss_transition'].includes(o.option));
		}
		// LuCI 保存弹窗后会重新加载父表单，先读取父表单尚未保存的无线设置。
		modal.map.parse = async function() {
			map.checkDepends();
			await radios.parse();
			await form.Map.prototype.parse.call(this);
			syncAndValidateRadios(bands, id);
		};
	};
	section.renderRowActions = function(id) {
		const actions = form.GridSection.prototype.renderRowActions.call(this, id);
		if (primary(id)) actions.querySelector('.cbi-button-remove')?.remove();
		return actions;
	};
	section.sectiontitle = id => primary(id) ? _('主网络') : _('附加网络');
	let o = section.option(form.ListValue, 'device', _('频段'));
	for (const band of bands)
		o.value('ac2100_' + band, band === '2g' ? '2.4 GHz' : '5 GHz');
	o.rmempty = false;
	o = section.option(form.ListValue, 'mode', _('工作模式'), _('无线客户端需要使用与上游接入点相同的信道。'));
	o.value('ap', _('接入点'));
	o.value('sta', _('无线客户端'));
	o.rmempty = false;
	o = section.option(form.Value, 'ssid', _('网络名称'));
	o.validate = function(id, value) {
		if (new TextEncoder().encode(value).length > 32 || /[\x00-\x1f\x7f]/.test(value))
			return _('网络名称最长为 32 字节，不能包含控制字符。');
		return this.map.lookupOption('mode', id)[0].formvalue(id) !== 'sta' ||
			!value.includes(';') || _('无线客户端名称不能包含英文分号。');
	};
	o.rmempty = false;
	o = section.option(form.ListValue, 'network', _('所属网络'));
	for (const iface of uci.sections('network', 'interface'))
		if (iface['.name'] !== 'loopback')
			o.value(iface['.name']);
	o.rmempty = false;
	o = section.option(form.ListValue, 'encryption', _('加密'));
	o.value('psk2', 'WPA2-PSK (AES)');
	o.value('none', _('开放网络'));
	o.rmempty = false;
	o = section.option(form.Flag, 'disabled', _('启用网络'));
	o.enabled = '0';
	o.disabled = '1';
	o.default = '0';
	o.rmempty = false;
	o.load = loadFlag;
	o.textvalue = id => enabled(uci.get('wireless', id, 'disabled')) ? _('已停用') : _('已启用');
	o = section.option(form.Value, 'key', _('无线密码'));
	o.depends('encryption', 'psk2');
	o.password = true;
	o.datatype = 'wpakey';
	o.validate = function(id, value) {
		if (new TextEncoder().encode(value).length > 63 && !/^[a-fA-F0-9]{64}$/.test(value))
			return _('密码最长为 63 字节，也可以使用 64 位十六进制密钥。');
		return this.map.lookupOption('mode', id)[0].formvalue(id) !== 'sta' ||
			!value.includes(';') || _('无线客户端密码不能包含英文分号。');
	};
	o.modalonly = true;
	o.rmempty = false;
	o = section.option(form.ListValue, 'ieee80211w', _('管理帧保护'));
	o.depends({ mode: 'ap', encryption: 'psk2' });
	o.value('0', _('关闭'));
	o.value('1', _('可选'));
	o.value('2', _('必需'));
	o.modalonly = true;
	for (const [name, title] of [
		['hidden', _('隐藏网络名称')], ['isolate', _('隔离客户端')],
		['ieee80211k', '802.11k'], ['bss_transition', '802.11v BTM']
	]) {
		o = section.option(form.Flag, name, title);
		o.load = loadFlag;
		o.depends('mode', 'ap');
		o.modalonly = true;
	}
}

return view.extend({
	load() {
		return Promise.all([uci.load('wireless'), uci.load('network')]);
	},
	async render() {
		const m = new form.Map('wireless', _('Wireless'));
		const bands = ['2g', '5g'].filter(band => uci.get('wireless', 'ac2100_' + band, 'type') === 'mtwifi');
		if (!bands.length)
			throw new Error(_('未找到 AC2100 无线设备配置。'));
		const radioSection = 'ac2100_' + bands[0];
		const radios = m.section(form.NamedSection, radioSection, 'wifi-device');
		for (const band of bands)
			addRadio(radios, band, radioSection);
		if (bands.length === 2)
			addSteering(radios, radioSection);
		addNetworks(m, radios, bands);
		m.parse = async function() {
			await form.Map.prototype.parse.call(this);
			syncAndValidateRadios(bands);
		};
		const status = E('p');
		const table = E('table', { 'class': 'table' }, [
			E('tr', { 'class': 'tr table-titles' }, [
				_('接口'), 'MAC', _('信号 (dBm)'), _('发送 / 接收频宽 (MHz)'), _('发送 / 接收速率 (Mbps)')
			].map(title => E('th', { 'class': 'th' }, title)))
		]);
		poll.add(async () => {
			try {
				const services = await serviceList('ac2100-bndstrg');
				const instances = services['ac2100-bndstrg']?.instances || {};
				if (Object.values(instances).some(i => i.running)) {
					const [state, info] = await Promise.all([
						fs.read('/var/run/ac2100/bndstrg.json'), systemInfo()
					]);
					const steering = JSON.parse(state);
					status.textContent = steering.ready && info.uptime - steering.updated < 10
						? _('双频引导已连接两个无线接口') : _('双频引导正在等待驱动响应');
				}
				else
					status.textContent = _('双频引导服务未运行');
			}
			catch (e) {
				status.textContent = _('双频引导状态暂不可用');
			}
		}, 5);
		poll.add(async () => {
			try {
				const result = await fs.exec('/usr/sbin/ac2100-wifi-status');
				if (result.code !== 0) {
					cbi_update_table(table, [], _('无线状态读取失败'));
					return;
				}
				const rows = [];
				for (const [name, clients] of Object.entries(JSON.parse(result.stdout)))
					for (const c of clients)
						rows.push([name, c.mac, c.rssi ?? '—',
							(c.tx_bw ?? '—') + ' / ' + (c.rx_bw ?? '—'),
							(c.tx_rate ?? '—') + ' / ' + (c.rx_rate ?? '—')]);
				cbi_update_table(table, rows, _('当前没有已连接的客户端'));
			}
			catch (e) {
				cbi_update_table(table, [], _('无线状态读取失败'));
			}
		}, 5);
		return E('div', [ await m.render(), E('h3', _('已连接的设备')), status, table ]);
	}
});
