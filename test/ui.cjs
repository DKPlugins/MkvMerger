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
		const switchTo = async engine => {
			await js('document.querySelector("#engine").value = ' + JSON.stringify(engine) +
				'; document.querySelector("#engine").dispatchEvent(new Event("change"))');
			await wait('!document.querySelector("#engine").disabled');
			assert.equal(await js('document.querySelector("#engine").value'), engine);
		};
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
		assert.equal(await js('document.querySelector("#engine").value'), 'ffmpeg');
		await capture('welcome');
		await switchTo('mkvmerge');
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
		const { tracks } = await identify(exe, path.join(opened, 'Серия 1.mkv'));
		assert.deepEqual(tracks.slice(1, 4).map(t => t.codec), ['AC-3', 'FLAC', 'AAC']);
		assert.equal(tracks.length, 5);
		await capture('done');
		win.setSize(800, 580);
		await capture('small');
		const sizes = await js('[document.documentElement.scrollWidth, innerWidth, document.documentElement.scrollHeight, innerHeight, document.querySelector("#merge").getBoundingClientRect().bottom]');
		assert.ok(sizes[0] <= sizes[1] && sizes[2] <= sizes[3] && sizes[4] <= sizes[3], JSON.stringify(sizes));
		await switchTo('ffmpeg');
		assert.match(await js('document.querySelector("#tool").title'), /ffmpeg\.exe/i);
		assert.ok(await js(`(() => {
			const select = document.querySelector('#engine');
			const box = select.getBoundingClientRect();
			const arrow = select.nextElementSibling.getBoundingClientRect();
			const y = arrow.top + arrow.height / 2;
			return Math.abs(y - box.top - box.height / 2) < 1 && box.right - arrow.right >= 8 &&
				document.elementFromPoint(arrow.left + arrow.width / 2, y) === select;
		})()`));
		assert.deepEqual(await numbers(), ['2', '1', '3']);
		assert.ok(await js('document.querySelector("#open").hidden'));
		await capture('ffmpeg');
		await click('#merge');
		await wait('!document.querySelector("#open").hidden');
		assert.equal(await js('document.querySelectorAll(".video.done").length'), 3);
		const second = path.join(opened, 'Серия 1 (2).mkv');
		assert.deepEqual((await identify(exe, second)).tracks.map(t => t.codec), tracks.map(t => t.codec));
		const info = JSON.parse(require('node:child_process').execFileSync(exe, ['-J', second], { windowsHide: true }));
		assert.match(info.container.properties.writing_application, /Lavf/);
		await switchTo('mkvmerge');
		assert.deepEqual(await numbers(), ['2', '1', '3']);
		dialog.showOpenDialog = async () => ({ canceled: true });
		await click('#tool');
		await wait('!document.querySelector("#tool").disabled');
		assert.match(await js('document.querySelector("#tool").title'), /mkvmerge\.exe/i);
		assert.deepEqual(errors, []);
		console.log('OK: выбор, порядок, обновление, mkvmerge → FFmpeg → mkvmerge, путь результата, размер окна');
	} finally {
		await fs.rm(base, { recursive: true, force: true, maxRetries: 3 });
	}
}

smoke().then(() => app.exit(0), error => {
	console.error(error);
	app.exit(1);
});
