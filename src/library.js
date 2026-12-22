'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');

const videoExt = new Set(['.mkv', '.m2ts', '.mp4', '.avi']);
const formats = {
	audio: new Set(['.ac3', '.dts', '.flac', '.mka', '.wav', '.aac', '.eac3', '.ec3',
		'.dtsma', '.dtshd', '.thd', '.mp3', '.m4a', '.opus', '.ogg']),
	subtitles: new Set(['.ass', '.ssa', '.srt', '.vtt', '.sup', '.idx', '.mks', '.usf'])
};

const compare = new Intl.Collator('ru', { numeric: true, sensitivity: 'base' }).compare;
const stem = file => path.parse(file).name.toLowerCase();

// video.ru.srt and video.en.srt are two distinct choices even in the same folder.
function groupFiles(videos, files) {
	files.sort(compare);
	if (videos.length === 1 && files.length > 1) {
		return files.map(file => ({ suffix: path.basename(file), files: [file] }));
	}
	const byStem = new Map(videos.map((file, i) => [stem(file), i]));
	const groups = new Map();
	const remaining = [];
	let ordered = true;
	for (const [position, file] of files.entries()) {
		const name = stem(file);
		let prefix = name;
		while (!byStem.has(prefix)) {
			const shorter = prefix.replace(/[ ._-]+[^ ._-]*$/, '');
			if (shorter === prefix) break;
			prefix = shorter;
		}
		if (!byStem.has(prefix)) {
			remaining.push(file);
			continue;
		}
		if (byStem.get(prefix) !== position) ordered = false;
		const suffix = name.slice(prefix.length).replace(/^[ ._-]+/, '');
		const key = suffix + path.extname(file).toLowerCase();
		if (!groups.has(key)) groups.set(key, { suffix, files: [] });
		groups.get(key).files[byStem.get(prefix)] = file;
	}

	// Many releases have different naming conventions for the video and the dub.
	// Fall back to natural order only for a full set with no contradictory matches.
	if (remaining.length === files.length || (files.length === videos.length && ordered)) {
		return [{ files, suffix: '', positional: remaining.length > 0 }];
	}
	if (remaining.length) groups.set(null, { files: remaining, suffix: '', positional: true });
	return [...groups.values()];
}

async function scan(root) {
	if (!root || !path.isAbsolute(root)) throw new Error('Выберите папку с видео.');
	const output = path.join(root, path.basename(root) || 'MKV');
	const videos = [];
	const choices = { audio: [], subtitles: [] };
	const warnings = [];
	const dirs = [root];
	for (const dir of dirs) {
		let entries;
		try {
			entries = await fs.readdir(dir, { withFileTypes: true });
		} catch (error) {
			if (dir === root) throw new Error('Не удалось открыть папку. ' + error.message);
			warnings.push('Нет доступа к ' + dir);
			continue;
		}
		const tracks = { audio: [], subtitles: [] };
		for (const entry of entries) {
			const full = path.join(dir, entry.name);
			if (entry.isDirectory()) {
				if (full.toLowerCase() !== output.toLowerCase()) dirs.push(full);
			} else if (entry.isFile()) {
				const ext = path.extname(entry.name).toLowerCase();
				if (dir === root && videoExt.has(ext)) videos.push(full);
				else if (formats.audio.has(ext)) tracks.audio.push(full);
				else if (formats.subtitles.has(ext)) tracks.subtitles.push(full);
			}
		}
		if (dir === root) {
			if (!videos.length) throw new Error('В выбранной папке нет MKV, M2TS, MP4 или AVI. Видео должны лежать прямо в ней.');
			videos.sort(compare);
		}
		for (const kind of Object.keys(choices)) {
			if (!tracks[kind].length) continue;
			const groups = groupFiles(videos, tracks[kind]);
			for (const group of groups) {
				const files = group.files.filter(Boolean);
				const extensions = [...new Set(files.map(f => path.extname(f).slice(1).toUpperCase()))];
				const folder = path.relative(root, dir) || path.basename(root);
				const name = groups.length === 1 ? folder : [folder, group.suffix || extensions.join('/')].join(' · ');
				choices[kind].push({
					name, files: group.files, count: files.length, format: extensions.join(' / '),
					disabled: files.length !== videos.length, positional: !!group.positional
				});
			}
		}
	}
	for (const list of Object.values(choices)) list.sort((a, b) => compare(a.name, b.name));
	return { root, output, videos, choices, warnings, metadata: new Map() };
}

// Keep only the current folder's metadata. Refresh and repeated runs reuse unchanged input files.
async function tracksFor(file, cache, probe) {
	const { size, mtimeMs } = await fs.stat(file);
	const prior = cache.get(file);
	if (prior && prior.mtimeMs === mtimeMs && prior.size === size) return prior;
	return { size, mtimeMs, tracks: await probe(file) };
}

async function inspect(library, probe, progress = () => {}, previous = new Map(), signal) {
	const metadata = new Map();
	let cursor = 0;
	let done = 0;
	async function worker() {
		while (cursor < library.videos.length && !signal?.aborted) {
			const file = library.videos[cursor++];
			try {
				metadata.set(file, await tracksFor(file, previous, probe));
			} catch (error) {
				library.warnings.push(path.basename(file) + ' — ' + error.message);
			}
			progress(++done, library.videos.length);
		}
	}
	await Promise.all([worker(), worker(), worker()]);
	signal?.throwIfAborted();
	library.metadata = metadata;
	for (const [kind, choices] of Object.entries(library.choices)) {
		const slots = [];
		for (const file of library.videos) {
			const tracks = metadata.get(file)?.tracks || [];
			tracks.filter(t => t.type === kind).forEach(({ properties, codec }, index) => {
				const slot = slots[index] ??= { names: new Set(), codecs: new Set(), count: 0 };
				const lang = properties.language_ietf || properties.language;
				slot.names.add([properties.track_name, lang === 'und' ? '' : lang].filter(Boolean).join(' · '));
				slot.codecs.add(codec);
				slot.count++;
			});
		}
		slots.forEach(({ names, codecs, count }, index) => {
			let name = kind === 'audio' ? 'Исходный звук' : 'Встроенные субтитры';
			if (slots.length > 1) name += ' ' + (index + 1);
			if (names.size === 1 && [...names][0]) name += ' · ' + [...names][0];
			choices.push({ name, embedded: index, format: [...codecs].join(' / '), count });
		});
	}
}

function describe({ root, output, videos, choices, warnings }) {
	const view = { root, output, videos: videos.map(f => path.basename(f)), warnings };
	for (const [kind, list] of Object.entries(choices)) {
		view[kind] = list.map(({ files, ...info }, id) => ({
			id, ...info, sample: files?.filter(Boolean).slice(0, 3).map(f => path.basename(f))
		}));
	}
	return view;
}

module.exports = { scan, describe, inspect, tracksFor, groupFiles };
