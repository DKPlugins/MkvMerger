'use strict';

const $ = selector => document.querySelector(selector);
const api = window.api;
const kinds = ['audio', 'subtitles'];
let view;
let exe;
let engine = 'mkvmerge';
let busy = true;
let running = false;
let selection;
let result;
let videoRows;
let completed;
let progress;
let drag;

function message(text) {
	$('#message span').textContent = text || '';
	$('#message').hidden = !text;
}

function update() {
	$('#engine').disabled = busy;
	$('#engine').title = engine === 'ffmpeg' ? 'FFmpeg и mkvpropedit. При несовместимости — повтор через mkvmerge.' : 'Сборка только через mkvmerge';
	if (!busy) $('#engine').value = engine;
	$('#tool').disabled = busy;
	$('#tool').classList.toggle('ready', !!exe);
	$('#toolText').textContent = exe ? 'Путь' : 'Указать путь';
	$('#tool').title = exe ? exe + '\nИзменить путь' : 'Выберите ' + engine + '.exe';
	for (const button of document.querySelectorAll('.browse, #reload')) button.disabled = busy;
	if (!view) return;
	for (const kind of kinds) updateChoices(kind);
	const count = selection.audio.length + selection.subtitles.length;
	$('#merge').disabled = busy || !count || !exe;
	$('#merge').hidden = running;
	$('#cancel').hidden = !running;
	$('#open').hidden = !result?.done || running;
	$('#open').disabled = busy;
	$('#overall').hidden = !running;
	if (running) return;
	let summary;
	if (result) {
		summary = (result.cancelled ? 'Остановлено. Готово ' : 'Готово ') + result.done + ' из ' + view.videos.length;
		if (result.failed) summary += ' · Ошибок ' + result.failed;
		if (result.fallbacks) summary += ' · Через mkvmerge ' + result.fallbacks;
		if (result.warnings) summary += ' · Предупреждений ' + result.warnings;
	} else if (!exe) summary = 'Укажите ' + engine + '.exe вверху окна';
	else if (!count) summary = 'Выберите озвучку или субтитры';
	else if (!selection.audio.length) summary = 'Видео будет без звука';
	else summary = 'Первая озвучка будет основной';
	$('#status').textContent = summary;
}

async function action(task) {
	if (busy) return;
	busy = true;
	update();
	try {
		await task();
	} catch (error) {
		message(error.message);
	} finally {
		busy = false;
		update();
	}
}

function check(response) {
	if (response?.error) throw new Error(response.error);
	return response;
}

function updateChoices(kind) {
	const list = selection[kind];
	const panel = $('#' + kind);
	panel.querySelector('h2 span').textContent = list.length + ' / ' + view[kind].length;
	panel.querySelector('.clear').disabled = busy || !list.length;
	const positions = new Map(list.map((id, i) => [id, i + 1]));
	for (const row of panel.querySelectorAll('.track')) {
		const id = Number(row.dataset.id);
		const position = positions.get(id);
		row.classList.toggle('selected', !!position);
		row.draggable = !!position && !busy && list.length > 1;
		const button = row.querySelector('.choice');
		button.disabled = busy || !!view[kind][id].disabled;
		button.setAttribute('aria-pressed', !!position);
		row.querySelector('.number').textContent = position || '';
		const arrows = row.querySelector('.arrows');
		arrows.hidden = !row.draggable;
		arrows.firstElementChild.disabled = position === 1;
		arrows.lastElementChild.disabled = position === list.length;
		row.querySelector('small').textContent = row.dataset.info +
			(position === 1 && kind === 'audio' ? '  ·  Основная' : '');
	}
}

function move(kind, from, to) {
	const list = selection[kind];
	if (busy || from < 0 || to < 0 || to >= list.length) return;
	list.splice(to, 0, ...list.splice(from, 1));
	update();
}

