const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { scan, describe, inspect, groupFiles } = require('../src/library');
const { identify, buildPlan, mkvmergeArgs, selectTracks, merge } = require('../src/merge');
const { exe, ffmpeg, fixture, hybrid } = require('./fixtures.cjs');

const signal = () => new AbortController().signal;
const noop = () => {};
async function setup(t) {
	const dirs = await fixture();
	t.after(() => fs.rm(dirs.base, { recursive: true, force: true }));
	const library = await scan(dirs.root);
	await inspect(library, file => identify(exe, file));
	return { ...dirs, library };
}

test('Сортировка серий, языки рядом с видео, несколько субтитров для одного фильма', () => {
	const videos = ['1.mkv', '2.MKV', '10.m2ts'];
	const files = ['10.srt', '10.en.srt', '1.srt', '2.srt', '1.en.srt', '2.en.srt'];
	assert.deepEqual(groupFiles(videos, files).map(g => g.files),
		[['1.en.srt', '2.en.srt', '10.en.srt'], ['1.srt', '2.srt', '10.srt']]);
	assert.deepEqual(groupFiles(videos, ['dub 10.ac3', 'dub 2.ac3', 'dub 1.ac3'])[0].files,
		['dub 1.ac3', 'dub 2.ac3', 'dub 10.ac3']);
	assert.equal(groupFiles(['movie.mkv'], ['signs.ass', 'full.srt']).length, 2);
});

test('Запрещены дубликаты, пустой набор и неполные папки', () => {
	const choices = { audio: [{}, { disabled: true }], subtitles: [] };
	for (const audio of [[0, 0], [1], [3], []]) {
		assert.throws(() => selectTracks(choices, { audio, subtitles: [] }));
	}
});

test('Учитываются реальные ID, в том числе у MKA с несколькими дорожками', async () => {
	const plan = await buildPlan('movie.mkv', { tracks: [{ type: 'video', id: 3 }, { type: 'audio', id: 6 }] },
		{ audio: [{ files: ['dub.mka'], name: 'A' }, { embedded: 0 }], subtitles: [] }, 0,
		async () => ({ tracks: [{ id: 4, type: 'audio' }, { id: 8, type: 'audio' }] }));
	const args = mkvmergeArgs(plan);
	assert.equal(args[1], '0:3,1:4,1:8,0:6');
	assert.ok(args.includes('4:1') && args.includes('8:0') && args.includes('6:0'));
});

test('MKV — B, A, оригинал и два SRT, без удаления старых файлов', async t => {
	const { library } = await setup(t);
	const view = describe(library);
	assert.deepEqual(view.videos, ['Серия 1.mkv', 'Серия 2.mkv', 'Серия 10.mkv']);
	assert.deepEqual(view.audio.map(item => item.format), ['FLAC', 'AC3', 'AAC']);
	assert.equal(view.subtitles.length, 3);
	await fs.mkdir(library.output);
	const previous = path.join(library.output, view.videos[0]);
	await fs.writeFile(previous, 'older');
	await fs.writeFile(path.join(library.output, 'keep.srt'), 'keep');
	const events = [];
	const res = await merge(library, { audio: [1, 0, 2], subtitles: [1, 0] }, exe, signal(), e => events.push(e));
	assert.equal(res.done, 3, JSON.stringify(events));
	assert.equal(res.failed, 0);
	assert.equal(await fs.readFile(previous, 'utf8'), 'older');
	assert.equal((await scan(library.root)).choices.subtitles.length, 2);
	for (const { name } of events.filter(e => e.name)) {
		const { tracks } = await identify(exe, path.join(library.output, name));
		assert.deepEqual(tracks.map(t => t.type), ['video', 'audio', 'audio', 'audio', 'subtitles', 'subtitles']);
		assert.deepEqual(tracks.slice(1, 4).map(t => t.codec), ['AC-3', 'FLAC', 'AAC']);
		assert.deepEqual(tracks.slice(1, 4).map(t => t.properties.default_track), [true, false, false]);
		assert.match(tracks[4].properties.track_name, /ru$/);
		assert.match(tracks[5].properties.track_name, /en$/);
	}
});

