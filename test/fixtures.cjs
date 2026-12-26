const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');

const bundled = path.join(__dirname, '..', 'build', 'mkvtoolnix', 'mkvmerge.exe');
const exe = process.env.MKVMERGE || (require('node:fs').existsSync(bundled) ? bundled :
	path.join(process.env.ProgramFiles || 'C:\\Program Files', 'MKVToolNix', 'mkvmerge.exe'));
const bin = path.join(__dirname, '..', 'build', 'ffmpeg', 'bin');
const hybrid = {
	ffmpeg: path.join(bin, 'ffmpeg.exe'), ffprobe: path.join(bin, 'ffprobe.exe'),
	mkvpropedit: path.join(path.dirname(bundled), 'mkvpropedit.exe')
};
const ffmpeg = (...args) => execFileSync(hybrid.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-nostdin', ...args], { windowsHide: true });

async function fixture() {
	const base = await fs.mkdtemp(path.join(os.tmpdir(), 'merger-test-'));
	const root = path.join(base, 'Сезон 1');
	const a = path.join(root, 'Озвучки', 'Студия A');
	const b = path.join(root, 'Озвучки', 'Студия B');
	const sub = path.join(root, 'Субтитры');
	for (const dir of [a, b, sub]) await fs.mkdir(dir, { recursive: true });
	const srt = path.join(sub, 'Серия 1.ru.srt');
	await fs.writeFile(srt, '1\n00:00:00,000 --> 00:00:00,900\nПривет!\n\n');
	await fs.writeFile(path.join(sub, 'Серия 1.en.srt'), '1\n00:00:00,000 --> 00:00:00,900\nHello!\n\n');
	ffmpeg('-f', 'lavfi', '-i', 'color=c=red:size=160x90:r=25:duration=1',
		'-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-i', srt,
		'-c:v', 'mpeg4', '-c:a', 'aac', '-c:s', 'srt', '-metadata:s:a:0', 'language=jpn',
		'-metadata:s:s:0', 'language=rus', path.join(root, 'Серия 1.mkv'));
	ffmpeg('-f', 'lavfi', '-i', 'sine=frequency=555:duration=1', path.join(a, 'Серия 1.flac'));
	ffmpeg('-f', 'lavfi', '-i', 'sine=frequency=880:duration=1', '-c:a', 'ac3', path.join(b, 'Серия 1.ac3'));
	for (const name of ['10', '2']) {
		for (const file of [path.join(root, 'Серия 1.mkv'), path.join(a, 'Серия 1.flac'), path.join(b, 'Серия 1.ac3'),
			srt, path.join(sub, 'Серия 1.en.srt')]) {
			await fs.copyFile(file, file.replace('Серия 1.', 'Серия ' + name + '.'));
		}
	}
	return { base, root, a, b, sub };
}

module.exports = { exe, ffmpeg, fixture, hybrid };
