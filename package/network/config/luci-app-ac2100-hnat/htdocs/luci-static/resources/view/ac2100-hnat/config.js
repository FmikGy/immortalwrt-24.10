// SPDX-License-Identifier: Apache-2.0
// Adapted from luci-app-wrtbwmon 2.0.13 for the AC2100 kernel collector.
'use strict';
'require form';
'require rpc';
'require view';
'require view.ac2100-hnat.devices as devices';

const getHints = rpc.declare({ object: 'luci-rpc', method: 'getHostHints', raise: true });

return view.extend({
	load: function() {
		return L.resolveDefault(getHints(), {});
	},

	render: function(hints) {
		var m = new form.Map('wrtbwmon', _('统计设置'),
			_('流量按 IP 采集，列表默认按设备汇总。重启、停用统计或更换局域网设备后，累计数据会清零。'));
		var s = m.section(form.NamedSection, 'general', 'wrtbwmon', _('采集设置'));
		var o = s.option(form.Flag, 'enabled', _('启用统计'),
			_('MT7621 硬件计数为实验功能。启停统计会让硬件重新学习连接，网络加速模式保持不变。'));
		o.rmempty = false;
		o.default = '0';

		o = s.option(form.Value, 'lan', _('局域网设备'),
			_('填写 Linux 设备名，例如 br-lan。无线中继使用 AP 客户端所在的网桥。'));
		o.default = 'br-lan';
		o.rmempty = false;
		o.validate = function(section, value) {
			return /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,14}$/.test(value) && value !== 'stop' && value !== 'reset'
				? true : _('请输入有效的网络设备名，最多 15 个字符。');
		};

		s = m.section(form.GridSection, 'alias', _('设备型号和备注'),
			_('选择设备或填写 MAC 地址。手动填写的型号优先显示，留空时从主机名提取。可用备注区分同款设备。修改型号和备注不会清零流量。'));
		s.anonymous = true;
		s.addremove = true;
		s.addbtntitle = _('添加设备');
		s.modaltitle = _('设备型号和备注');
		const macOption = s.option(form.Value, 'mac', _('MAC 地址'));
		o = macOption;
		o.datatype = 'macaddr';
		o.rmempty = false;
		o.placeholder = _('选择设备或输入 MAC 地址');
		const models = new Map();
		for (const [key, host] of Object.entries(hints)) {
			const mac = devices.macAddress(key);
			if (!mac)
				continue;
			models.set(mac, devices.reportedModel(host.name || ''));
			const ip = host.ipaddrs?.[0] || host.ipv4 || host.ip6addrs?.[0] || host.ipv6;
			const label = [ models.get(mac) || host.name, ip, mac ].filter(Boolean).join(' · ');
			o.value(mac, E('span', {}, [ label ]));
		}
		o.validate = function(id, value) {
			if (!devices.macAddress(value))
				return _('请输入有效的单播 MAC 地址。');
			const duplicate = this.map.data.sections('wrtbwmon', 'alias').some(other =>
				other['.name'] !== id && other.mac && other.mac.toUpperCase() === value?.toUpperCase());
			return duplicate ? _('该 MAC 地址已有记录，请编辑现有设备。') : true;
		};
		o = s.option(form.Value, 'model', _('设备型号'));
		o.placeholder = _('例如 Redmi K70 Pro');
		o.datatype = 'maxlength(64)';
		o.textvalue = function(id) {
			const model = this.cfgvalue(id);
			if (model)
				return document.createTextNode(model);
			const mac = devices.macAddress(this.map.data.get('wrtbwmon', id, 'mac'));
			const auto = models.get(mac);
			return document.createTextNode(auto ? _('%s（自动）').format(auto) : '—');
		};
		o.validate = function(id, value) {
			return value.trim() || this.section.formvalue(id, 'name')?.trim() ? true : _('请至少填写型号或备注。');
		};
		o = s.option(form.Value, 'name', _('备注'));
		o.placeholder = _('例如客厅电视');
		o.datatype = 'maxlength(64)';
		o.onchange = function(ev, id) {
			this.map.lookupOption('model', id)?.[0]?.triggerValidation(id);
		};

		return m.render().then(node => {
			const mac = location.hash.startsWith('#device-') && devices.macAddress(location.hash.slice(8));
			if (mac && L.hasViewPermission() && !m.readonly) {
				const entry = m.data.sections('wrtbwmon', 'alias').find(a => devices.macAddress(a.mac) === mac);
				history.replaceState(history.state, '', location.pathname + location.search);
				if (entry)
					s.renderMoreOptionsModal(entry['.name']);
				else if (models.has(mac)) {
					// Only preselect this MAC for the form opened from the detail row.
					macOption.default = mac;
					macOption.forcewrite = true;
					s.handleAdd().finally(() => {
						delete macOption.default;
						delete macOption.forcewrite;
					});
				}
			}
			return node;
		});
	}
});
