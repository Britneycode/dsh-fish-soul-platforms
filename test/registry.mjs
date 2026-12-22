import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { validateRegistry } from '../scripts/check-registry.mjs';

const root = await mkdtemp(join(tmpdir(), 'fish-registry-'));
const entry = {id:'example',name:'Example',kind:'dsh-tool',status:'experimental',source:{type:'local',path:'plugins/example'},capabilities:['public-read'],summary:'Example only'};
const registry = (...plugins) => ({schemaVersion:1, plugins});
try {
 await mkdir(join(root,'plugins','example'),{recursive:true});
 await writeFile(join(root,'plugins','example','README.md'),'Example');
 await writeFile(join(root,'plugins','example','package.json'),JSON.stringify({name:'dsh-fish-example',version:'0.1.0'}));
 assert.equal(await validateRegistry(registry(entry),root),1);
 assert.equal(await validateRegistry(registry({...entry,install:{npm:'dsh-fish-example',version:'0.1.0'}}),root),1);
 await assert.rejects(validateRegistry(registry({...entry,install:{npm:'dsh-fish-soul',version:'0.1.0'}}),root));
 await assert.rejects(validateRegistry(registry({...entry,install:{npm:'dsh-fish-example',version:'^0.1.0'}}),root));
 await assert.rejects(validateRegistry(registry({...entry,install:{npm:'dsh-fish-example',version:'latest'}}),root));
 await assert.rejects(validateRegistry(registry({...entry,install:{npm:'BAD NAME',version:'0.1.0'}}),root));
 await assert.rejects(validateRegistry(registry({...entry,install:{npm:'dsh-fish-other',version:'0.1.0'}}),root));
 await assert.rejects(validateRegistry(registry({...entry,install:{npm:'dsh-fish-example',version:'0.2.0'}}),root));
 await assert.rejects(validateRegistry(registry({...entry,install:{npm:'dsh-fish-example',version:'0.1.0',extra:1}}),root));
 await writeFile(join(root,'plugins','example','package.json'),JSON.stringify({name:'dsh-fish-example',version:'0.1.0',private:true}));
 await assert.rejects(validateRegistry(registry({...entry,install:{npm:'dsh-fish-example',version:'0.1.0'}}),root));
 await assert.rejects(validateRegistry(registry(entry,entry),root));
 await assert.rejects(validateRegistry(registry({...entry,source:{type:'local',path:'plugins/../other'}}),root));
 await assert.rejects(validateRegistry(registry({...entry,capabilities:['exec']}),root));
 await assert.rejects(validateRegistry(registry({...entry,status:'approved'}),root));
 await symlink(tmpdir(),join(root,'plugins','escape'), process.platform === 'win32' ? 'junction' : 'dir');
 await assert.rejects(validateRegistry(registry({...entry,source:{type:'local',path:'plugins/escape'}}),root));
 const external={...entry,source:{type:'github',repository:'https://github.com/user/repo',commit:'a'.repeat(40),path:'plugin'}};
 assert.equal(await validateRegistry(registry(external),root),1);
 assert.equal(await validateRegistry(registry({...external,install:{npm:'@scope/dsh-ext',version:'1.2.3-rc.1'}}),root),1);
 await assert.rejects(validateRegistry(registry({...external,install:{npm:'dsh-fish-soul',version:'1.0.0'}}),root));
 await assert.rejects(validateRegistry(registry({...external,source:{...external.source,repository:'https://github.com.evil.example/user/repo'}}),root));
 await assert.rejects(validateRegistry(registry({...external,source:{...external.source,commit:'main'}}),root));
 await assert.rejects(validateRegistry(registry({...external,source:{...external.source,repository:'https://github.com/../..'}}),root));
 console.log('registry validation: valid, duplicate, escaping, unsupported, install and external sources OK');
} finally { await rm(root,{recursive:true,force:true}); }
