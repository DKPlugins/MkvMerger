const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { scan, inspect } = require('../src/library');
const { identify, merge } = require('../src/merge');
const { exe, ffmpeg, fixture, hybrid } = require('./fixtures.cjs');

async function setup(t) {
	const { base, root, a, b, sub } = await fixture();
	t.after(() => fs.rm(base, { recursive: true, force: true }));
	const dir = path.join(base, 'Тест');
	await fs.mkdir(dir);
	return {
		dir, video: path.join(root, 'Серия 1.mkv'), srt: path.join(sub, 'Серия 1.ru.srt'),
		flac: path.join(a, 'Серия 1.flac'), ac3: path.join(b, 'Серия 1.ac3')
	};
}

async function collect(dir, selection, tools = hybrid) {
	const library = await scan(dir);
	await inspect(library, file => identify(exe, file));
	assert.deepEqual(library.warnings, []);
	const events = [];
	const result = await merge(library, selection, exe, new AbortController().signal, e => events.push(e), tools);
	return { result, events, output: library.output };
}

test('FFmpeg сохраняет главы, вложения, задержку MKA, порядок, названия и флаги дорожек', async t => {
	const { dir, video, flac, ac3, srt } = await setup(t);
	const chapters = path.join(dir, 'chapters.txt');
	await fs.writeFile(chapters, ';FFMETADATA1\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=0\nEND=900\ntitle=Начало\n');
	ffmpeg('-i', video, '-i', chapters, '-map', '0', '-map_chapters', '1', '-c', 'copy',
		'-attach', chapters, '-metadata:s:t', 'mimetype=text/plain', path.join(dir, '1.mkv'));
	ffmpeg('-i', flac, '-i', ac3, '-map', '0:a', '-map', '1:a', '-c', 'copy',
		'-metadata:s:a:1', 'title=Вторая', '-disposition:a:1', 'default', '-output_ts_offset', '0.25',
		path.join(dir, '1.mka'));
	ffmpeg('-i', srt, '-c', 'copy', '-disposition:s', 'default+forced', '-f', 'matroska',
		'-attach', srt, '-metadata:s:t', 'mimetype=text/plain', path.join(dir, '1.mks'));
	const { result, events, output } = await collect(dir, { audio: [0, 1], subtitles: [0, 1] });
	assert.equal(result.done, 1, JSON.stringify(events));
	assert.equal(result.fallbacks, 0, JSON.stringify(events));
	const out = path.join(output, '1.mkv');
	const { tracks, attachments, chapters: saved } = JSON.parse(execFileSync(exe, ['-J', out], { windowsHide: true }));
	assert.deepEqual(tracks.slice(1, 4).map(t => t.codec), ['FLAC', 'AC-3', 'AAC']);
	assert.deepEqual(tracks.slice(1, 5).map(t => t.properties.default_track), [true, false, false, false]);
	assert.equal(tracks[1].properties.minimum_timestamp, 250000000);
	assert.equal(tracks[1].properties.track_name, 'Тест');
	assert.equal(tracks[2].properties.track_name, 'Вторая');
	assert.equal(tracks[3].properties.language, 'jpn');
	assert.equal(tracks[3].properties.language_ietf, 'ja');
	assert.equal(tracks[4].properties.forced_track, true);
	assert.equal(tracks[5].properties.language, 'rus');
	assert.equal(tracks[5].properties.language_ietf, 'ru');
	assert.equal(saved[0].num_entries, 1);
	assert.deepEqual(attachments.map(a => a.file_name), ['chapters.txt', 'Серия 1.ru.srt']);
	const silent = await collect(dir, { audio: [], subtitles: [1] });
	assert.equal(silent.result.done, 1, JSON.stringify(silent.events));
	assert.equal(silent.result.fallbacks, 0, JSON.stringify(silent.events));
	const next = await identify(exe, path.join(output, '1 (2).mkv'));
	assert.deepEqual(next.tracks.map(t => t.type), ['video', 'subtitles']);
});

