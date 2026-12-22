import assert from 'node:assert/strict';
import { apiVersion, createPlugin } from '../prototypes/legacy/tieba-offline/index.mjs';
assert.equal(apiVersion, 1);
const plugin = createPlugin();
const event = (userId, id, patch = {}) => ({ kind:'private-text', live:true, accountId:'fixture-bot', userId, conversationId:`c-${userId}`, messageId:id, text:'你好', timeMs:Date.now(), fromSelf:false, ...patch });
const identity = (peer) => ({ platform:'mock-tieba', account:'fixture-bot', peer, conversation:`c-${peer}` });
const received = [];
assert.equal(await plugin.injectFixture(event('alice','before')), false);
await plugin.start({ onMessage: async (e) => { received.push(e); return true; } });
try {
 await plugin.injectFixture(event('unknown','deny'));
 await plugin.injectFixture(event('alice','history',{live:false}));
 await plugin.injectFixture(event('alice','missing-time',{timeMs:undefined}));
 await plugin.injectFixture(event('alice','self-flag',{fromSelf:true}));
 await plugin.injectFixture(event('alice','missing-self',{fromSelf:undefined}));
 assert.equal(received.length,0);
 await plugin.injectFixture(event('alice','a'));
 await plugin.injectFixture(event('bob','b'));
 await plugin.injectFixture(event('alice','a'));
 assert.deepEqual(received.map(e=>e.identity),[identity('alice'),identity('bob')]);
 assert.ok(received.every(e=>e.live===true && e.fromSelf===false && e.chatType==='private' && Number.isFinite(e.timeMs)));
 assert.deepEqual(await plugin.sendText({identity:identity('alice'),text:'回复'}),{status:'sent'});
 assert.deepEqual(plugin.sent,[{identity:identity('alice'),text:'回复'}]);
 assert.deepEqual(await plugin.sendText({identity:{...identity('alice'),account:'wrong'},text:'回复'}),{status:'failed'});
 assert.deepEqual(await plugin.sendText({identity:identity('unknown'),text:'回复'}),{status:'failed'});
 await plugin.failNextFixtureSend('reject');
 assert.deepEqual(await plugin.sendText({identity:identity('alice'),text:'回复'}),{status:'failed'});
 await plugin.failNextFixtureSend('unknown');
 assert.deepEqual(await plugin.sendText({identity:identity('alice'),text:'回复'}),{status:'unknown'});
 assert.deepEqual(await plugin.sendText({identity:identity('alice'),text:'不可重试'}),{status:'failed'});
 assert.equal(plugin.sent.length,1, 'failed or unknown sends must not be recorded as sent');
} finally { await plugin.stop(); }
assert.equal(await plugin.injectFixture(event('alice','after')),false);
assert.deepEqual(await plugin.sendText({identity:identity('alice'),text:'关闭'}),{status:'failed'});

let rejectedCount = 0;
const rejected = createPlugin();
await rejected.start({onMessage: async () => { rejectedCount++; return false; }});
try {
 await rejected.injectFixture(event('alice','refused'));
 await rejected.injectFixture(event('alice','refused'));
 assert.equal(rejectedCount,2);
 assert.deepEqual(await rejected.sendText({identity:identity('alice'),text:'不应发送'}),{status:'failed'});
} finally { await rejected.stop(); }

const immediate = createPlugin();
let immediateSent;
await immediate.start({onMessage: async ({identity}) => { immediateSent=await immediate.sendText({identity,text:'立刻回复'});return true; }});
try { await immediate.injectFixture(event('alice','immediate')); assert.deepEqual(immediateSent,{status:'sent'}); }
finally { await immediate.stop(); }

const race = createPlugin();
const starting = race.start({onMessage: async () => true});
await race.stop(); await starting;
assert.equal(await race.injectFixture(event('alice','race')),false);
console.log('tieba offline plugin: passed');
