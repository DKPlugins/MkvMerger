'use strict';

const path = require('node:path');
const fs = require('node:fs/promises');
const { execFile } = require('node:child_process');
const execute = require('node:util').promisify(execFile);

const ffOptions = ['-nostdin', '-hide_banner', '-loglevel', 'error', '-xerror', '-n', '-nostats'];
const fileInput = file => ['-protocol_whitelist', 'file', '-i', file];

async function executeTool(exe, args, signal) {
	try {
		const { stdout } = await execute(exe, args, {
			windowsHide: true, signal, maxBuffer: 8 * 1024 * 1024, timeout: 60000
		});
		return stdout;
	} catch (error) {
		signal.throwIfAborted();
		const message = error.stderr?.trim() || error.stdout?.trim() || error.code;
		throw new Error(path.basename(exe) + ' — ' + message, { cause: error });
	}
}

async function probeStreams(ffprobe, input, signal) {
	const { streams, format } = JSON.parse(await executeTool(ffprobe, [
		'-v', 'error', '-protocol_whitelist', 'file', '-of', 'json', '-show_entries',
		'format=duration,start_time:stream=index,codec_type,codec_name:stream_tags=title,language,filename,mimetype:stream_disposition=attached_pic,default',
		input.file
	], signal));
	const covers = streams.filter(s => s.disposition?.attached_pic);
	const attachments = streams.filter(s => s.codec_type === 'attachment' && !s.disposition?.attached_pic);
	const byTrack = new Map();
	// The UI and the fallback use mkvmerge IDs. Match by ordinal within each type,
	// excluding covers and data streams. Ambiguous selections go to mkvmerge.
	for (const type of input.kind ? [input.kind] : ['video', 'audio', 'subtitles']) {
		const tracks = input.tracks.filter(t => t.type === type);
		const kind = type === 'subtitles' ? 'subtitle' : type;
		const parts = streams.filter(s => s.codec_type === kind && !s.disposition?.attached_pic);
		if (tracks.length !== parts.length) throw new Error('Разный состав дорожек в ' + path.basename(input.file));
		tracks.forEach((track, i) => {
			const p = track.properties;
			const tags = parts[i].tags;
			if ((p?.track_name && tags?.title && p.track_name !== tags.title) ||
				(p?.language && tags?.language && p.language !== tags.language)) {
				throw new Error('Разный порядок дорожек в ' + path.basename(input.file));
			}
			byTrack.set(track.id, parts[i]);
		});
	}
	return { byTrack, covers, attachments, start: Number(format?.start_time), duration: Number(format?.duration) };
}

async function extractCovers(file, covers, dir, run, extracted) {
	const extract = [...ffOptions, ...fileInput(file)];
	for (const { index, tags, codec_name } of covers) {
		const ext = { png: 'png', mjpeg: 'jpg', webp: 'webp' }[codec_name];
		if (!ext) throw new Error('Особый формат обложки в ' + path.basename(file));
		// Embedded filenames are untrusted metadata. Never use them for filesystem paths.
		const i = extracted.length;
		const tmp = path.join(dir, i + '.' + ext);
		extract.push('-map', '0:' + index, '-c', 'copy', '-frames:v', '1', '-f', 'image2pipe', tmp);
		const mime = tags?.mimetype || (ext === 'jpg' ? 'image/jpeg' : 'image/' + ext);
		const filename = tags?.filename || (i ? 'cover' + i : 'cover') + '.' + ext;
		extracted.push({ tmp, mime, filename, title: tags?.title });
	}
	await run(extract);
}

