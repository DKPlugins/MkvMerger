'use strict';

const path = require('node:path');
const fs = require('node:fs/promises');
const { spawn, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { randomUUID } = require('node:crypto');
const { createInterface } = require('node:readline');
const { tracksFor } = require('./library');

const execute = promisify(execFile);

async function identify(exe, file, signal) {
	let data;
	try {
		const { stdout } = await execute(exe, ['-J', file], {
			windowsHide: true, signal, maxBuffer: 8 * 1024 * 1024, timeout: 60000
		});
		data = JSON.parse(stdout);
	} catch (error) {
		if (!error.stdout) throw error;
		try { data = JSON.parse(error.stdout); } catch { throw error; }
	}
	if (data.errors?.length || !data.tracks?.length) {
		throw new Error(data.errors?.join('\n') || 'Не удалось прочитать дорожки ' + path.basename(file));
	}
	return data.tracks;
}

function selectTracks(choices, selection) {
	const selected = {};
	for (const [kind, list] of Object.entries(choices)) {
		const ids = selection[kind];
		if (!Array.isArray(ids) || new Set(ids).size !== ids.length ||
			ids.some(id => !Number.isInteger(id) || !list[id] || list[id].disabled)) {
			throw new Error('Проверьте выбранные дорожки.');
		}
		selected[kind] = ids.map(id => list[id]);
	}
	if (!selected.audio.length && !selected.subtitles.length) throw new Error('Выберите дорожки.');
	return selected;
}

// Map the UI order explicitly, including original tracks that may come after a dub.
// mkvmerge track IDs are local to each file and may differ between episodes.
async function buildArgs(video, tracks, selected, index, probe) {
	const source = { file: video, flags: [] };
	const inputs = [source];
	const order = tracks.filter(t => t.type === 'video').map(t => '0:' + t.id);
	if (!order.length) throw new Error('В файле нет видеодорожки.');
	for (const kind of ['audio', 'subtitles']) {
		const audio = kind === 'audio';
		const original = tracks.filter(t => t.type === kind);
		const keep = [];
		let first = true;
		for (const choice of selected[kind]) {
			let input = source;
			let parts;
			if (choice.embedded !== undefined) {
				const track = original[choice.embedded];
				if (!track) continue;
				keep.push(track.id);
				parts = [track];
			} else {
				const file = choice.files[index];
				const isContainer = /\.(mka|mks|m4a|idx|ogg|opus)$/i.test(file);
				parts = isContainer ? (await probe(file)).filter(t => t.type === kind) : [{ id: 0 }];
				if (!parts.length) throw new Error('Нет нужных дорожек в ' + path.basename(file));
				input = { file, flags: ['--no-video', audio ? '--no-subtitles' : '--no-audio'] };
				inputs.push(input);
			}
			for (const { id, properties } of parts) {
				order.push((input === source ? 0 : inputs.length - 1) + ':' + id);
				if (audio || input !== source) {
					input.flags.push('--default-track-flag', id + ':' + (audio && first ? '1' : '0'));
				}
				if (input !== source && !properties?.track_name) {
					input.flags.push('--track-name', id + ':' + choice.name);
				}
				first = false;
			}
		}
		if (audio && first && original.length && selected.audio.length) {
			throw new Error('Выбранной озвучки нет в этом видео. Проверьте набор дорожек.');
		}
		if (keep.length) source.flags.push(audio ? '--audio-tracks' : '--subtitle-tracks', keep.join(','));
		else source.flags.push(audio ? '--no-audio' : '--no-subtitles');
	}
	return ['--track-order', order.join(','), ...inputs.flatMap(({ flags, file }) => [...flags, file])];
}

function run(exe, args, signal, report) {
	return new Promise((resolve, reject) => {
		signal.throwIfAborted();
		const child = spawn(exe, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
		const stop = () => child.kill();
		signal.addEventListener('abort', stop, { once: true });
		let last = 0;
		let detail = '';
		let startError;
		for (const input of [child.stdout, child.stderr]) {
			createInterface({ input }).on('line', line => {
				const match = line.match(/^#GUI#progress (\d+)%/);
				if (match) {
					const percent = Math.min(99, Number(match[1]));
					if (percent > last) report(last = percent);
				} else if (line.trim() && (!detail || /^#GUI#(error|warning)/i.test(line))) {
					detail = line.replace(/^#GUI#(error|warning)\s*/i, '');
				}
			});
		}
		child.on('error', error => { startError = error; });
		child.on('close', code => {
			signal.removeEventListener('abort', stop);
			if (startError) return reject(startError);
			if (signal.aborted) return reject(signal.reason);
			if (code === 0) return resolve('');
			if (code === 1) return resolve(detail || 'mkvmerge завершился с предупреждением');
			reject(new Error(detail || 'mkvmerge завершился с кодом ' + code));
		});
	});
}

async function outputNames(library) {
	await fs.mkdir(library.output, { recursive: true });
	const used = new Set((await fs.readdir(library.output)).map(name => name.toLowerCase()));
	return library.videos.map(file => {
		const stem = path.parse(file).name;
		let name = stem + '.mkv';
		for (let n = 2; used.has(name.toLowerCase()); n++) name = stem + ' (' + n + ').mkv';
		used.add(name.toLowerCase());
		return name;
	});
}

async function merge(library, selection, exe, signal, notify) {
	const selected = selectTracks(library.choices, selection);
	const names = await outputNames(library);
	const result = { done: 0, failed: 0, warnings: 0 };
	let next = 0;
	const probe = file => identify(exe, file, signal);
	async function worker() {
		while (next < names.length && !signal.aborted) {
			const index = next++;
			const name = names[index];
			const video = library.videos[index];
			const tmp = path.join(library.output, '.' + randomUUID() + '.partial.mkv');
			const progress = percent => notify({ index, status: 'running', percent });
			progress(0);
			try {
				const { tracks } = await tracksFor(video, library.metadata, probe);
				const args = await buildArgs(video, tracks, selected, index, probe);
				const detail = await run(exe, ['--gui-mode', '-o', tmp, ...args], signal, progress);
				signal.throwIfAborted();
				if (!(await fs.stat(tmp)).size) throw new Error('mkvmerge создал пустой файл.');
				// Reserve the name exclusively, even if a second instance started after the scan.
				const destination = path.join(library.output, name);
				const reserved = await fs.open(destination, 'wx');
				await reserved.close();
				try {
					await fs.rename(tmp, destination);
				} catch (error) {
					await fs.unlink(destination);
					throw error;
				}
				result.done++;
				if (detail) result.warnings++;
				notify({ index, name, status: detail ? 'warning' : 'done', percent: 100, detail });
			} catch (error) {
				const cleanup = await fs.rm(tmp, { force: true, maxRetries: 3 }).catch(err => err.message);
				if (signal.aborted && !cleanup) return;
				result.failed++;
				notify({ index, status: 'error', detail: cleanup || error.message });
			}
		}
	}
	await Promise.all([worker(), worker()]);
	return { ...result, cancelled: signal.aborted };
}

module.exports = { identify, buildArgs, selectTracks, merge };
