const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

// Remove the profile only after Chromium releases its file handles.
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'merger-profile-'));
try {
	const { error, status } = spawnSync(require('electron'), [path.join(__dirname, 'ui.cjs')], {
		env: { ...process.env, MERGER_TEST_PROFILE: profile }, windowsHide: true,
		timeout: 60000, stdio: 'inherit'
	});
	if (error) throw error;
	process.exitCode = status ?? 1;
} finally {
	fs.rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
}
