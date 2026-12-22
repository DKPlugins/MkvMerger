'use strict';

const { app, dialog, shell } = require('electron');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const fs = require('node:fs/promises');
const path = require('node:path');
const assert = require('node:assert/strict');
const { fixture, exe } = require('./fixtures.cjs');
const { identify } = require('../src/merge');

async function smoke() {
	const { base, root } = await fixture();
	app.setPath('userData', process.env.MERGER_TEST_PROFILE);
	await fs.writeFile(path.join(process.env.MERGER_TEST_PROFILE, 'mkvmerge-path.txt'), exe);
	let opened;
	dialog.showOpenDialog = async () => ({ filePaths: [root] });
	shell.openPath = async file => { opened = file; return ''; };
	try {
		const created = once(app, 'browser-window-created');
		require('../src/main');
		const [, win] = await created;
		const page = win.webContents;
		const errors = [];
		page.on('console-message', info => {
			if (info.level === 'error') {
				console.error(info.lineNumber, info.message);
				errors.push(info.message);
			}
		});
		await once(page, 'did-finish-load');
		const js = code => page.executeJavaScript(code);
		const click = selector => js('document.querySelector(' + JSON.stringify(selector) + ').click()');
		async function wait(code) {
			for (let i = 0; i < 250; i++) {
				if (await js(code)) return;
				await delay(40);
			}
			throw new Error(code + '\n' + await js('document.body.innerText') + '\n' + errors.join('\n'));
		}
		async function capture(name) {
			if (!process.env.SCREENSHOTS) return;
			await delay(200);
			await fs.writeFile(path.join(process.env.SCREENSHOTS, name + '.png'), (await page.capturePage()).toPNG());
		}
		await wait('document.querySelector("#tool").classList.contains("ready")');
		await capture('welcome');
		await click('.browse');
		await wait('document.querySelectorAll(".track").length === 6 && !document.querySelector("#reload").disabled');
		const audio = i => click('#audio .track[data-id="' + i + '"] .choice');
		const numbers = () => js('Array.from(document.querySelectorAll("#audio .number"), el => el.textContent)');
		await audio(1);
		await audio(0);
		assert.deepEqual(await numbers(), ['2', '1', '']);
		await audio(1);
		await audio(1);
		assert.deepEqual(await numbers(), ['1', '2', '']);
		await click('#audio .track[data-id="1"] .arrows button');
		await audio(2);
		assert.deepEqual(await numbers(), ['2', '1', '3']);
		await click('#subtitles .clear');
		await click('#subtitles .track[data-id="1"] .choice');
		await click('#reload');
		await wait('!document.querySelector("#reload").disabled');
		assert.deepEqual(await numbers(), ['2', '1', '3']);
		await capture('selection');
		await click('#merge');
		await wait('!document.querySelector("#open").hidden');
		await click('#open');
		await wait('!document.querySelector("#open").disabled');
		assert.equal(opened, path.join(root, 'Сезон 1'));
		assert.equal(await js('document.querySelectorAll(".video.done").length'), 3);
		const tracks = await identify(exe, path.join(opened, 'Серия 1.mkv'));
		assert.deepEqual(tracks.slice(1, 4).map(t => t.codec), ['AC-3', 'FLAC', 'AAC']);
		assert.equal(tracks.length, 5);
		await capture('done');
		win.setSize(800, 580);
		await capture('small');
		const sizes = await js('[document.documentElement.scrollWidth, innerWidth, document.documentElement.scrollHeight, innerHeight, document.querySelector("#merge").getBoundingClientRect().bottom]');
		assert.ok(sizes[0] <= sizes[1] && sizes[2] <= sizes[3] && sizes[4] <= sizes[3], JSON.stringify(sizes));
		assert.deepEqual(errors, []);
		console.log('OK: выбор, порядок, повторный выбор, перестановка, обновление, MKV, путь результата, размер окна');
	} finally {
		await fs.rm(base, { recursive: true, force: true, maxRetries: 3 });
	}
}

smoke().then(() => app.exit(0), error => {
	console.error(error);
	app.exit(1);
});
