// SPDX-License-Identifier: GPL-2.0-only
// Run with node tests/rpc.js ucode (or a qemu-mipsel + ucode command).
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { resolve } = require('node:path');
const { tmpdir } = require('node:os');
const { execFileSync } = require('node:child_process');

const [program, ...args] = process.argv.slice(2);
assert(program, 'Pass a ucode interpreter and module paths');
const root = resolve(__dirname, '../root');
const acl = require(root + '/usr/share/rpcd/acl.d/luci-app-ac2100-hnat.json')['luci-app-ac2100-hnat'];
const menu = require(root + '/usr/share/luci/menu.d/luci-app-ac2100-hnat.json');
assert.deepEqual(acl.read, { ubus: { 'luci.ac2100-hnat': ['status'] } });
assert.deepEqual(acl.write, { ubus: { 'luci.ac2100-hnat': ['apply', 'recover'] } });
const base = 'admin/network/ac2100-hnat';
assert.equal(menu[base].action.type, 'firstchild');
assert.equal(menu[base].depends?.acl, undefined);
assert.deepEqual(menu[base + '/overview'].depends.acl, ['luci-app-ac2100-hnat']);
assert.equal(menu[base + '/overview'].action.path, 'ac2100-hnat/overview');

const dir = fs.mkdtempSync(resolve(tmpdir(), 'hnat-rpc-'));
const write = (path, data) => fs.writeFileSync(resolve(dir, path), data);
const read = path => fs.readFileSync(resolve(dir, path), 'utf8');
const run = (method, input, fault = '') => JSON.parse(execFileSync(program,
	[...args, dir + '/test.uc', 'call', method, fault],
	{ input: JSON.stringify(input || {}) + '\n', encoding: 'utf8' }));
const status = () => run('status');
const apply = (mode, fullcone, revision, fault) => run('apply', {mode, fullcone, revision}, fault);

