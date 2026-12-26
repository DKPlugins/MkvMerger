'use strict';

const { app, BrowserWindow, dialog, ipcMain, shell, nativeTheme, Menu } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const { scan, describe, inspect } = require('./library');
const { identify, merge } = require('./merge');
const bundled = app.isPackaged ? process.resourcesPath : path.join(__dirname, '..', 'build');
const mkvpropedit = path.join(bundled, 'mkvtoolnix', 'mkvpropedit.exe');

function probePath(ffmpeg) {
	return path.join(path.dirname(ffmpeg), 'ffprobe.exe');
}

async function isFile(file) {
	return file && path.isAbsolute(file) && (await fs.stat(file).catch(() => null))?.isFile();
}

async function available(file) {
	return await isFile(file) && (path.basename(file).toLowerCase() !== 'ffmpeg.exe' || await isFile(probePath(file)));
}

function setting(engine) {
	return path.join(app.getPath('userData'), engine + '-path.txt');
}

async function findTool(engine) {
	const saved = await fs.readFile(setting(engine), 'utf8').catch(() => '');
	const folders = [];
	if (engine === 'mkvmerge') {
		folders.push(path.join(bundled, 'mkvtoolnix'));
		for (const dir of [process.env.ProgramFiles, process.env['ProgramFiles(x86)']]) {
			if (dir) folders.push(path.join(dir, 'MKVToolNix'));
		}
	} else folders.push(path.join(bundled, 'ffmpeg', 'bin'));
	folders.push(...(process.env.PATH || '').split(path.delimiter).filter(dir => path.isAbsolute(dir)));
	const candidates = folders.map(dir => path.join(dir, engine + '.exe'));
	if (path.basename(saved).toLowerCase() === engine + '.exe') candidates.unshift(saved);
	for (const file of new Set(candidates)) if (await available(file)) return file;
	return null;
}

function createWindow() {
	const win = new BrowserWindow({
		title: 'MKV Merger', backgroundColor: '#101216',
		width: 1100, height: 760, minWidth: 800, minHeight: 580,
		webPreferences: {
			preload: path.join(__dirname, 'preload.js'),
			nodeIntegration: false, contextIsolation: true, sandbox: true
		}
	});
	win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
	win.webContents.on('will-navigate', event => event.preventDefault());
	let mkvmerge;
	let ffmpeg;
	let library;
	let controller;
	let scanning;
	let closeAfterMerge = false;
	let busy = false;
	let canOpen = false;

	function handle(channel, action) {
		ipcMain.handle(channel, async (event, ...args) => {
			if (event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) return;
			try {
				return await action(...args);
			} catch (error) {
				return { error: error.message };
			}
		});
		win.once('closed', () => ipcMain.removeHandler(channel));
	}
	function exclusive(channel, action) {
		handle(channel, async (...args) => {
			if (busy) throw new Error('Дождитесь завершения операции.');
			busy = true;
			try { return await action(...args); } finally { busy = false; }
		});
	}

	async function readFolder(root, tool) {
		const next = await scan(root);
		if (tool) {
			scanning = new AbortController();
			const { signal } = scanning;
			const report = (done, total) => {
				if (!win.isDestroyed()) win.webContents.send('scan-progress', { done, total });
			};
			try {
				report(0, next.videos.length);
				await inspect(next, file => identify(tool, file, signal), report,
					tool === mkvmerge ? library?.metadata : undefined, signal);
			} catch (error) {
				if (signal.aborted) throw new Error('Поиск дорожек остановлен.');
				throw error;
			} finally {
				scanning = null;
				report(0, 0);
			}
		}
		library = next;
		canOpen = false;
		return describe(next);
	}

	exclusive('init', async () => {
		mkvmerge = await findTool('mkvmerge');
		if (mkvmerge && await isFile(mkvpropedit)) ffmpeg = await findTool('ffmpeg');
		return { engine: ffmpeg ? 'ffmpeg' : 'mkvmerge', exe: ffmpeg || mkvmerge };
	});
	exclusive('tool', async (engine, browse) => {
		if (!['mkvmerge', 'ffmpeg'].includes(engine)) throw new Error('Неизвестная программа сборки.');
		if (engine === 'ffmpeg' && (!mkvmerge || !await isFile(mkvpropedit))) {
			throw new Error('Для автоматической сборки нужны mkvmerge и mkvpropedit. Выполните npm run prepare-tool.');
		}
		let file = browse ? null : await findTool(engine);
		if (!file) {
			const title = engine === 'ffmpeg' ? 'Выберите ffmpeg.exe из папки с ffprobe.exe' : 'Выберите mkvmerge.exe из MKVToolNix';
			const result = await dialog.showOpenDialog(win, {
				title, defaultPath: browse ? (ffmpeg || mkvmerge) : undefined,
				properties: ['openFile'], filters: [{ name: engine + '.exe', extensions: ['exe'] }]
			});
			if (result.canceled) return null;
			file = result.filePaths[0];
			if (path.basename(file).toLowerCase() !== engine + '.exe' || !await available(file)) {
				throw new Error(title + '.');
			}
			await fs.writeFile(setting(engine), file);
		}
		const tool = engine === 'mkvmerge' ? file : mkvmerge;
		const view = library && await readFolder(library.root, tool);
		mkvmerge = tool;
		ffmpeg = engine === 'ffmpeg' ? file : null;
		return { exe: file, view };
	});
	exclusive('folder', async (dropped, refresh) => {
		if (refresh) return readFolder(library.root, mkvmerge);
		if (dropped) return readFolder(dropped, mkvmerge);
		const result = await dialog.showOpenDialog(win, {
			title: 'Выберите папку с видео', defaultPath: library?.root, properties: ['openDirectory']
		});
		return result.canceled ? null : readFolder(result.filePaths[0], mkvmerge);
	});
	exclusive('merge', async selection => {
		controller = new AbortController();
		canOpen = false;
		try {
			if (!library || !await isFile(mkvmerge)) throw new Error('Проверьте папку и путь к mkvmerge.exe.');
			const hybrid = ffmpeg && { ffmpeg, ffprobe: probePath(ffmpeg), mkvpropedit };
			const result = await merge(library, selection, mkvmerge, controller.signal, data => {
				if (!win.isDestroyed()) win.webContents.send('progress', data);
			}, hybrid);
			canOpen = result.done > 0;
			return result;
		} finally {
			controller = null;
			if (closeAfterMerge) win.close();
		}
	});
	handle('cancel', () => (controller || scanning)?.abort());
	handle('open-output', async () => {
		if (!canOpen || !(await fs.stat(library.output)).isDirectory()) throw new Error('Папка недоступна.');
		const error = await shell.openPath(library.output);
		if (error) throw new Error(error);
	});
	win.on('close', event => {
		scanning?.abort();
		if (!controller) return;
		event.preventDefault();
		if (dialog.showMessageBoxSync(win, {
			type: 'question', message: 'Остановить сборку и выйти?',
			detail: 'Готовые файлы останутся в папке результата.',
			buttons: ['Продолжить сборку', 'Остановить и выйти'], cancelId: 0
		}) === 1) {
			closeAfterMerge = true;
			controller.abort();
		}
	});

	win.loadFile(path.join(__dirname, '../index.html'));
}

app.whenReady().then(() => {
	Menu.setApplicationMenu(null);
	nativeTheme.themeSource = 'dark';
	createWindow();
	app.on('activate', () => {
		if (!BrowserWindow.getAllWindows().length) createWindow();
	});
});
app.on('window-all-closed', () => {
	if (process.platform !== 'darwin') app.quit();
});
