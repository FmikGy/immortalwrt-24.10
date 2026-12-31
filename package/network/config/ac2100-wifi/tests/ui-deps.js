// SPDX-License-Identifier: GPL-2.0-only
'use strict';

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');

const source = readFileSync(resolve(__dirname, '../wireless.js'), 'utf8')
	.replace(/^'require [^']+';[ \t]*$/gm, '');

class Field {
	constructor(section, type, name, title, description) {
		this.section = section;
		this.type = type;
		this.name = name;
		this.option = name;
		this.title = title;
		this.description = description;
		this.deps = [];
	}
	depends(field, value) {
		if (typeof field === 'string') {
			const dep = {};
			dep[field] = value;
			this.deps.push(dep);
		}
		else {
			this.deps.push(field);
		}
		return this;
	}
	value() { return this; }
}

class Section {
	constructor(map, kind, id) {
		this.map = map;
		this.kind = kind;
		this.id = id;
		this.fields = [];
	}
	tab() {}
	taboption(tab, type, name, title, description) {
		const field = new Field(this, type, name, title, description);
		this.fields.push(field);
		return field;
	}
	option(type, name, title, description) {
		const field = new Field(this, type, name, title, description);
		this.fields.push(field);
		return field;
	}
}

const form = { Flag: 'Flag', Value: 'Value', ListValue: 'ListValue',
	NamedSection: 'NamedSection', GridSection: 'GridSection' };

class FormMap {
	constructor(config, title) {
		this.config = config;
		this.title = title;
		this.sections = [];
		form.lastMap = this;
	}
	section(type, id) {
		const section = new Section(this, type, type === form.NamedSection ? id : '@' + id);
		this.sections.push(section);
		return section;
	}
	async render() { return E('div'); }
}
form.Map = FormMap;

const wireless = {
	ac2100_2g: { '.type': 'wifi-device', type: 'mtwifi', band: '2g', disabled: '1' },
	ac2100_5g: { '.type': 'wifi-device', type: 'mtwifi', band: '5g', disabled: '1' },
	ac2100_ap2g: { '.type': 'wifi-iface', device: 'ac2100_2g', mode: 'ap' },
	ac2100_ap5g: { '.type': 'wifi-iface', device: 'ac2100_5g', mode: 'ap' }
};

const uci = {
	load: async () => true,
	get(config, section, option) {
		const value = wireless[section] || {};
		return option == null ? value : value[option];
	},
	sections(config, type) {
		if (config === 'network')
			return [ { '.name': 'lan' }, { '.name': 'wan' } ];
		return Object.entries(wireless).filter(([, v]) => v['.type'] === type)
			.map(([name, v]) => Object.assign({ '.name': name }, v));
	}
};

const E = (tag, attrs, children) => ({ tag, attrs, children, textContent: '' });
const noop = () => {};
const rpc = { declare: () => async () => ({}) };
const fs = { read: async () => '', exec: async () => ({ code: 1, stdout: '{}' }) };
const poll = { add: noop };
const view = { extend: obj => obj };
const _ = s => s;
const cbi_update_table = noop;

const factory = new Function('view', 'form', 'fs', 'poll', 'rpc', 'uci', 'E', '_',
	'TextEncoder', 'cbi_update_table',
	source + '\nreturn view.extend.last;');
view.extend = obj => (view.extend.last = obj);
const rendered = factory(view, form, fs, poll, rpc, uci, E, _, TextEncoder, cbi_update_table);
assert(rendered && typeof rendered.render === 'function', 'view was not returned');

(async () => {
	await rendered.render();

	// render() created the Map locally; the mock records it globally.
	const map = form.lastMap;
	assert(map, 'Map was not created');
	const section = map.sections.find(s => s.kind === form.NamedSection);
	assert(section, 'radio NamedSection missing');
	const fields = section.fields;
	const byName = new Map(fields.map(f => [f.name, f]));
	for (const name of ['2g_country', '2g_channel', '2g_htmode',
		'5g_country', '5g_channel', '5g_htmode', '5g_irq_affinity']) {
		assert(byName.has(name), 'missing field ' + name);
	}
	const irq = byName.get('5g_irq_affinity');
	assert.equal(irq.ucisection, 'ac2100_5g');
	assert.equal(irq.ucioption, 'irq_affinity');
	const steering = byName.get('bandsteering');
	const network = map.sections.find(s => s.kind === form.GridSection);
	const disabled = network.fields.find(f => f.name === 'disabled');
	assert.equal(disabled.enabled, '0');
	assert.equal(disabled.disabled, '1');
	assert.equal(disabled.default, '0');
	assert.equal(disabled.rmempty, false);
	for (const [value, expected] of [['true', '1'], ['on', '1'], ['yes', '1'], ['1', '1'],
		['false', '0'], ['off', '0'], ['no', '0'], ['0', '0']]) {
		wireless.ac2100_2g.bandsteering = '1';
		wireless.ac2100_5g.bandsteering = value;
		wireless.ac2100_5g.irq_affinity = value;
		wireless.ac2100_5g.disabled = value;
		wireless.ac2100_ap5g.disabled = value;
		assert.equal(disabled.load('ac2100_ap5g'), expected);
		assert.equal(disabled.textvalue('ac2100_ap5g'), expected === '1' ? '已停用' : '已启用');
		assert.equal(steering.load(section.id), expected);
		assert.equal(irq.load(section.id), expected);
		assert.equal(byName.get('5g_disabled').load(section.id), expected);
	}
	const threshold5 = byName.get('steer_rssi_5g');
	assert(threshold5, 'missing 5 GHz threshold');
	assert.equal(threshold5.ucisection, 'ac2100_5g');
	assert.equal(threshold5.ucioption, 'steer_rssi');

	const domIds = new Set(fields.map(f => 'cbid.wireless.' + section.id + '.' + f.name));
	for (const field of fields) {
		for (const deps of field.deps) {
			for (const key of Object.keys(deps)) {
				// LuCI's AbstractValue.transformDepList(): explicit dots are
				// full option IDs, otherwise ucisection (which only affects
				// reading/writing) overrides the rendered section id.
				const target = key.includes('.') ? 'cbid.' + key :
					'cbid.wireless.' + (field.ucisection || section.id) + '.' + key;
				assert(domIds.has(target), field.name + ' depends on missing ' + target);
			}
		}
	}

	// Model the exact dependency IDs added by the fix.
	const depsOf = name => byName.get(name).deps.map(d => Object.keys(d)[0]);
	assert.deepEqual(depsOf('5g_country'), ['wireless.ac2100_2g.5g_disabled']);
	assert.deepEqual(depsOf('5g_channel'), ['wireless.ac2100_2g.5g_disabled']);
	assert.deepEqual(depsOf('5g_htmode'), ['wireless.ac2100_2g.5g_disabled']);
	assert.deepEqual(depsOf('steer_rssi_5g'), ['wireless.ac2100_2g.bandsteering']);

	console.log('ui dependency tests passed');
})().catch(err => { console.error(err); process.exit(1); });
