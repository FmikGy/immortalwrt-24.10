// SPDX-License-Identifier: GPL-2.0-only
'use strict';

const assert = require('node:assert/strict');
const board = process.argv[3];
assert(['xiaomi_mi-router-ac2100', 'xiaomi_redmi-router-ac2100'].includes(board));
const info = JSON.parse(require('node:fs').readFileSync(process.argv[2], 'utf8'));
assert.equal(info.compat_version, '1.1');
assert.deepEqual(info.new_supported_devices, [board.replace('_', ',')]);
assert.equal(info.version.target, 'ramips/mt7621');
assert.equal(info.version.board, board);
