// Offline host-contract check for registry.json.
// Never downloads or imports floating code from another repository branch in CI (PR #3 supply-chain fix).
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateRegistry } from './check-registry.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
try {
	const raw = await readFile(resolve(root, 'registry.json'));
	if (raw.byteLength > 256 * 1024) throw new Error('registry.json exceeds host 256KB download cap');
	const data = JSON.parse(raw.toString('utf8'));
	const count = await validateRegistry(data, root);
	console.log(`host catalog contract (offline): ${count} entries accepted`);
} catch (err) {
	console.error(`host catalog contract: ${err.message}`);
	process.exitCode = 1;
}
