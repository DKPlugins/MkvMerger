'use strict';

// Only extract the pinned Windows x64 archives after checking their SHA-256 digests.
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const dir = path.join(__dirname, '..', 'build');
fs.mkdirSync(dir, { recursive: true });
const options = { cwd: dir, stdio: 'inherit', windowsHide: true };
function download(url, sha256) {
	const file = path.join(dir, path.basename(url));
	const verified = () => fs.existsSync(file) && createHash('sha256').update(fs.readFileSync(file)).digest('hex') === sha256;
	if (!verified()) {
		execFileSync('curl.exe', ['--fail', '--location', '--retry', '2', '--output', file, url], options);
		if (!verified()) throw new Error('Не совпадает SHA-256 для ' + path.basename(file));
	}
	return file;
}

// https://mkvtoolnix.download/windows/releases/104.0/sha256sums.txt
const mkv = download('https://mkvtoolnix.download/windows/releases/104.0/mkvtoolnix-64-bit-104.0.zip',
	'74fc4c80a3c0dae127b6a392ede5f87ec5a24108c3709a1f1ec2cb1360087d78');
execFileSync('tar.exe', ['-xf', mkv, 'mkvtoolnix/mkvmerge.exe', 'mkvtoolnix/mkvpropedit.exe', 'mkvtoolnix/doc/COPYING.txt',
	'mkvtoolnix/doc/README.txt', 'mkvtoolnix/locale/ru/LC_MESSAGES/mkvtoolnix.mo'], options);

// https://github.com/GyanD/codexffmpeg/releases/tag/9.1
const prefix = 'ffmpeg-9.1-essentials_build';
const ff = download('https://github.com/GyanD/codexffmpeg/releases/download/9.1/' + prefix + '.zip',
	'b9bbbb3acece000cbeec994f856649354e52c773807841e78908374b24d658fd');
fs.mkdirSync(path.join(dir, 'ffmpeg'), { recursive: true });
execFileSync('tar.exe', ['-xf', ff, '-C', 'ffmpeg', '--strip-components', '1',
	...['bin/ffmpeg.exe', 'bin/ffprobe.exe', 'LICENSE', 'README.txt'].map(file => prefix + '/' + file)], options);
for (const tool of ['mkvtoolnix/mkvmerge', 'mkvtoolnix/mkvpropedit', 'ffmpeg/bin/ffmpeg', 'ffmpeg/bin/ffprobe']) {
	const args = tool.startsWith('ffmpeg/') ? ['-version'] : ['--version'];
	console.log(execFileSync(path.join(dir, tool + '.exe'), args, { windowsHide: true, encoding: 'utf8' }).split('\n')[0]);
}
