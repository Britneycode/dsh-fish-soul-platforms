// Cross-platform runner for Python unit tests (handles python3 on Linux/macOS and python on Windows).
import { spawnSync } from 'node:child_process';

const candidates = process.platform === 'win32' ? ['python', 'python3'] : ['python3', 'python'];
let lastError = null;
for (const bin of candidates) {
	const r = spawnSync(bin, ['test/tieba-public-read.py'], { stdio: 'inherit', windowsHide: true });
	if (r.error && r.error.code === 'ENOENT') {
		lastError = r.error;
		continue;
	}
	process.exit(r.status ?? 1);
}
console.error(`Python interpreter not found (${lastError?.message ?? 'missing'})`);
process.exit(1);
