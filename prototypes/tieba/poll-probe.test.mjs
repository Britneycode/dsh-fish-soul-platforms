import assert from 'node:assert/strict';
import { createPollingProbe } from './poll-probe.mjs';

const NOW = 1_800_000_000;
const binding = { groupId: '90071992547409930', peerId: '2', groupType: 7 }; // synthetic type
const make = (options = {}) => createPollingProbe({ selfId: '1', bindings: [binding], textTypes: [42], ...options });
const message = (msg_id, options = {}) => ({ msg_id, msg_type: 42, text: 'synthetic',
  user: { user_id: '2' }, create_time: NOW, ...options });
const group = (...messages) => ({ group_id: binding.groupId, group_type: 7, messages });
const snapshot = (...objs) => ({ objs, err: null });
const out = [];
const accept = async (event) => { out.push(event); return true; };
const run = (probe, snap, cb = accept) => probe.consume(snap, NOW, cb);

assert.throws(() => make({ textTypes: [] }), /configuration/);
assert.throws(() => make({ bindings: [binding, binding] }), /binding/);
assert.throws(() => make({ selfId: '2' }), /binding/);
const probe = make();
assert.deepEqual(await run(probe, snapshot(group(message('10')))), { delivered: 0 }); // baseline
assert.deepEqual(await run(probe, snapshot(group(message('12'), message('11'), message('10')))), { delivered: 2 });
assert.deepEqual(out.map(x => x.messageId), ['12', '11']); // no ID or timestamp ordering assumption
assert.deepEqual(await run(probe, snapshot(group(message('11'), message('12')))), { delivered: 0 });
const rejected = [message('13'), message('14', { user: { user_id: '1' } }),
  message('15', { user: { user_id: '3' } }), message('16', { msg_type: 999 }),
  message('17', { create_time: NOW - 301 }), message('18', { create_time: NOW + 1 }),
  message('19', { text: '   ' })];
assert.equal((await run(probe, snapshot(group(...rejected)), async () => false)).delivered, 0);
assert.equal((await run(probe, snapshot(group(...rejected)))).delivered, 1); // explicit rejection may retry
assert.equal(out.at(-1).messageId, '13');
assert.equal((await run(probe, snapshot({ group_id: '999', group_type: 7, messages: [message('20')] }))).delivered, 0);
await assert.rejects(run(probe, { objs: [], err: new Error('offline') }), /unavailable/);
assert.equal((await run(probe, snapshot(group(message('21'))))).delivered, 0); // rebaseline after gap
assert.equal((await run(probe, snapshot(group(message('22'))))).delivered, 1);
await assert.rejects(run(probe, snapshot(group(message('23'), message('23')))), /ambiguous/);
assert.equal((await run(probe, snapshot(group(message('24'))))).delivered, 0);
await assert.rejects(run(probe, snapshot({ ...group(message('25')), group_type: 8 })), /bound group/);
assert.equal((await run(probe, snapshot(group()))).delivered, 0);
await assert.rejects(run(probe, snapshot(group(message('26'))), async () => { throw Error('uncertain'); }), /uncertain/);
assert.equal((await run(probe, snapshot(group(message('26'))))).delivered, 0);
const limited = make({ maxSeen: 1 });
await run(limited, snapshot(group(message('1'))));
await assert.rejects(run(limited, snapshot(group(message('2')))), /capacity/);
assert.equal((await run(limited, snapshot(group(message('2'))))).delivered, 0);
const asyncProbe = make();
await run(asyncProbe, snapshot(group()));
let release;
const pending = run(asyncProbe, snapshot(group(message('30'))), () => new Promise(resolve => { release = resolve; }));
await assert.rejects(run(asyncProbe, snapshot(group(message('31')))), /concurrent/);
release(true);
assert.equal((await pending).delivered, 1);
// A group absent on initial snapshot is baselined when first observed, not treated as live.
const absent = make();
await run(absent, snapshot());
assert.equal((await run(absent, snapshot(group(message('32'))))).delivered, 0);
assert.equal((await run(absent, snapshot(group(message('33'))))).delivered, 1);
// Message IDs are scoped to a group, even when they are identical.
const other = { groupId: '200', peerId: '3', groupType: 7 };
const twoGroups = make({ bindings: [binding, other] });
const otherGroup = (...messages) => ({ group_id: '200', group_type: 7, messages });
await run(twoGroups, snapshot(group(), otherGroup()));
const secondPeerMessage = message('99', { user: { user_id: '3' } });
assert.equal((await run(twoGroups, snapshot(group(message('99')), otherGroup(secondPeerMessage)))).delivered, 2);
// A malformed later group prevents earlier callbacks in the same snapshot.
const validateFirst = make({ bindings: [binding, other] });
await run(validateFirst, snapshot(group(), otherGroup()));
let calls = 0;
await assert.rejects(run(validateFirst, snapshot(group(message('100')), otherGroup(message('bad'))),
  async () => { calls++; return true; }), /invalid/);
assert.equal(calls, 0);
assert.equal((await run(validateFirst, snapshot(group(message('100'))))).delivered, 0);
const unknownResult = make();
await run(unknownResult, snapshot(group()));
await assert.rejects(run(unknownResult, snapshot(group(message('101'))), async () => undefined), /uncertain/);
assert.equal((await run(unknownResult, snapshot(group(message('101'))))).delivered, 0);
console.log('offline polling probe: all assertions passed');
