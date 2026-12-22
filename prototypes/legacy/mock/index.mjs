// Offline development example only: no network, accounts, credentials or real Tieba.
export const apiVersion = 1;
export const instances = [];
export function createPlugin() {
 let onMessage = null;
 const plugin = {
  sent: [],
  async start(api) { onMessage = api.onMessage; },
  async stop() { onMessage = null; },
  async inject(event) { return onMessage ? await onMessage(event) : false; },
  async sendText(message) { if (!onMessage) return { status: 'failed' }; plugin.sent.push(structuredClone(message)); return { status: 'sent' }; }
 };
 instances.push(plugin);
 return plugin;
}