// Execute the installed RPC logic with real UCI files in a private directory.
// Stub the fixed commands at their boundaries, never run them on the host.
const stubs = `
const testdir = ` + JSON.stringify(dir + '/') + `;
const fault = ARGV[2];
let reloaded = false;
function mockCommand(command) {
	if (index(command, 'fw4 reload') >= 0) {
		reloaded = true;
		if (fault == 'concurrent' || fault == 'pending') {
			let edit = cursor(testdir, testdir+'delta');
			assert(edit.set('firewall', edit.get_first('firewall', 'defaults'), 'input', 'DROP'));
			assert(edit.save('firewall'));
			return fault == 'concurrent' ? 1 : 0;
		}
		if (fault == 'persisted' || fault == 'same-key') {
			let other = cursor(testdir, testdir+'delta');
			assert(other.load(testdir+'firewall'));
			let section = other.get_first('firewall', 'defaults');
			if (fault == 'same-key')
				assert(other.set('firewall', section, 'flow_offloading', 'true'));
			else
				assert(other.set('firewall', section, 'input', 'DROP'));
			assert(other.commit('firewall'));
			return 1;
		}
		if (fault == 'firewall' && cursor(testdir, testdir+'delta').get('firewall', '@defaults[0]', 'flow_offloading') == '1')
			return 1;
		if (fault == 'rollback')
			return 1;
		fs.writefile(testdir+'reloaded', '1');
	}
	else if (index(command, 'fw4 restart') >= 0)
		fs.writefile(testdir+'rebuilt', '1');
	else if (index(command, 'hnat start') >= 0) {
		if (fault == 'start')
			return 1;
		fs.writefile(testdir+'enable', '1');
	}
	else if (index(command, 'hnat stop') >= 0)
		fs.writefile(testdir+'enable', '0');
	else
		die('Unexpected command');
	return 0;
}
function mockNft(command) {
	let candidate = index(command, 'fw4 print') >= 0;
	let data = [];
	if (fault == 'conflict' && candidate)
		push(data, { flowtable: { family: 'ip', table: 'custom', name: 'foo' } });
	if (!candidate) {
		let c = cursor(testdir, testdir+'delta');
		assert(c.load(testdir+'firewall'));
		let old = index(['1', 'yes', 'true', 'on'], c.get('firewall', '@defaults[0]', 'flow_offloading')) >= 0;
		if ((fault == 'post' && reloaded) || (fault == 'repair' && !fs.stat(testdir+'rebuilt')))
			push(data, { flowtable: { family: 'inet', table: 'fw4', name: 'dynamic_extra', handle: 42, dev: 'lo' } });
		else if (old)
			push(data, { flowtable: { family: 'inet', table: 'fw4', name: 'ft', dev: ['lan1', 'wan'] } });
		if (fault == 'external')
			push(data, { flowtable: { family: 'ip', table: 'custom', name: 'foo', handle: 42 } });
	}
	return {
		read: () => sprintf('%J', { nftables: data }),
		close: () => fault == 'probe' && candidate ? 1 : 0
	};
}
`;
try {
	fs.mkdirSync(dir + '/delta');
	const source = fs.readFileSync(root + '/usr/libexec/rpcd/luci.ac2100-hnat', 'utf8')
		.replaceAll('cursor()', "cursor(testdir, testdir+'delta')")
		.replaceAll("'/etc/config/", "testdir+'")
		.replaceAll("'/tmp/.uci/", "testdir+'delta/")
		.replaceAll("'/var/run/", "testdir+'")
		.replace("'/sys/module/mtkhnat/parameters/enable'", "testdir+'enable'")
		.replace("'/sys/kernel/debug/ac2100_hnat/status'", "testdir+'status'")
		.replaceAll('fs.popen(', 'mockNft(')
		.replaceAll('system(', 'mockCommand(')
		.replace("import { cursor } from 'uci';", "import { cursor } from 'uci';\n" + stubs);
	assert(!/\/sys\/|\/etc\/config\/|\/var\/run\/|\/tmp\/\.uci\/|\bcursor\(\)|\b(system|popen)\(/.test(source));
	write('test.uc', source);
	write('ac2100_hnat', "config ac2100_hnat 'main'\n option enabled 'off'\n");
	write('firewall', "config defaults\n option flow_offloading 'yes'\n option fullcone6 '1'\n option input 'REJECT'\n");
	write('enable', '0');
	write('status', 'port 3 rai0 ap\nport 4 apclii0 apcli\nbad 1\nactive 0\next_drop 9007199254740993\n');
	const base = status();
	assert.equal(base.config.revision, '0100');
	assert.deepEqual(base.driver.counters, { ext_drop: '9007199254740993' });
	assert.deepEqual(base.driver.ports[1], { name: 'apclii0', role: 'apcli' });
	assert.equal(apply('other', '1', '0100').error, 'invalid');
	assert.equal(apply('hnat', 'bad', '0100').error, 'invalid');
	assert.equal(apply('off', '0', '0000').error, 'stale');
	write('delta/firewall', "firewall.cfg000000.input='ACCEPT'\n");
	assert.equal(apply('hnat', '1', '0100').error, 'pending');
	fs.unlinkSync(dir + '/delta/firewall');
	for (const fault of ['probe', 'conflict', 'post', 'start']) {
		const result = apply('hnat', '1', '0100', fault);
		assert.equal(result.error, fault === 'post' ? 'conflict' : fault);
		assert.equal(result.config_restored, true);
		assert.equal(result.restored, fault !== 'post');
		if (fault === 'post') {
			assert.equal(result.missing_fw4, true);
			assert.deepEqual(result.conflicts, ['inet fw4 dynamic_extra']);
		}
		if (fault === 'conflict')
			assert.deepEqual(result.conflicts, ['ip custom foo']);
		assert.equal(status().config.revision, '0100');
		assert.match(read('firewall'), /flow_offloading 'yes'/);
		assert.doesNotMatch(read('firewall'), /flow_offloading_hw |fullcone /);
		assert.equal(read('enable'), '0');
		if (fault === 'probe' || fault === 'conflict')
			assert(!fs.existsSync(dir + '/reloaded'));
	}
	for (const fault of ['concurrent', 'pending']) {
		assert.deepEqual(apply('hnat', '1', '0100', fault), {
			error: fault === 'pending' ? 'pending' : 'firewall', config_restored: true, restored: false, pending: true
		});
		assert.match(read('delta/firewall'), /DROP/);
		assert.match(read('firewall'), /input 'REJECT'/);
		assert.equal(status().config.revision, '0100');
		fs.unlinkSync(dir + '/delta/firewall');
	}
	assert.equal(apply('hnat', '1', '0100', 'persisted').config_restored, true);
	assert.match(read('firewall'), /input 'DROP'/);
	write('firewall', read('firewall').replace("input 'DROP'", "input 'REJECT'"));
	assert.equal(apply('hnat', '1', '0100', 'same-key').config_restored, false);
	assert.match(read('firewall'), /flow_offloading 'true'/);
	assert.doesNotMatch(read('firewall'), /flow_offloading_hw |fullcone /);
	const flowtable = run('status', {}, 'repair').tables.recovery;
	assert.equal(flowtable, 'inet fw4 dynamic_extra#42');
	const recover = (revision, name, fault = 'repair') => run('recover', {revision, flowtable: name}, fault);
	assert.equal(recover('0000', flowtable).error, 'stale');
	assert.equal(recover('0100', 'inet fw4 dynamic_extra#99').error, 'stale');
	assert.equal(recover('0100', flowtable, 'external').error, 'stale');
	assert(!fs.existsSync(dir + '/rebuilt'));
	assert.equal(recover('0100', flowtable).tables.fw4, true);
	assert.equal(recover('0100', flowtable).error, 'stale');
	assert.equal(apply('hnat', '1', '0100').config.revision, '1001');
	assert.equal(read('enable'), '1');
	assert.deepEqual(apply('software', '0', '1001', 'firewall'), {error: 'firewall', restored: true, config_restored: true});
	assert.equal(read('enable'), '1');
	assert.equal(apply('software', '0', '1001').config.revision, '0100');
	assert.equal(read('enable'), '0');
	assert.equal(apply('off', '0', '0100').config.revision, '0000');
	assert.deepEqual(apply('software', '0', '0000', 'rollback'), {error: 'firewall', restored: false, config_restored: true});
	assert.match(read('firewall'), /fullcone6 '1'/);
	assert.match(read('firewall'), /input 'REJECT'/);
	console.log('PASS rpcd ACL/menu, counter parsing, pending edits, stale revision, three modes, pre/post flowtable checks, restore and rollback failure');
}
finally {
	fs.rmSync(dir, {recursive: true, force: true});
}
