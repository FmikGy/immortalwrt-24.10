// SPDX-License-Identifier: GPL-2.0-only
'use strict';
'require view';
'require form';
'require ui';
'require rpc';
'require poll';
'require dom';

const getStatus = rpc.declare({
	object: 'luci.ac2100-hnat', method: 'status', raise: true
});
const applySettings = rpc.declare({
	object: 'luci.ac2100-hnat', method: 'apply',
	params: [ 'mode', 'fullcone', 'revision' ], raise: true, nobatch: true
});
const recoverSoftware = rpc.declare({
	object: 'luci.ac2100-hnat', method: 'recover',
	params: [ 'revision', 'flowtable' ], raise: true, nobatch: true
});

const errors = {
	invalid: _('请选择有效的加速模式。'),
	busy: _('正在应用其他加速设置，请稍后重试。'),
	pending: _('防火墙或 HNAT 有待处理的配置，请先应用或撤销更改。'),
	stale: _('配置已在其他页面更改，请重置后再试。'),
	config: _('缺少防火墙或 HNAT 配置。'),
	commit: _('配置写入失败，请检查剩余空间。'),
	firewall: _('防火墙重载失败，请检查防火墙规则。'),
	probe: _('无法检查 nftables 流表，未启用 HNAT。'),
	conflict: _('检测到其他流表，请先关闭自定义流量卸载。'),
	recovery: _('重建后未能确认软件卸载已恢复，请检查自定义脚本和防火墙日志。'),
	start: _('无法启用 HNAT，请检查驱动和系统日志。'),
	stop: _('无法停用 HNAT，已取消切换。')
};

function running(data) {
	const d = data.driver, ft = data.tables;
	if ((d.active || d.requested) && (ft?.fw4 || ft?.other))
		return _('HNAT 与流量卸载冲突，请检查防火墙。');
	if (d.active)
		return _('硬件加速运行中（PPE）');
	if (d.pending)
		return _('HNAT 已就绪，等待以太网接口启动');
	if (d.requested)
		return _('已请求启用 HNAT，暂时无法确认运行状态');
	if (!ft)
		return _('无法读取防火墙流表');
	if (ft.fw4)
		return _('软件流量卸载运行中');
	if (ft.other)
		return _('检测到自定义流表');
	if (data.config.mode == 'hnat')
		return _('HNAT 未启动');
	if (data.config.mode == 'software')
		return _('软件流量卸载尚未建立流表');
	return _('加速已关闭');
}

function count(value) {
	return /^\d+$/.test(value) ? value.replace(/\B(?=(\d{3})+(?!\d))/g, ',') : '—';
}

function statistics(driver) {
	const c = driver.counters;
	if (driver.active == null)
		return E('p', { 'class': 'cbi-section-descr' }, [
			driver.requested == null ? _('HNAT 模块尚未加载。') : _('无法读取 HNAT 统计，请检查 debugfs 挂载状态。')
		]);

	function table(label, unit, rows) {
		return E('table', { 'class': 'table', 'style': 'font-variant-numeric:tabular-nums' }, [
			E('thead', {}, [ E('tr', { 'class': 'tr' }, [
				E('th', { 'class': 'th left' }, label),
				E('th', { 'class': 'th right' }, unit)
			]) ]),
			E('tbody', {}, rows.map(([key, name]) => E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td left' }, name),
				E('td', { 'class': 'td right' }, count(c[key]))
			])))
		]);
	}

	const ports = driver.ports.map(p => p.name + (p.role == 'apcli' ? _('（中继）') : ''));
	const used = +c.bound, max = +c.entries;
	const meter = max > 0 && used >= 0 && used <= max
		? E('div', {
			'class': 'cbi-progressbar', 'style': 'max-width:24rem',
			'title': '%s / %s'.format(count(c.bound), count(c.entries)),
			'role': 'progressbar', 'aria-label': _('已绑定流表项'),
			'aria-valuenow': used, 'aria-valuemax': max
		}, E('div', { 'style': 'width:' + (100 * used / max) + '%' })) : '—';

	return E('div', {}, [
		E('div', { 'class': 'cbi-value' }, [
			E('label', { 'class': 'cbi-value-title' }, _('流表占用')),
			E('div', { 'class': 'cbi-value-field' }, [ meter ])
		]),
		E('div', { 'class': 'cbi-value' }, [
			E('label', { 'class': 'cbi-value-title' }, _('无线接口')),
			E('div', { 'class': 'cbi-value-field' }, [ ports.join('、') || _('无已注册接口') ])
		]),
		E('div', { 'style': 'display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,19rem),1fr));gap:0 2em' }, [
			table(_('流表绑定'), _('累计次数'), [
				['bound_v4', 'IPv4'], ['bound_v6', 'IPv6'],
				['bound_wifi', _('涉及无线')], ['bound_apcli', _('其中无线中继')]
			]),
			table(_('无线转发'), _('累计包数'), [
				['ext_rx', _('送入 PPE')], ['ext_return', _('回送协议栈')],
				['ext_tx', _('发往无线接口')], ['ext_drop', _('异常丢弃')]
			])
		]),
		E('div', { 'class': 'cbi-section-descr' }, _('计数从驱动加载时开始，每 10 秒刷新。'))
	]);
}

