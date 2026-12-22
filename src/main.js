'use strict';

const { app, BrowserWindow, dialog, ipcMain, shell, nativeTheme, Menu } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const { scan, describe, inspect } = require('./library');
const { identify, merge } = require('./merge');

async function isFile(file) {
	return file && path.isAbsolute(file) && (await fs.stat(file).catch(() => null))?.isFile();
}

async function findTool() {
	const saved = await fs.readFile(path.join(app.getPath('userData'), 'mkvmerge-path.txt'), 'utf8').catch(() => '');
	const folders = [process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter(Boolean)
		.map(dir => path.join(dir, 'MKVToolNix'));
	folders.push(...(process.env.PATH || '').split(path.delimiter).filter(dir => path.isAbsolute(dir)));
	const bundled = app.isPackaged ? process.resourcesPath : path.join(__dirname, '..', 'build');
	const candidates = [path.join(bundled, 'mkvtoolnix', 'mkvmerge.exe'),
		...folders.map(dir => path.join(dir, 'mkvmerge.exe'))];
	if (path.basename(saved).toLowerCase() === 'mkvmerge.exe') candidates.unshift(saved);
	for (const file of new Set(candidates)) if (await isFile(file)) return file;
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
	let exe;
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
					tool === exe ? library?.metadata : undefined, signal);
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
		exe = await findTool();
		return { exe };
	});
	exclusive('tool', async () => {
		const result = await dialog.showOpenDialog(win, {
			title: 'Выберите mkvmerge.exe из MKVToolNix',
			defaultPath: exe || path.join(process.env.ProgramFiles || 'C:\\Program Files', 'MKVToolNix'),
			properties: ['openFile'], filters: [{ name: 'mkvmerge.exe', extensions: ['exe'] }]
		});
		if (result.canceled) return null;
		const file = result.filePaths[0];
		if (path.basename(file).toLowerCase() !== 'mkvmerge.exe' || !await isFile(file)) {
			throw new Error('Выберите файл mkvmerge.exe.');
		}
		const view = library && await readFolder(library.root, file);
		await fs.writeFile(path.join(app.getPath('userData'), 'mkvmerge-path.txt'), file);
		exe = file;
		return { exe, view };
	});
	exclusive('folder', async (dropped, refresh) => {
		if (refresh) return readFolder(library.root, exe);
		if (dropped) return readFolder(dropped, exe);
		const result = await dialog.showOpenDialog(win, {
			title: 'Выберите папку с видео', defaultPath: library?.root, properties: ['openDirectory']
		});
		return result.canceled ? null : readFolder(result.filePaths[0], exe);
	});
	exclusive('merge', async selection => {
		controller = new AbortController();
		canOpen = false;
		try {
			if (!library || !exe || !await isFile(exe)) throw new Error('Проверьте папку и путь к mkvmerge.exe.');
			const result = await merge(library, selection, exe, controller.signal, data => {
				if (!win.isDestroyed()) win.webContents.send('progress', data);
			});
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
