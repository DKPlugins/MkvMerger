'use strict';

// Reproducible Windows x64 build. Verify the official archive before extracting any files.
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const version = '104.0';
const archive = 'mkvtoolnix-64-bit-' + version + '.zip';
const base = 'https://mkvtoolnix.download/windows/releases/' + version + '/';
// https://mkvtoolnix.download/windows/releases/104.0/sha256sums.txt
const sha256 = '74fc4c80a3c0dae127b6a392ede5f87ec5a24108c3709a1f1ec2cb1360087d78';
const dir = path.join(__dirname, '..', 'build');
fs.mkdirSync(dir, { recursive: true });
const file = path.join(dir, archive);
function verified() {
	return fs.existsSync(file) && createHash('sha256').update(fs.readFileSync(file)).digest('hex') === sha256;
}
const options = { cwd: dir, stdio: 'inherit', windowsHide: true };
if (!verified()) {
	execFileSync('curl.exe', ['--fail', '--location', '--retry', '2', '--output', archive, base + archive], options);
	if (!verified()) throw new Error('Не совпадает SHA-256 дистрибутива MKVToolNix.');
}
execFileSync('tar.exe', ['-xf', archive, 'mkvtoolnix/mkvmerge.exe', 'mkvtoolnix/doc/COPYING.txt',
	'mkvtoolnix/doc/README.txt', 'mkvtoolnix/locale/ru/LC_MESSAGES/mkvtoolnix.mo'], options);
execFileSync(path.join(dir, 'mkvtoolnix', 'mkvmerge.exe'), ['--version'], options);