function makeTrack(kind, item) {
	const row = $('#track').content.firstElementChild.cloneNode(true);
	const button = row.querySelector('.choice');
	const list = selection[kind];
	const id = item.id;
	row.dataset.id = id;
	row.querySelector('strong').textContent = item.name;
	const details = [item.format];
	if (item.disabled) {
		details.push(item.count + ' из ' + view.videos.length + ' файлов · проверьте комплект');
		row.classList.add('incomplete');
	} else if (item.embedded !== undefined) details.push('В ' + item.count + ' из ' + view.videos.length + ' видео');
	else details.push(item.count + ' шт.', item.positional ? 'По порядку имён' : 'По имени');
	row.dataset.info = details.join('  ·  ');
	row.title = item.embedded !== undefined ?
		item.name + '\nПо номеру дорожки в каждом видео, где она есть' :
		[item.name, ...(item.sample || [])].join('\n');
	button.addEventListener('click', () => {
		const pos = list.indexOf(id);
		if (pos < 0) list.push(id);
		else list.splice(pos, 1);
		update();
	});
	const arrows = row.querySelector('.arrows');
	arrows.firstElementChild.onclick = () => move(kind, list.indexOf(id), list.indexOf(id) - 1);
	arrows.lastElementChild.onclick = () => move(kind, list.indexOf(id), list.indexOf(id) + 1);
	row.ondragstart = event => {
		drag = { kind, id };
		event.dataTransfer.effectAllowed = 'move';
		event.dataTransfer.setData('text/plain', item.name);
	};
	row.ondragover = event => {
		if (drag?.kind !== kind || !list.includes(id)) return;
		event.preventDefault();
		row.classList.add('target');
	};
	row.ondragleave = () => row.classList.remove('target');
	row.ondragend = () => { drag = null; };
	row.ondrop = event => {
		row.classList.remove('target');
		if (drag?.kind !== kind) return;
		event.preventDefault();
		move(kind, list.indexOf(drag.id), list.indexOf(id));
	};
	return row;
}

function showFolder(next) {
	const old = view;
	const previous = selection;
	view = next;
	selection = {};
	result = null;
	$('#welcome').hidden = true;
	$('#workspace').hidden = false;
	$('#root').textContent = $('#root').title = view.root;
	$('#destination').textContent = $('#destination').title = 'Результат  ·  ' + view.output;
	$('#total').textContent = view.videos.length;
	for (const kind of kinds) {
		const panel = $('#' + kind);
		const list = panel.querySelector('.list');
		const options = view[kind];
		if (old?.root === view.root && old[kind].length) {
			selection[kind] = previous[kind].map(id => {
				const prior = old[kind][id];
				return options.findIndex(item => !item.disabled && item.embedded === prior.embedded &&
					(item.embedded !== undefined || item.name === prior.name));
			}).filter(id => id >= 0);
		} else {
			const keep = kind === 'subtitles' || !options.some(item => item.embedded === undefined && !item.disabled);
			selection[kind] = options.filter(item => keep && item.embedded !== undefined).map(item => item.id);
		}
		panel.classList.toggle('empty', !options.length);
		list.replaceChildren(...options.map(item => makeTrack(kind, item)));
		if (!options.length) {
			const empty = document.createElement('p');
			empty.textContent = kind === 'audio' ? 'Аудиодорожки не найдены' : 'Субтитры не найдены';
			list.append(empty);
		}
		panel.querySelector('.clear').onclick = () => {
			selection[kind].length = 0;
			update();
		};
	}
	videoRows = view.videos.map((file, i) => {
		const row = $('#video').content.firstElementChild.cloneNode(true);
		row.querySelector('small').textContent = String(i + 1).padStart(2, '0');
		row.querySelector('span').textContent = file;
		row.title = file;
		return row;
	});
	$('#videos').replaceChildren(...videoRows);
	message(view.warnings.join(' '));
}

