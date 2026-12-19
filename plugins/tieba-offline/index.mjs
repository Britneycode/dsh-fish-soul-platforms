// Offline-only adapter for the synthetic Tieba sidecar. No real platform API.
import { startFixture } from '../../prototypes/tieba/host.mjs';

export const apiVersion = 1;
export const instances = [];
const account = 'fixture-bot';
const allowed = ['alice', 'bob'];
const platform = 'mock-tieba';

export function createPlugin() {
 let state = 'idle';
 let fixture = null;
 const plugin = {
  sent: [],
  async start({ onMessage }) {
   if (state !== 'idle' || typeof onMessage !== 'function') throw new Error('invalid startup');
   state = 'starting';
   let created;
   try {
    created = await startFixture({ accountId: account, allowList: allowed, onMessage: async (event) => {
     if (state !== 'running' || !Number.isFinite(event.timeMs) || event.fromSelf !== false) return false;
     return await onMessage({
      identity: { platform, account: event.accountId, peer: event.userId, conversation: event.conversationId },
      messageId: event.messageId, text: event.text, timeMs: event.timeMs, live: true, fromSelf: false, chatType: 'private'
     });
    } });
   } catch (error) { state = 'stopped'; throw error; }
   if (state !== 'starting') { await created.stop(); return; }
   fixture = created;
   state = 'running';
  },
  async stop() {
   state = 'stopped';
   const old = fixture;
   fixture = null;
   await old?.stop();
  },
  async sendText({ identity, text } = {}) {
   if (state !== 'running' || !fixture || identity?.platform !== platform || identity?.account !== account) return { status: 'failed' };
   try {
    const result = await fixture.sendText({ accountId: identity.account, userId: identity.peer, conversationId: identity.conversation }, text);
    if (result?.simulated !== true) return { status: 'unknown' };
    plugin.sent.push(structuredClone({ identity, text }));
    return { status: 'sent' };
   } catch (error) {
    return { status: error?.message === 'delivery unknown' ? 'unknown' : 'failed' };
   }
  },
  async injectFixture(event) {
   if (state !== 'running' || !fixture) return false;
   await fixture.injectFixture(event);
   return true;
  },
  async failNextFixtureSend(mode) {
   if (state !== 'running' || !fixture) return false;
   await fixture.failNextFixtureSend(mode);
   return true;
  }
 };
 instances.push(plugin);
 return plugin;
}