return view.extend({
	load() {
		return L.resolveDefault(getStatus(), null);
	},

	update(data) {
		this.repair.style.display = 'none';
		this.repair.onclick = null;
		this.details.textContent = '';
		if (!data?.config || !data.driver) {
			this.state.textContent = _('无法获取运行状态，稍后自动重试。');
			dom.content(this.stats, []);
			return;
		}

		this.state.textContent = running(data);
		const names = data.tables?.names || [];
		if (names.length)
			this.details.textContent = _('自定义流表 %s').format(names.join('、'));
		if (data.tables?.recovery && data.config.revision === this.revision && L.hasViewPermission()) {
			this.repair.style.display = '';
			this.repair.onclick = () => this.confirmRecovery(data.tables.recovery, names[0]);
		}
		this.warning.textContent = data.config.revision != this.revision
			? errors.stale : data.config.conflict
			? _('防火墙和 HNAT 同时配置了卸载，请选择一种模式并应用。')
			: data.config.native ? _('此固件由 HNAT 接管硬件转发。保存时将关闭防火墙的原生硬件卸载。') : '';
		dom.content(this.stats, statistics(data.driver));
	},

	async render(data) {
		if (!data?.config || !data.driver)
			return E('div', { 'class': 'alert-message warning' }, [
				data ? errors.config : _('无法连接网络加速服务，请检查 rpcd 后刷新页面。')
			]);

		this.revision = data.config.revision;
		const map = new form.JSONMap({ main: { ...data.config } }, _('网络加速'));
		map.readonly = !L.hasViewPermission();
		const s = map.section(form.NamedSection, 'main', 'main', _('基本设置'));
		this.state = E('output', { 'aria-live': 'polite' });
		this.warning = E('div', { 'class': 'cbi-value-description' });
		this.details = E('div', { 'class': 'cbi-value-description', 'style': 'overflow-wrap:anywhere' });
		this.repair = E('button', { 'type': 'button', 'class': 'cbi-button' }, _('恢复软件卸载…'));
		const current = s.option(form.DummyValue, 'state', _('运行状态'));
		current.renderWidget = () => E('div', {}, [ this.state, this.warning, this.details, this.repair ]);

		this.mode = s.option(form.ListValue, 'mode', _('加速模式'),
			_('使用 HNAT 时会关闭防火墙的流量卸载。'));
		this.mode.value('off', _('关闭'));
		this.mode.value('software', _('软件流量卸载'));
		this.mode.value('hnat', _('硬件加速（MTK HNAT）'));
		this.mode.rmempty = false;
		this.fullcone = s.option(form.Flag, 'fullcone', _('FullCone NAT（IPv4）'));
		this.fullcone.rmempty = false;
		if (!L.hasSystemFeature('fullcone'))
			this.fullcone.description = _('未检测到 FullCone 模块，勾选后可能无法生效。');

		this.form = await map.render();
		this.stats = E('div');
		this.update(data);
		this.generation = 0;
		poll.add(async () => {
			if (this.busy || document.hidden)
				return;
			const generation = this.generation;
			const result = await L.resolveDefault(getStatus(), null);
			if (!this.busy && generation === this.generation)
				this.update(result);
		}, 10);

		return E('div', {}, [
			this.form,
			E('div', { 'class': 'cbi-section' }, [ E('h3', {}, _('HNAT 统计')), this.stats ])
		]);
	},

	confirmRecovery(flowtable, name) {
		if (this.busy || !L.hasViewPermission())
			return;
		ui.showModal(_('恢复软件卸载'), [
			E('p', {}, [ document.createTextNode(_('请先停用创建流表 %s 的自定义脚本。').format(name)) ]),
			E('p', {}, _('继续将按已保存的配置重建 inet fw4 表，删除其中的自定义流表并清空动态集合。此操作可能影响现有连接。')),
			E('div', { 'class': 'right' }, [
				E('button', { 'class': 'cbi-button', 'click': ui.hideModal }, _('取消')),
				' ', E('button', { 'class': 'cbi-button cbi-button-negative', 'click': () => {
					ui.hideModal();
					return this.submit(() => recoverSoftware(this.revision, flowtable), true);
				} }, _('确认重建'))
			])
		]);
	},

	apply() {
		const mode = this.mode.formvalue('main'), fullcone = this.fullcone.formvalue('main');
		return this.submit(() => applySettings(mode, fullcone, this.revision), false);
	},

	async submit(operation, recovering) {
		if (this.busy || !L.hasViewPermission())
			return;
		this.busy = true;
		this.generation++;
		const inputs = this.form.querySelectorAll('select, input');
		inputs.forEach(el => el.disabled = true);
		this.reset.disabled = true;
		this.repair.disabled = true;
		try {
			const result = await operation();
			if (result.error) {
				let message = errors[result.error] || _('应用失败。');
				if (result.conflicts?.length)
					message += _('冲突流表 %s。').format(result.conflicts.join('、'));
				if (result.pending && result.error !== 'pending')
					message += errors.pending;
				if (result.restored === true)
					message += _('已恢复原设置。');
				else if (result.config_restored && result.missing_fw4)
					message += _('原配置已恢复，但软件卸载流表尚未恢复。');
				else if (result.config_restored)
					message += _('原配置已恢复，加速状态尚未确认。请核对运行状态。');
				else if (result.restored === false)
					message += _('原配置未完整恢复，请检查防火墙和 HNAT 设置。');
				ui.addNotification(null, E('p', {}, [ document.createTextNode(message) ]), 'error');
				this.update(await L.resolveDefault(getStatus(), null));
				return;
			}
			this.revision = result.config.revision;
			this.update(result);
			if (recovering) {
				this.mode.getUIElement('main').setValue(result.config.mode);
				this.fullcone.getUIElement('main').setValue(result.config.fullcone);
			}
			ui.addNotification(null, E('p', {}, recovering ? _('软件流量卸载已恢复。') : _('网络加速设置已应用。')), 'info');
		}
		catch (e) {
			ui.addNotification(null, E('p', {}, _('未收到应用结果，请刷新页面核对。')), 'error');
		}
		finally {
			this.busy = false;
			inputs.forEach(el => el.disabled = false);
			this.reset.disabled = false;
			this.repair.disabled = false;
		}
	},

	addFooter() {
		if (!this.form || !L.hasViewPermission())
			return E([]);
		this.reset = E('button', { 'class': 'cbi-button cbi-button-reset',
			'click': () => window.location.reload() }, _('重置'));
		return E('div', { 'class': 'cbi-page-actions' }, [
			E('button', { 'class': 'cbi-button cbi-button-apply important',
				'click': ui.createHandlerFn(this, 'apply') }, _('保存并应用')),
			' ', this.reset
		]);
	}
});