test('МКV — внешняя озвучка без оригинала, встроенные субтитры и режим без внешнего звука', async t => {
	const { library } = await setup(t);
	library.videos.length = 1;
	const events = [];
	for (const [audio, subtitles, types] of [
		[[0], [2], ['video', 'audio', 'subtitles']],
		[[2], [0, 2], ['video', 'audio', 'subtitles', 'subtitles']],
		[[], [1], ['video', 'subtitles']]
	]) {
		const res = await merge(library, { audio, subtitles }, exe, signal(), e => events.push(e));
		assert.equal(res.done, 1, JSON.stringify(events));
		const { tracks } = await identify(exe, path.join(library.output, events.at(-1).name));
		assert.deepEqual(tracks.map(t => t.type), types);
		if (audio.length) assert.equal(tracks[1].codec, audio[0] === 0 ? 'FLAC' : 'AAC');
	}
});

test('M2TS преобразуется в MKV, сохраняются оригинал и внешние субтитры ASS', async t => {
	const { base } = await setup(t);
	const root = path.join(base, 'Blu-ray');
	await fs.mkdir(root);
	ffmpeg('-f', 'lavfi', '-i', 'color=c=blue:s=320x240:r=25:d=1',
		'-f', 'lavfi', '-i', 'sine=duration=1:sample_rate=48000', '-c:v', 'mpeg2video',
		'-c:a', 'ac3', '-f', 'mpegts', '-mpegts_m2ts_mode', '1', path.join(root, 'film.m2ts'));
	ffmpeg('-i', path.join(base, 'Сезон 1', 'Субтитры', 'Серия 1.ru.srt'), path.join(root, 'film.ass'));
	const library = await scan(root);
	await inspect(library, file => identify(exe, file));
	const events = [];
	const res = await merge(library, { audio: [0], subtitles: [0] }, exe, signal(), e => events.push(e));
	assert.equal(res.done, 1, JSON.stringify(events));
	const { tracks } = await identify(exe, path.join(library.output, 'film.mkv'));
	assert.deepEqual(tracks.map(t => t.type), ['video', 'audio', 'subtitles']);
});