function checkResult(result, plan, attachmentCount) {
	if (result.tracks.length !== plan.order.length || result.attachments.length !== attachmentCount) {
		throw new Error('Изменилось количество дорожек или вложений.');
	}
	const chapters = info => info.chapters.reduce((sum, c) => sum + c.num_entries, 0);
	if (chapters(result) !== chapters(plan.inputs[0])) throw new Error('Изменилось количество глав.');
	for (const [i, { track, name, defaultTrack }] of plan.order.entries()) {
		const original = track.properties;
		const actual = result.tracks[i].properties;
		const title = name || original?.track_name;
		const main = defaultTrack ?? original?.default_track;
		if (result.tracks[i].type !== track.type ||
			(original?.codec_id && original.codec_id !== actual.codec_id) ||
			(title && title !== actual.track_name) ||
			(original?.language_ietf && actual.language_ietf !== original.language_ietf) ||
			(original?.language && actual.language !== original.language) ||
			(main !== undefined && main !== actual.default_track) ||
			(original?.forced_track !== undefined && original.forced_track !== actual.forced_track)) {
			throw new Error('Изменились свойства дорожки ' + (i + 1) + '.');
		}
	}
	const remaining = [...result.attachments];
	for (const input of plan.inputs) {
		for (const attachment of input.attachments || []) {
			const index = remaining.findIndex(a => a.file_name === attachment.file_name && a.size === attachment.size);
			if (index < 0) throw new Error('Не сохранилось вложение ' + attachment.file_name);
			remaining.splice(index, 1);
		}
	}
}

async function muxWithFFmpeg(plan, tmp, tools, signal, probe, run) {
	const { inputs, order } = plan;
	const args = [...ffOptions, '-progress', 'pipe:1'];
	const info = [];
	const attachments = [];
	const covers = [];
	let dir;
	try {
		for (const [i, input] of inputs.entries()) {
			signal.throwIfAborted();
			if (input.chapters?.length > (i ? 0 : 1)) throw new Error('Обнаружены дополнительные главы.');
			const streams = await probeStreams(tools.ffprobe, input, signal);
			info.push(streams);
			// FFmpeg normally subtracts each input's start time, including Matroska delays.
			if (/\.mk[avs]$/i.test(input.file) && streams.start > 0) args.push('-itsoffset', String(streams.start));
			args.push(...fileInput(input.file));
			for (const stream of streams.attachments) attachments.push(i + ':' + stream.index);
			if (streams.covers.length) {
				dir ??= await fs.mkdtemp(tmp + '.covers-');
				await extractCovers(input.file, streams.covers, dir, run, covers);
			}
		}

		const edit = [tmp, '--normalize-language-ietf', 'off'];
		for (const [i, { input, track, name, defaultTrack }] of order.entries()) {
			const stream = info[input].byTrack.get(track.id);
			if (stream.codec_name === 'mov_text') throw new Error('Субтитры mov_text из MP4.');
			args.push('-map', input + ':' + stream.index);
			const title = name || track.properties?.track_name;
			if (title) args.push('-metadata:s:' + i, 'title=' + title);
			const main = defaultTrack ?? track.properties?.default_track ?? !!stream.disposition?.default;
			args.push('-disposition:' + i, main ? '+default' : '-default');
			const language = track.properties?.language_ietf || track.properties?.language || stream.tags?.language || 'und';
			edit.push('--edit', 'track:' + (i + 1), '--set', 'language=' + language);
		}
		for (const id of attachments) args.push('-map', id);
		for (const [i, cover] of covers.entries()) {
			const meta = '-metadata:s:' + (order.length + attachments.length + i);
			args.push('-attach', cover.tmp, meta, 'mimetype=' + cover.mime, meta, 'filename=' + cover.filename);
			if (cover.title) args.push(meta, 'title=' + cover.title);
		}
		args.push('-map_metadata', '0', '-map_chapters', '0', '-c', 'copy', tmp);
		await run(args, info[0].duration);
		signal.throwIfAborted();
		await executeTool(tools.mkvpropedit, edit, signal);
		checkResult(await probe(tmp), plan, attachments.length + covers.length);
	} finally {
		if (dir) await fs.rm(dir, { recursive: true, force: true, maxRetries: 3 });
	}
}

module.exports = { muxWithFFmpeg };