function browse(file, refresh = false) {
	return action(async () => {
		const label = view ? $('#root') : $('.drop h2');
		const text = label.textContent;
		label.textContent = 'Поиск видео и дорожек…';
		try {
			const next = check(await (refresh ? api.refresh() : api.folder(file)));
			if (next) showFolder(next);
			else label.textContent = text;
		} catch (error) {
			label.textContent = text;
			throw error;
		}
	});
}

function setVideo(index, status, percent = 0, detail, name) {
	const row = videoRows[index];
	const bar = row.querySelector('progress');
	const text = row.querySelector('p');
	const labels = { queued: 'В очереди', running: percent + '%', error: 'Ошибка',
		done: 'Готово', warning: 'Внимание', stopped: 'Остановлено' };
	row.className = 'video ' + status;
	row.querySelector('b').textContent = labels[status];
	row.title = name || view.videos[index];
	bar.hidden = status !== 'running';
	bar.value = percent;
	text.textContent = detail || '';
	text.hidden = !detail;
}

api.onScan(({ done, total }) => {
	$('#scan').hidden = !total;
	$('#scan span').textContent = 'Чтение дорожек · ' + done + ' из ' + total;
});
$('#scan button').onclick = () => api.cancel();

api.onProgress(({ index, status, percent, detail, name, engine }) => {
	if (!running) return;
	setVideo(index, status, percent, detail, name);
	if (engine) videoRows[index].title += '\n' + engine;
	const finished = status !== 'running';
	if (finished) completed++;
	const previous = progress[index];
	progress[index] = finished ? 100 : percent;
	$('#overall').value += progress[index] - previous;
	$('#status').textContent = 'Обработано ' + completed + ' из ' + videoRows.length +
		'  ·  ' + Math.floor($('#overall').value / videoRows.length) + '%';
});

$('#merge').onclick = () => action(async () => {
	message('');
	result = null;
	completed = 0;
	progress = new Array(videoRows.length).fill(0);
	running = true;
	$('#overall').max = progress.length * 100;
	$('#overall').value = 0;
	$('#status').textContent = 'Подготовка файлов…';
	$('#cancel').disabled = false;
	videoRows.forEach((_, i) => setVideo(i, 'queued'));
	update();
	try {
		result = check(await api.merge(selection));
	} finally {
		running = false;
		progress.forEach((value, i) => { if (value < 100) setVideo(i, 'stopped'); });
	}
});
$('#cancel').onclick = async () => {
	$('#cancel').disabled = true;
	await api.cancel();
};
$('#open').onclick = () => action(async () => check(await api.openOutput()));
function changeTool(next, browse) {
	return action(async () => {
		const value = check(await api.tool(next, browse));
		if (!value) return;
		exe = value.exe;
		engine = next;
		if (value.view) showFolder(value.view);
		else message('');
	});
}
$('#engine').onchange = event => changeTool(event.target.value, false);
$('#tool').onclick = () => changeTool(engine, true);
$('#message button').onclick = () => message('');
for (const button of document.querySelectorAll('.browse')) button.onclick = () => browse();
$('#reload').onclick = () => browse(null, true);
window.onkeydown = event => {
	if (event.ctrlKey && event.code === 'KeyO') browse();
	if (event.key === 'F5' && view) browse(null, true);
};
window.ondragover = event => {
	event.preventDefault();
	if (!busy && event.dataTransfer.types.includes('Files')) $('#overlay').hidden = false;
};
window.ondragleave = event => { if (!event.relatedTarget) $('#overlay').hidden = true; };
window.ondrop = event => {
	event.preventDefault();
	$('#overlay').hidden = true;
	if (busy || !event.dataTransfer.files.length) return;
	if (event.dataTransfer.files.length !== 1 || !event.dataTransfer.items[0].webkitGetAsEntry()?.isDirectory) {
		return message('Перетащите одну папку с видео.');
	}
	browse(event.dataTransfer.files[0]);
};

api.init().then(response => { ({ exe, engine } = check(response)); })
	.catch(error => message(error.message))
	.finally(() => { busy = false; update(); });