test('MKV, M2TS, MP4 и AVI в одной папке, одинаковые имена роликов и исходное аудио', async t => {
	const { root, b, sub } = await setup(t);
	const video = ['-f', 'lavfi', '-i', 'color=c=blue:s=320x240:r=25:d=1',
		'-f', 'lavfi', '-i', 'sine=duration=1:sample_rate=48000'];
	ffmpeg(...video, '-c:v', 'mpeg2video', '-c:a', 'ac3', '-f', 'mpegts', '-mpegts_m2ts_mode', '1',
		path.join(root, 'Серия 3.m2ts'));
	ffmpeg(...video, '-c:v', 'libx264', '-c:a', 'aac', path.join(root, 'Серия 4.MP4'));
	ffmpeg(...video, '-c:v', 'mpeg4', '-c:a', 'libmp3lame', path.join(root, 'Серия 5.AVI'));
	for (const i of [3, 4, 5]) {
		await fs.copyFile(path.join(b, 'Серия 1.ac3'), path.join(b, 'Серия ' + i + '.ac3'));
		await fs.copyFile(path.join(sub, 'Серия 1.ru.srt'), path.join(sub, 'Серия ' + i + '.ru.srt'));
	}
	const library = await scan(root);
	await inspect(library, file => identify(exe, file));
	assert.equal(library.videos.length, 6);
	const events = [];
	const selection = { audio: [1, 2], subtitles: [1] };
	const result = await merge(library, selection, exe, signal(), e => events.push(e));
	assert.equal(result.done, 6, JSON.stringify(events));
	for (const i of [3, 4, 5]) {
		const output = path.join(library.output, 'Серия ' + i + '.mkv');
		const { tracks } = await identify(exe, output);
		assert.deepEqual(tracks.map(track => track.type), ['video', 'audio', 'audio', 'subtitles']);
		assert.equal(tracks[1].codec, 'AC-3');
		assert.equal(tracks[2].codec, (await identify(exe, library.videos[i - 1])).tracks[1].codec);
		ffmpeg('-i', output, '-map', '0:v', '-map', '0:a', '-f', 'null', '-');
	}
	const ff = await scan(root);
	ff.output = path.join(library.output, 'ffmpeg');
	await inspect(ff, file => identify(exe, file));
	const eventsFF = [];
	const copy = await merge(ff, { audio: [2], subtitles: [1] }, exe, signal(), e => eventsFF.push(e), hybrid);
	assert.equal(copy.done, 6, JSON.stringify(eventsFF));
	assert.equal(copy.fallbacks, 0, JSON.stringify(eventsFF.filter(e => e.detail)));
	for (const { name, index } of eventsFF.filter(e => e.name)) {
		const output = path.join(ff.output, name);
		const { tracks } = await identify(exe, output);
		assert.deepEqual(tracks.map(t => t.type), ['video', 'audio', 'subtitles']);
		assert.equal(tracks[1].codec, (await identify(exe, ff.videos[index])).tracks[1].codec);
		assert.equal(tracks[2].properties.default_track, false);
		ffmpeg('-xerror', '-i', output, '-map', '0:v', '-map', '0:a', '-f', 'null', '-');
	}
	await fs.copyFile(path.join(root, 'Серия 5.AVI'), path.join(root, 'Серия 4.avi'));
	const duplicates = await scan(root);
	await inspect(duplicates, file => identify(exe, file));
	const original = duplicates.choices.audio.length - 1;
	const again = await merge(duplicates, { audio: [original], subtitles: [] }, exe, signal(), noop);
	assert.equal(again.done, 7);
	await fs.access(path.join(library.output, 'Серия 4 (3).mkv'));
});

test('Субтитры со второй серии, повторное сканирование и отмена чтения', async t => {
	const { root, library } = await setup(t);
	const first = library.videos[0];
	await fs.rename(first, first + '.backup');
	ffmpeg('-i', first + '.backup', '-sn', '-c', 'copy', first);
	const next = await scan(root);
	const probes = [];
	await inspect(next, file => {
		probes.push(file);
		return identify(exe, file);
	}, noop, library.metadata);
	assert.deepEqual(probes, [first]);
	assert.equal(next.choices.subtitles[2].count, 2);
	const result = await merge(next, { audio: [2], subtitles: [2] }, exe, signal(), noop);
	assert.equal(result.done, 3);
	for (const i of [1, 2]) {
		const { tracks } = await identify(exe, path.join(next.output, 'Серия ' + i + '.mkv'));
		assert.equal(tracks.filter(track => track.type === 'subtitles').length, i - 1);
	}
	await assert.rejects(inspect(next, noop, noop, next.metadata, AbortSignal.abort()), { name: 'AbortError' });
});

test('Пропавший файл не сдвигает серии, отмена не удаляет готовое и не запускает остаток', async t => {
	const { library, a, root } = await setup(t);
	await fs.unlink(path.join(a, 'Серия 2.flac'));
	const selection = { audio: [0], subtitles: [] };
	const res = await merge(library, selection, exe, signal(), noop);
	assert.equal(res.done, 2);
	assert.equal(res.failed, 1);
	assert.equal((await scan(root)).choices.audio[0].disabled, true);
	const controller = new AbortController();
	const events = [];
	const cancelled = await merge(library, selection, exe, controller.signal, e => {
		events.push(e);
		controller.abort();
	});
	assert.ok(cancelled.cancelled);
	assert.equal(events.length, 1);
	assert.deepEqual((await fs.readdir(library.output)).sort(), ['Серия 1.mkv', 'Серия 10.mkv']);
});