test('Гибрид сохраняет обложки PNG/JPEG и региональные метки при перестановке озвучек', async t => {
	const { dir, video, flac } = await setup(t);
	const cover = path.join(dir, 'cover.png');
	const small = path.join(dir, 'small_cover.jpg');
	ffmpeg('-f', 'lavfi', '-i', 'color=green:s=40x40:d=1', '-frames:v', '1', cover);
	ffmpeg('-f', 'lavfi', '-i', 'color=red:s=32x32:d=1', '-frames:v', '1', small);
	execFileSync(exe, ['-q', '-o', path.join(dir, '1.mkv'), '--attach-file', cover, '--attach-file', small,
		'--language', '1:pt-BR', video, '--language', '0:pt-PT', flac], { windowsHide: true });
	const { result, events, output } = await collect(dir, { audio: [1, 0], subtitles: [] });
	assert.equal(result.done, 1, JSON.stringify(events));
	assert.equal(result.fallbacks, 0, JSON.stringify(events));
	const out = path.join(output, '1.mkv');
	const { tracks, attachments } = await identify(exe, out);
	assert.deepEqual(tracks.map(t => t.type), ['video', 'audio', 'audio']);
	assert.deepEqual(tracks.slice(1).map(t => t.properties.language_ietf), ['pt-PT', 'pt-BR']);
	assert.deepEqual(tracks.slice(1).map(t => t.codec), ['FLAC', 'AAC']);
	assert.deepEqual(attachments.map(a => a.file_name), ['cover.png', 'small_cover.jpg']);
	for (const [i, file] of [cover, small].entries()) {
		const bytes = ffmpeg('-i', out, '-map', '0:v:' + (i + 1), '-c', 'copy', '-frames:v', '1', '-f', 'image2pipe', '-');
		assert.deepEqual(bytes, await fs.readFile(file));
	}
	assert.deepEqual(await fs.readdir(output), ['1.mkv']);
});

test('Только серия с mov_text из MP4 переходит на mkvmerge', async t => {
	const { dir, video } = await setup(t);
	ffmpeg('-i', video, '-map', '0', '-c', 'copy', '-c:s', 'mov_text', path.join(dir, '1.mp4'));
	await fs.copyFile(video, path.join(dir, '2.mkv'));
	const { result, events, output } = await collect(dir, { audio: [0], subtitles: [0] });
	assert.equal(result.done, 2, JSON.stringify(events));
	assert.equal(result.fallbacks, 1, JSON.stringify(events));
	assert.match(events.find(e => e.name === '1.mkv').detail, /mkvmerge.*mov_text/);
	assert.equal(events.find(e => e.name === '2.mkv').engine, 'FFmpeg');
	assert.deepEqual((await fs.readdir(output)).sort(), ['1.mkv', '2.mkv']);
	assert.equal((await identify(exe, path.join(output, '1.mkv'))).tracks[2].type, 'subtitles');
});

test('Ошибка mkvpropedit удаляет промежуточную сборку и сохраняет старый файл', async t => {
	const { dir, video } = await setup(t);
	await fs.copyFile(video, path.join(dir, '1.mkv'));
	const prior = path.join(dir, path.basename(dir), '1.mkv');
	await fs.mkdir(path.dirname(prior));
	await fs.writeFile(prior, 'keep');
	const { result, events, output } = await collect(dir, { audio: [0], subtitles: [] },
		{ ...hybrid, mkvpropedit: path.join(dir, 'missing-mkvpropedit.exe') });
	assert.equal(result.done, 1, JSON.stringify(events));
	assert.equal(result.fallbacks, 1);
	assert.match(events.at(-1).detail, /missing-mkvpropedit/);
	assert.equal(await fs.readFile(prior, 'utf8'), 'keep');
	assert.deepEqual((await fs.readdir(output)).sort(), ['1 (2).mkv', '1.mkv']);
});

test('Отказ FFmpeg при извлечении обложки не оставляет временные файлы', async t => {
	const { dir, video } = await setup(t);
	const cover = path.join(dir, 'cover.png');
	ffmpeg('-f', 'lavfi', '-i', 'color=blue:s=32x32:d=1', '-frames:v', '1', cover);
	execFileSync(exe, ['-q', '-o', path.join(dir, '1.mkv'), '--attach-file', cover, video], { windowsHide: true });
	const { result, events, output } = await collect(dir, { audio: [0], subtitles: [] },
		{ ...hybrid, ffmpeg: path.join(dir, 'missing-ffmpeg.exe') });
	assert.equal(result.fallbacks, 1, JSON.stringify(events));
	assert.equal(result.done, 1);
	assert.deepEqual(await fs.readdir(output), ['1.mkv']);
	assert.equal((await identify(exe, path.join(output, '1.mkv'))).attachments[0].file_name, 'cover.png');
});

test('Остановка при переключении движка отменяет повтор и не публикует файл', async t => {
	const { dir, video } = await setup(t);
	await fs.copyFile(video, path.join(dir, '1.mkv'));
	const library = await scan(dir);
	await inspect(library, file => identify(exe, file));
	const controller = new AbortController();
	const result = await merge(library, { audio: [0], subtitles: [] }, exe, controller.signal, event => {
		if (event.status === 'running' && event.detail) controller.abort();
	}, { ...hybrid, mkvpropedit: path.join(dir, 'missing-mkvpropedit.exe') });
	assert.equal(result.cancelled, true);
	assert.equal(result.done + result.failed, 0);
	assert.deepEqual(await fs.readdir(library.output), []);
});
