// SPDX-License-Identifier: GPL-2.0-only
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { resolve } = require('node:path');
const { tmpdir } = require('node:os');
const { execFileSync } = require('node:child_process');
const [program, ...args] = process.argv.slice(2);
assert(program, 'Pass a ucode interpreter and module paths');
const root = resolve(__dirname, '../root');
const acl = require(root + '/usr/share/rpcd/acl.d/luci-app-ac2100-hnat.json')['luci-app-wrtbwmon'];
const menu = require(root + '/usr/share/luci/menu.d/luci-app-ac2100-hnat.json');
assert.deepEqual(acl.read, {
	ubus: { 'luci.wrtbwmon': ['get_db_raw'], 'luci-rpc': ['getHostHints'] }, uci: ['wrtbwmon']
});
assert.deepEqual(acl.write, { ubus: { 'luci.wrtbwmon': ['remove_db'] }, uci: ['wrtbwmon'] });
const base = 'admin/network/ac2100-hnat';
assert.deepEqual(Object.keys(menu).filter(k => menu[k].title), [base, base + '/overview', base + '/traffic', base + '/config']);
for (const tab of ['traffic', 'config']) {
	assert.deepEqual(menu[base + '/' + tab].depends.acl, ['luci-app-wrtbwmon']);
	assert.equal(menu[base + '/' + tab].action.path, 'ac2100-hnat/' + tab);
}
for (const suffix of ['', '/details', '/config'])
	assert.deepEqual(menu['admin/network/usage' + suffix].action,
		{ type: 'alias', path: base + (suffix === '/config' ? '/config' : '/traffic') });

const dir = fs.mkdtempSync(resolve(tmpdir(), 'wrtbwmon-'));
const write = (path, data) => fs.writeFileSync(resolve(dir, path), data);
const read = path => fs.readFileSync(resolve(dir, path), 'utf8');
const run = (method, input, fault = '') => JSON.parse(execFileSync(program,
	[...args, dir + '/test.uc', method ? 'call' : 'list', method || '', fault],
	{ input: JSON.stringify(input || {}) + '\n', encoding: 'utf8' }));
const stats = () => run('get_db_raw');
const header = 'v1 1 1 br-lan 1234 10000 1 30\n';
const snapshot = header + '192.168.1.2 12 23 9007199254740993 100 1 9 1\n' +
	'2001:db8::1 51 888 0 0 1 5 0\nother 0 7 121 123 2 8 0\n';
try {
	// Real UCI and byte parser. Replace only the debugfs write side effect.
	const src = fs.readFileSync(root + '/usr/libexec/rpcd/luci.wrtbwmon', 'utf8')
		.replace("const meter = '/sys/kernel/debug/ac2100_hnat/traffic';",
			'const testdir = ' + JSON.stringify(dir + '/') + ';\n' +
			"const meter = testdir + 'traffic';\n" +
			"function resetMeter(cmd) {\n" +
			"  if (ARGV[2] == 'fail' || cmd !== 'reset 1234\\n') return -1;\n" +
			"  fs.writefile(meter, 'v1 1 1 br-lan 5678 10100 0 30\\n');\n" +
			"  return length(cmd);\n}")
		.replace("cursor()", "cursor(testdir, testdir + 'delta')")
		.replaceAll("'/etc/config/", "testdir + '")
		.replace("'/sys/class/net/'", "testdir")
		.replace('fs.writefile(meter, command)', 'resetMeter(command)');
	assert.doesNotMatch(src, /\/sys\/|\/etc\/config\//);
	write('test.uc', src);
	fs.mkdirSync(dir + '/delta');
	const config = fs.readFileSync(root + '/etc/config/wrtbwmon', 'utf8');
	write('wrtbwmon', config);
	assert.deepEqual(run(), { get_db_raw: {}, remove_db: { session: '' } });
	assert.deepEqual(stats(), { enabled: false, hosts: [] });
	write('wrtbwmon', config.replace("enabled '0'", "enabled '1'"));
	assert.equal(stats().error, 'driver');
	write('traffic', 'v1 0 0 - 1234 5678 0 30\n');
	assert.equal(stats().error, 'service');
	write('traffic', snapshot.replace('br-lan', 'lan1'));
	assert.equal(stats().error, 'service');
	write('traffic', snapshot);
	assert.equal(stats().present, false);
	write('br-lan', '');
	const data = stats();
	assert(data.present && data.active && data.enabled);
	assert.equal(data.hosts[0].ppe_up, '9007199254740993');
	assert.equal(data.hosts[1].ip, '2001:db8::1');
	assert.equal(data.hosts[2].ppe_down, '123');
	assert.equal(data.used, 1);
	assert.equal(data.capacity, 30);
	const full = Array.from({length: 128}, (_, i) => '192.168.1.' + (i + 1) +
		' 1234 4321 9007199254740993 9876543210123 1 9 0\n').join('');
	write('traffic', header + full + 'other 0 1 2 3 4 5 0\n');
	assert.equal(stats().hosts.length, 129);
	write('firewall', "config defaults\n\toption flow_offloading '1'\n");
	write('traffic', snapshot.replace('v1 1 1', 'v1 1 0'));
	assert.equal(stats().software, true);
	for (const bad of ['', 'v2\n', header + 'truncated\n', header + '192.168.1.2 1 2 3 4 0 0 5\n'.repeat(130)]) {
		write('traffic', bad);
		assert.equal(stats().error, 'invalid');
	}
	write('traffic', snapshot);
	for (const session of [1234, '', 'bad', '1234\nstop'])
		assert.equal(run('remove_db', {session}).error, 'stale');
	assert.equal(run('remove_db', {session: '1234'}, 'fail').error, 'reset');
	assert.equal(read('traffic'), snapshot);
	const after = run('remove_db', {session: '1234'});
	assert.equal(after.session, '5678');
	assert.deepEqual(after.hosts, []);
	assert.equal(run('remove_db', {session: '1234'}).error, 'stale');
	console.log('PASS wrtbwmon RPC, UCI, ACL, 64-bit counters, session and failure handling');
} finally {
	fs.rmSync(dir, {recursive: true, force: true});
}
