import { readFile, realpath, stat } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const keys = (obj, expected) => obj && typeof obj === 'object' && !Array.isArray(obj) && Object.keys(obj).sort().join(',') === expected.sort().join(',');
const text = (s, max) => typeof s === 'string' && s.trim() === s && s.length > 0 && s.length <= max && !/[\x00-\x1f\x7f]/u.test(s);
const safePath = (p) => typeof p === 'string' && p.length <= 400 && /^(?:[a-z0-9][a-z0-9._-]*)(?:\/[a-z0-9][a-z0-9._-]*)*$/u.test(p) && p.split('/').every((part) => part !== '.' && part !== '..');
const NPM_NAME_RE = /^(?:@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/u;
const EXACT_VER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u;
const BASE_KEYS = ['id', 'name', 'kind', 'status', 'source', 'capabilities', 'summary'];

function validateInstall(install) {
 if (!keys(install, ['npm', 'version'])) throw new Error('invalid install fields');
 if (typeof install.npm !== 'string' || install.npm.length > 214 || !NPM_NAME_RE.test(install.npm) || install.npm === 'dsh-fish-soul' || install.npm.startsWith('@deepseek-ai/')) throw new Error('invalid install npm name');
 if (typeof install.version !== 'string' || install.version.length > 64 || !EXACT_VER_RE.test(install.version)) throw new Error('invalid install version');
}

export async function validateRegistry(data, dir = root) {
 if (!keys(data, ['schemaVersion', 'plugins']) || data.schemaVersion !== 1 || !Array.isArray(data.plugins) || data.plugins.length > 200) throw new Error('invalid registry root');
 const ids = new Set();
 const npmNames = new Set();
 for (const item of data.plugins) {
  const hasInstall = item && typeof item === 'object' && !Array.isArray(item) && Object.prototype.hasOwnProperty.call(item, 'install');
  if (!keys(item, hasInstall ? [...BASE_KEYS, 'install'] : BASE_KEYS)) throw new Error('invalid entry fields');
  if (typeof item.id !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(item.id) || item.id.length > 60 || ids.has(item.id)) throw new Error('invalid or duplicate id');
  ids.add(item.id);
  if (!text(item.name, 80) || !text(item.summary, 300)) throw new Error('invalid text');
  if (!['dsh-tool', 'fish-platform'].includes(item.kind) || !['experimental', 'stable'].includes(item.status)) throw new Error('invalid kind or status');
  if (!Array.isArray(item.capabilities) || item.capabilities.length === 0 || item.capabilities.some((v) => !['public-read', 'private-read', 'send'].includes(v)) || new Set(item.capabilities).size !== item.capabilities.length) throw new Error('invalid capabilities');
  if (hasInstall) {
   validateInstall(item.install);
   if (npmNames.has(item.install.npm)) throw new Error('duplicate install npm name');
   npmNames.add(item.install.npm);
  }
  const s = item.source;
  if (s?.type === 'local') {
   if (!keys(s, ['type', 'path']) || !safePath(s.path) || !s.path.startsWith('plugins/')) throw new Error('invalid local source');
   const base = await realpath(dir);
   const actual = await realpath(resolve(base, s.path));
   const rel = relative(base, actual);
   if (rel === '' || rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel) || !(await stat(actual)).isDirectory()) throw new Error('local path escapes repository');
   if (!(await stat(resolve(actual, 'README.md'))).isFile()) throw new Error('local plugin needs README');
   if (hasInstall) {
    const pkg = JSON.parse(await readFile(resolve(actual, 'package.json'), 'utf8'));
    if (pkg.private === true) throw new Error('installable local plugin cannot be private');
    if (pkg.name !== item.install.npm || pkg.version !== item.install.version) throw new Error('install metadata must match package.json');
    if (Array.isArray(pkg.files)) {
     for (const entry of pkg.files) {
      if (typeof entry !== 'string' || entry.includes('..') || isAbsolute(entry)) throw new Error('invalid package files entry');
      await stat(resolve(actual, entry));
     }
    }
    const patch = pkg.dsh?.bundle?.patch;
    if (typeof patch === 'string' && patch.trim() !== '') {
     const patchPath = await realpath(resolve(actual, patch));
     const patchRel = relative(actual, patchPath);
     if (patchRel === '' || patchRel === '..' || patchRel.startsWith('..' + sep) || isAbsolute(patchRel) || !(await stat(patchPath)).isFile()) {
      throw new Error('bundle patch escapes plugin dir or missing');
     }
    }
   }
  } else if (s?.type === 'github') {
   if (!keys(s, ['type', 'repository', 'commit', 'path']) || !/^https:\/\/github\.com\/[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_-][A-Za-z0-9_.-]{0,99}$/u.test(s.repository) || !/^[0-9a-f]{40}$/u.test(s.commit) || !safePath(s.path)) throw new Error('invalid external source');
  } else throw new Error('invalid source type');
 }
 return ids.size;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
 try {
  const data = JSON.parse(await readFile(resolve(root, 'registry.json'), 'utf8'));
  console.log(`registry: ${await validateRegistry(data)} entries valid`);
 } catch (err) { console.error(`registry: ${err.message}`); process.exitCode = 1; }
}
