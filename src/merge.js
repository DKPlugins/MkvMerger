'use strict';

const path = require('node:path');
const fs = require('node:fs/promises');
const { spawn, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { randomUUID } = require('node:crypto');
const { createInterface } = require('node:readline');
const { tracksFor } = require('./library');
const { muxWithFFmpeg } = require('./ffmpeg');

const execute = promisify(execFile);

async function identify(exe, file, signal) {
	let data;
	try {
		const { stdout } = await execute(exe, ['-J', file], {
			windowsHide: true, signal, maxBuffer: 8 * 1024 * 1024, timeout: 60000
		});
		data = JSON.parse(stdout);
	} catch (error) {
		if (error.code !== 1 || !error.stdout) throw error;
		try { data = JSON.parse(error.stdout); } catch { throw error; }
	}
	if (data.errors?.length || !data.tracks?.length) {
		throw new Error(data.errors?.join('\n') || 'Не удалось прочитать дорожки ' + path.basename(file));
	}
	return { tracks: data.tracks, attachments: data.attachments || [], chapters: data.chapters || [] };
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
// Keep the same plan for both engines. mkvmerge IDs and ffprobe stream indices can differ.
async function buildPlan(video, source, selected, index, probe) {
	const inputs = [{ file: video, ...source }];
	const order = source.tracks.filter(t => t.type === 'video').map(track => ({ input: 0, track }));
	if (!order.length) throw new Error('В файле нет видеодорожки.');
	for (const kind of ['audio', 'subtitles']) {
		const audio = kind === 'audio';
		const original = source.tracks.filter(t => t.type === kind);
		let first = true;
		for (const choice of selected[kind]) {
			let input = 0;
			let parts;
			if (choice.embedded !== undefined) {
				const track = original[choice.embedded];
				if (!track) continue;
				parts = [track];
			} else {
				const file = choice.files[index];
				const isContainer = /\.(mka|mks|m4a|idx|ogg|opus)$/i.test(file);
				const external = isContainer ? await probe(file) : { tracks: [{ id: 0, type: kind }] };
				parts = external.tracks.filter(t => t.type === kind);
				if (!parts.length) throw new Error('Нет нужных дорожек в ' + path.basename(file));
				input = inputs.length;
				inputs.push({ file, ...external, kind });
			}
			for (const track of parts) {
				order.push({
					input, track,
					defaultTrack: audio ? first : input ? false : undefined,
					name: input && !track.properties?.track_name ? choice.name : undefined
				});
				first = false;
			}
		}
		if (audio && first && original.length && selected.audio.length) {
			throw new Error('Выбранной озвучки нет в этом видео. Проверьте набор дорожек.');
		}
	}
	return { inputs, order };
}

function mkvmergeArgs({ inputs, order }) {
	const args = ['--track-order', order.map(t => t.input + ':' + t.track.id).join(',')];
	for (const [i, { file, kind }] of inputs.entries()) {
		const parts = order.filter(t => t.input === i);
		if (i) {
			args.push('--no-video', kind === 'audio' ? '--no-subtitles' : '--no-audio');
		} else {
			for (const type of ['audio', 'subtitles']) {
				const keep = parts.filter(t => t.track.type === type).map(t => t.track.id);
				if (keep.length) args.push(type === 'audio' ? '--audio-tracks' : '--subtitle-tracks', keep.join(','));
				else args.push('--no-' + type);
			}
		}
		for (const { track: { id }, name, defaultTrack } of parts) {
			if (defaultTrack !== undefined) args.push('--default-track-flag', id + ':' + Number(defaultTrack));
			if (name) args.push('--track-name', id + ':' + name);
		}
		args.push(file);
	}
	return args;
}

function run(exe, args, signal, report, duration, ffmpeg = false) {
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
				const match = ffmpeg ? line.match(/^out_time_us=(\d+)$/) : line.match(/^#GUI#progress (\d+)%/);
				if (match) {
					if (ffmpeg && !(duration > 0)) return;
					const value = ffmpeg ? Math.floor(Number(match[1]) * 100 / (duration * 1e6)) : Number(match[1]);
					const percent = Math.min(99, value);
					if (percent > last) report(last = percent);
				} else if (ffmpeg) {
					if (input === child.stderr && line.trim() && !detail) detail = line;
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
			if (ffmpeg) {
				if (code === 0 && !detail) return resolve('');
				return reject(new Error(detail || 'FFmpeg завершился с кодом ' + code));
			}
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

async function mux(plan, tmp, exe, hybrid, signal, progress, probe) {
	let fallback;
	if (hybrid) {
		try {
			await muxWithFFmpeg(plan, tmp, hybrid, signal, probe,
				(args, duration) => run(hybrid.ffmpeg, args, signal, progress, duration, true));
			return { engine: 'FFmpeg' };
		} catch (error) {
			signal.throwIfAborted();
			if (['ENOSPC', 'EACCES', 'EPERM', 'EROFS'].includes(error.code) ||
				/no space left on device|disk full|permission denied/i.test(error.message)) throw error;
			await fs.rm(tmp, { force: true });
			fallback = error.message.split('\n')[0].slice(0, 240);
			progress(0, 'Повтор через mkvmerge');
		}
	}
	const warning = await run(exe, ['--gui-mode', '-o', tmp, ...mkvmergeArgs(plan)], signal, progress);
	return { engine: 'mkvmerge', fallback, warning };
}

async function merge(library, selection, exe, signal, notify, hybrid) {
	const selected = selectTracks(library.choices, selection);
	const names = await outputNames(library);
	const result = { done: 0, failed: 0, warnings: 0, fallbacks: 0 };
	let next = 0;
	const probe = file => identify(exe, file, signal);
	async function worker() {
		while (next < names.length && !signal.aborted) {
			const index = next++;
			const name = names[index];
			const video = library.videos[index];
			const tmp = path.join(library.output, '.' + randomUUID() + '.partial.mkv');
			const progress = (percent, detail) => notify({ index, status: 'running', percent, detail });
			progress(0);
			try {
				const source = await tracksFor(video, library.metadata, probe);
				const plan = await buildPlan(video, source, selected, index, probe);
				const { engine, fallback, warning } = await mux(plan, tmp, exe, hybrid, signal, progress, probe);
				signal.throwIfAborted();
				if (!(await fs.stat(tmp)).size) throw new Error('Получен пустой файл.');
				// Reserve the name exclusively, even if a second instance started after the scan.
				const destination = path.join(library.output, name);
				const reserved = await fs.open(destination, 'wx');
				await reserved.close();
				try {
					signal.throwIfAborted();
					await fs.rename(tmp, destination);
				} catch (error) {
					await fs.unlink(destination);
					throw error;
				}
				result.done++;
				if (fallback) result.fallbacks++;
				if (warning) result.warnings++;
				const detail = [fallback && 'Собрано через mkvmerge. ' + fallback, warning].filter(Boolean).join(' ');
				notify({ index, name, engine, status: warning ? 'warning' : 'done', percent: 100, detail });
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

module.exports = { identify, buildPlan, mkvmergeArgs, selectTracks, merge };
