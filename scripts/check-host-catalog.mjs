// Checks registry.json with the catalog parser on the fish host's main branch.
// Needs network access, so it runs as a separate CI step rather than in npm test.
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const HOST = 'https://raw.githubusercontent.com/Britneycode/dsh-fish-soul/main/lib/';
const files = ['platform-catalog.js', 'bounded-response.js'];
const dir = await mkdtemp(join(tmpdir(), 'fish-catalog-'));
try {
 for (const name of files) {
  const res = await fetch(HOST + name, { signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`download ${name}: HTTP ${res.status}`);
  await writeFile(join(dir, name), await res.text());
 }
 const { loadPlatformCatalog } = await import(pathToFileURL(join(dir, files[0])).href);
 const body = await readFile(new URL('../registry.json', import.meta.url));
 const expected = JSON.parse(body).plugins.length;
 const result = await loadPlatformCatalog(async () => new Response(body, { status: 200 }));
 if (!result.ok || result.plugins.length !== expected) throw new Error('registry.json is rejected by the fish host catalog parser');
 console.log(`host catalog: ${expected} entries accepted`);
} catch (err) {
 console.error(`host catalog: ${err.message}`);
 process.exitCode = 1;
} finally {
 await rm(dir, { recursive: true, force: true });
}
