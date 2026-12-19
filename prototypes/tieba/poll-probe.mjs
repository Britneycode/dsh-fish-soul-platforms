// Offline experiment only: consumes constructed snapshots, never talks to Tieba.
// IDs are decimal strings so a hypothetical cross-language boundary cannot round them.
const id = (value) => typeof value === 'string' && /^[1-9][0-9]*$/.test(value);
const integer = (value) => Number.isSafeInteger(value);

export function createPollingProbe({ selfId, bindings, textTypes, maxSeen = 1000 }) {
  if (!id(selfId) || !Array.isArray(bindings) || bindings.length === 0 ||
      !Array.isArray(textTypes) || textTypes.length === 0 ||
      !textTypes.every(integer) || !Number.isSafeInteger(maxSeen) || maxSeen < 1) {
    throw new TypeError('invalid probe configuration');
  }
  const groups = new Map();
  for (const binding of bindings) {
    if (!binding || !id(binding.groupId) || !id(binding.peerId) ||
        binding.peerId === selfId || !integer(binding.groupType) || groups.has(binding.groupId)) {
      throw new TypeError('invalid or duplicate binding');
    }
    groups.set(binding.groupId, { ...binding });
  }
  const allowedTypes = new Set(textTypes);
  let seen = new Set();
  let baselined = new Set();
  let busy = false;
  const reset = () => { seen = new Set(); baselined = new Set(); };
  const key = (groupId, messageId) => `${groupId}:${messageId}`;

  async function consume(snapshot, now, onMessage) {
    if (busy) throw new Error('concurrent snapshots are not supported');
    if (!integer(now) || typeof onMessage !== 'function') throw new TypeError('invalid arguments');
    busy = true;
    try {
      if (!snapshot || snapshot.err !== null || !Array.isArray(snapshot.objs)) {
        throw new Error('snapshot unavailable');
      }
      const selected = [];
      const groupIds = new Set();
      for (const group of snapshot.objs) {
        if (!group || !id(group.group_id)) throw new Error('invalid group');
        const binding = groups.get(group.group_id);
        if (!binding) continue;
        if (groupIds.has(group.group_id) || group.group_type !== binding.groupType || !Array.isArray(group.messages)) {
          throw new Error('invalid or ambiguous bound group');
        }
        groupIds.add(group.group_id);
        const messageIds = new Set();
        for (const message of group.messages) {
          if (!message || !id(message.msg_id) || messageIds.has(message.msg_id) ||
              !integer(message.msg_type) || !integer(message.create_time) ||
              typeof message.text !== 'string' || !message.user || !id(message.user.user_id)) {
            throw new Error('invalid or ambiguous message');
          }
          messageIds.add(message.msg_id);
        }
        selected.push({ group, binding });
      }
      // Refuse the whole snapshot before callbacks if the bounded memory could overflow.
      const additions = new Set();
      for (const { group } of selected) {
        for (const message of group.messages) {
          const messageKey = key(group.group_id, message.msg_id);
          if (!seen.has(messageKey)) additions.add(messageKey);
        }
      }
      if (seen.size + additions.size > maxSeen) throw new Error('seen capacity exceeded');

      let delivered = 0;
      for (const { group, binding } of selected) {
        if (!baselined.has(group.group_id)) {
          for (const message of group.messages) seen.add(key(group.group_id, message.msg_id));
          baselined.add(group.group_id);
          continue;
        }
        for (const message of group.messages) {
          const messageKey = key(group.group_id, message.msg_id);
          if (seen.has(messageKey)) continue;
          const eligible = message.user.user_id === binding.peerId && allowedTypes.has(message.msg_type) &&
            message.text.trim().length > 0 && message.create_time <= now && message.create_time >= now - 300;
          if (!eligible) { seen.add(messageKey); continue; }
          // Strict false means rejected with no side effect; thrown errors trigger rebaseline.
          const accepted = await onMessage({ groupId: group.group_id, peerId: binding.peerId,
            messageId: message.msg_id, text: message.text, createdAt: message.create_time });
          if (accepted !== true && accepted !== false) throw new Error('callback result uncertain');
          if (accepted) { seen.add(messageKey); delivered++; }
        }
      }
      return { delivered };
    } catch (error) {
      // Fail closed on malformed/unavailable snapshots and uncertain callback outcomes.
      reset();
      throw error;
    } finally { busy = false; }
  }
  return { consume };
}
