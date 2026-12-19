// Synthetic-only connector contract. This module has no network, files or credentials.
const isId = value => typeof value === 'string' && /^fixture-[A-Za-z0-9_-]{1,64}$/.test(value);
const key = (...values) => JSON.stringify(values);

export function createFixtureStore() {
  const accounts = new Map();
  return {
    read(account) {
      const value = accounts.get(account);
      return value ? { cursor: value.cursor, seen: [...value.seen] } : { cursor: null, seen: [] };
    },
    write(account, value) { accounts.set(account, { cursor: value.cursor, seen: [...value.seen] }); }
  };
}

export function createRecoveryFixture({ accountId, bindings, store, maxSeen = 1000 }) {
  if (!isId(accountId) || !Array.isArray(bindings) || !bindings.length ||
      !store || typeof store.read !== 'function' || typeof store.write !== 'function' ||
      !Number.isSafeInteger(maxSeen) || maxSeen < 1) throw new TypeError('invalid configuration');
  const allowed = new Set();
  for (const binding of bindings) {
    if (!binding || !isId(binding.peerId) || binding.peerId === accountId || !isId(binding.conversationId)) {
      throw new TypeError('invalid binding');
    }
    const target = key(binding.peerId, binding.conversationId);
    if (allowed.has(target)) throw new TypeError('duplicate binding');
    allowed.add(target);
  }
  let state = 'stopped';
  let started = false;
  let busy = false;
  let generation = 0;
  let onMessage;
  let targets = new Set();
  const observedKey = event => key(event.peerId, event.conversationId, event.messageId);
  function validate(event) {
    if (!event || !isId(event.accountId) || !isId(event.peerId) || !isId(event.conversationId) ||
        !isId(event.messageId) || typeof event.kind !== 'string' || typeof event.fromSelf !== 'boolean' ||
        typeof event.text !== 'string' || event.text.length > 16000) throw new TypeError('invalid fixture event');
    return event.accountId === accountId && event.peerId !== accountId &&
      allowed.has(key(event.peerId, event.conversationId));
  }
  function load() {
    const value = store.read(accountId);
    if (!value || !(value.cursor === null || isId(value.cursor)) || !Array.isArray(value.seen) ||
        value.seen.length > maxSeen || !value.seen.every(item => typeof item === 'string')) {
      throw new Error('invalid fixture checkpoint');
    }
    return { cursor: value.cursor, seen: new Set(value.seen) };
  }
  function save(value) { store.write(accountId, { cursor: value.cursor, seen: [...value.seen] }); }
  function enterSync() { state = 'syncing'; targets = new Set(); generation++; }
  return {
    start(callback) {
      if (started || typeof callback !== 'function') throw new Error('invalid start');
      load(); // reject malformed checkpoint before changing state
      started = true; onMessage = callback; enterSync();
    },
    checkpoint() { return load().cursor; },
    disconnect() {
      if (state === 'stopped') throw new Error('not started');
      enterSync();
    },
    sync({ history, cursor } = {}) {
      if (state !== 'syncing' || busy) throw new Error('not ready to sync');
      if (!Array.isArray(history) || !isId(cursor)) throw new TypeError('invalid sync fixture');
      const current = load();
      // All input is validated before committing the fixture checkpoint.
      for (const event of history) if (validate(event)) current.seen.add(observedKey(event));
      if (current.seen.size > maxSeen) throw new Error('seen capacity exceeded');
      current.cursor = cursor;
      save(current); // the fixture store is memory-only; no actual durable transaction
      state = 'live';
    },
    async injectLive(event) {
      if (busy) throw new Error('concurrent injection');
      if (state !== 'live') return { status: 'not-live' };
      if (!validate(event) || event.kind !== 'private-text' || event.fromSelf || !event.text.trim()) {
        return { status: 'ignored' };
      }
      const current = load();
      const message = observedKey(event);
      if (current.seen.has(message)) return { status: 'duplicate' };
      if (current.seen.size >= maxSeen) { enterSync(); throw new Error('seen capacity exceeded'); }
      busy = true;
      const epoch = generation;
      try {
        const result = await onMessage({ ...event });
        if (state !== 'live' || generation !== epoch) return { status: 'uncertain' };
        if (result === false) return { status: 'rejected' }; // callback promises no side effects
        if (result !== true) throw new Error('uncertain callback result');
        current.seen.add(message);
        save(current);
        targets.add(key(event.peerId, event.conversationId));
        return { status: 'accepted' };
      } catch (error) {
        if (state !== 'stopped') enterSync();
        throw error;
      } finally { busy = false; }
    },
    sendText({ accountId: targetAccount, peerId, conversationId, text } = {}) {
      if (state !== 'live' || targetAccount !== accountId || !isId(peerId) || !isId(conversationId) ||
          !targets.has(key(peerId, conversationId)) || typeof text !== 'string' || !text.trim() || text.length > 16000) {
        return { status: 'failed' };
      }
      return { status: 'simulated' }; // no external send
    },
    stop() { state = 'stopped'; generation++; targets = new Set(); }
  };
}
