// Offline unit and contract tests for plugins/qq-official-bot (no live QQ Open Platform requests).
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TokenManager, QqBotGatewayWs, GROUP_AND_C2C_INTENT, apiBaseFor } from '../plugins/qq-official-bot/gateway-ws.mjs';
import { QqBotRestApi } from '../plugins/qq-official-bot/rest-api.mjs';
import { createConfigStore, maskSecret } from '../plugins/qq-official-bot/config-store.mjs';
import { BRIDGE_SYMBOL, PENDING_SYMBOL, createQqOfficialBotAdapter, apply } from '../plugins/qq-official-bot/index.mjs';

const tmp = mkdtempSync(join(tmpdir(), 'qqbot-test-'));
try {
	// 1. Config store: masked secret, atomic save, keep old secret when omitted
	const cfgPath = join(tmp, 'qqbot-config.json');
	const store = createConfigStore({ filePath: cfgPath });
	store.update({ enabled: true, appId: '1001', clientSecret: 'super-secret-xyz9', sandbox: true });
	assert.equal(store.view().hasSecret, true);
	assert.equal(store.view().secretPreview, '****xyz9');
	assert.equal('clientSecret' in store.view(), false, 'getConfigView must never expose plaintext secret');
	store.update({ appId: '1002', clientSecret: '' });
	assert.equal(store.get().clientSecret, 'super-secret-xyz9', 'blank secret keeps existing value');
	assert.equal(JSON.parse(readFileSync(cfgPath, 'utf8')).appId, '1002');
	assert.equal(maskSecret('ab'), '****');
	console.log('✓ 1. config-store masks secrets and persists atomically');

	// 2. TokenManager: caches token and refreshes 60s before expiry
	let nowMs = 1_700_000_000_000;
	let tokenCalls = 0;
	const tokenMgr = new TokenManager({
		getConfig: () => ({ appId: '1001', clientSecret: 'sec' }),
		now: () => nowMs,
		fetchImpl: async (url, init) => {
			tokenCalls++;
			assert.equal(url, 'https://bots.qq.com/app/getAppAccessToken');
			assert.deepEqual(JSON.parse(init.body), { appId: '1001', clientSecret: 'sec' });
			return new Response(JSON.stringify({ access_token: `tok-${tokenCalls}`, expires_in: 7200 }), { status: 200 });
		}
	});
	assert.equal(await tokenMgr.getToken(), 'tok-1');
	nowMs += 7000_000;
	assert.equal(await tokenMgr.getToken(), 'tok-1', 'still cached before 60s margin');
	nowMs += 150_000;
	assert.equal(await tokenMgr.getToken(), 'tok-2', 'refreshes within 60s of expiry');
	assert.equal(apiBaseFor(false), 'https://api.sgroup.qq.com');
	assert.equal(apiBaseFor(true), 'https://sandbox.api.sgroup.qq.com');
	console.log('✓ 2. TokenManager caching, early refresh, and sandbox endpoint');

	// 3. WebSocket Gateway: Hello -> Identify (1<<25) -> READY -> Dispatch -> Resume -> Invalid Session
	class FakeWs {
		static instances = [];
		constructor(url) { this.url = url; this.sent = []; FakeWs.instances.push(this); }
		send(data) { this.sent.push(JSON.parse(data)); }
		close() { this.closed = true; }
		emit(obj) { this.onmessage?.({ data: JSON.stringify(obj) }); }
	}
	const wsEvents = [];
	const wsClient = new QqBotGatewayWs({
		getConfig: () => ({ enabled: true, sandbox: true }),
		tokenManager: { getToken: async () => 't-ws', invalidate: () => {} },
		WebSocketImpl: FakeWs,
		fetchImpl: async (url, init) => {
			assert.equal(url, 'https://sandbox.api.sgroup.qq.com/gateway');
			assert.equal(init.headers.Authorization, 'QQBot t-ws');
			return new Response(JSON.stringify({ url: 'wss://sandbox.api.sgroup.qq.com/websocket' }), { status: 200 });
		},
		onEvent: (t, d) => wsEvents.push({ t, d })
	});
	wsClient.stopped = false;
	await wsClient.connect();
	const w1 = FakeWs.instances[0];
	w1.emit({ op: 10, d: { heartbeat_interval: 45_000 } });
	assert.equal(w1.sent[0].op, 2);
	assert.equal(w1.sent[0].d.intents, GROUP_AND_C2C_INTENT);
	assert.equal(w1.sent[0].d.token, 'QQBot t-ws');
	w1.emit({ op: 0, s: 1, t: 'READY', d: { session_id: 'sess-1', user: { id: 'bot-1', username: '鱼Bot' } } });
	assert.equal(wsClient.status().connected, true);
	assert.equal(wsClient.status().nickname, '鱼Bot');
	w1.emit({ op: 0, s: 2, t: 'C2C_MESSAGE_CREATE', d: { id: 'm1', content: 'hi' } });
	assert.equal(wsEvents.length, 1);
	wsClient.stop();

	// Reconnect resumes with OpCode 6 when sessionId exists, then OpCode 9 clears it
	wsClient.stopped = false;
	await wsClient.connect();
	const w2 = FakeWs.instances[1];
	w2.emit({ op: 10, d: { heartbeat_interval: 45_000 } });
	assert.equal(w2.sent[0].op, 6);
	assert.equal(w2.sent[0].d.session_id, 'sess-1');
	w2.emit({ op: 9, d: false });
	assert.equal(wsClient.sessionId, '');
	wsClient.stop();
	console.log('✓ 3. QqBotGatewayWs Identify/READY/Dispatch/Resume/InvalidSession');

	// 4. REST API: passive window (60min / 4 replies), media upload (file_type 1/3), proactive rate limit
	let restNow = 1_700_000_000_000;
	const restCalls = [];
	const rest = new QqBotRestApi({
		getConfig: () => ({ sandbox: false }),
		tokenManager: { getToken: async () => 't-rest' },
		now: () => restNow,
		fetchImpl: async (url, init) => {
			const payload = JSON.parse(init.body);
			restCalls.push({ url, payload });
			if (url.endsWith('/files')) return new Response(JSON.stringify({ file_info: 'FI_123' }), { status: 200 });
			if (payload.content === 'quota-hit') return new Response(JSON.stringify({ code: 304023, message: 'limit reached' }), { status: 429 });
			return new Response(JSON.stringify({ id: 'out-1' }), { status: 200 });
		}
	});
	rest.noteInboundMsg('MSG_A', restNow);
	for (let i = 1; i <= 4; i++) {
		const r = await rest.sendMessage({ chatType: 'private', targetId: 'U1', content: `r${i}`, replyMsgId: 'MSG_A', proactive: false });
		assert.equal(r.ok, true);
		assert.equal(restCalls.at(-1).payload.msg_seq, i);
	}
	const fifth = await rest.sendMessage({ chatType: 'private', targetId: 'U1', content: 'r5', replyMsgId: 'MSG_A', proactive: false });
	assert.equal(fifth.ok, false, '5th passive reply rejected when proactive=false');

	rest.noteInboundMsg('MSG_EXP', restNow);
	restNow += 61 * 60_000;
	const expired = await rest.sendMessage({ chatType: 'group', targetId: 'G1', content: 'late', replyMsgId: 'MSG_EXP', proactive: false });
	assert.equal(expired.ok, false, 'expired passive window rejected');

	const up = await rest.uploadMedia({ chatType: 'private', targetId: 'U1', fileType: 1, bytes: Buffer.from('png') });
	assert.equal(up.ok, true);
	assert.equal(up.fileInfo, 'FI_123');
	assert.equal(restCalls.at(-1).payload.srv_send_msg, false);
	assert.equal(restCalls.at(-1).payload.file_data, Buffer.from('png').toString('base64'));

	const limited = await rest.sendMessage({ chatType: 'private', targetId: 'U1', content: 'quota-hit', proactive: true });
	assert.equal(limited.ok, false);
	assert.match(limited.error, /频控|配额/);
	console.log('✓ 4. QqBotRestApi passive seq/TTL, base64 upload, and rate-limit errors');

	// 5. Adapter: allowlist fail-closed, links, recentPeers, quick actions, Strategy A SILK fallback & success
	const inbound = [];
	const apiSent = [];
	let silkReady = false;
	const adapter = createQqOfficialBotAdapter({
		filePath: join(tmp, 'adapter-cfg.json'),
		initialConfig: { enabled: true, appId: 'a1', clientSecret: 's1', masterOpenId: 'M1', links: ['F1=20002'], groupAllowList: ['G1'], proactive: false },
		fetchImpl: async (url, init) => {
			if (url.endsWith('/getAppAccessToken')) return new Response(JSON.stringify({ access_token: 'tok', expires_in: 7200 }), { status: 200 });
			const body = JSON.parse(init.body);
			apiSent.push({ url, body });
			if (url.endsWith('/files')) return new Response(JSON.stringify({ file_info: 'FI_VOICE' }), { status: 200 });
			return new Response(JSON.stringify({ id: 'ok' }), { status: 200 });
		},
		WebSocketImpl: FakeWs,
		probeToolchain: () => ({ ffmpeg: silkReady ? 'ffmpeg' : null, silk: silkReady ? { kind: 'bin', cmd: 'silk_v3_encoder' } : null, ready: silkReady, label: silkReady ? 'ok' : 'missing' }),
		encodeSilk: () => (silkReady ? { ok: true, bytes: Buffer.from('silk-bytes') } : { ok: false, reason: '缺少 SILK 编码器，已降级为文字发送' })
	});
	adapter.attachBridge({ onMessage: async (msg) => { inbound.push(msg); return true; }, log: () => {} });

	await adapter._internals.handleGatewayEvent('C2C_MESSAGE_CREATE', { id: 'e1', content: 'hi master', author: { user_openid: 'M1' } });
	await adapter._internals.handleGatewayEvent('C2C_MESSAGE_CREATE', { id: 'e2', content: 'blocked', author: { user_openid: 'STRANGER' } });
	await adapter._internals.handleGatewayEvent('C2C_MESSAGE_CREATE', { id: 'e3', content: 'linked', author: { user_openid: 'F1' } });
	await adapter._internals.handleGatewayEvent('GROUP_AT_MESSAGE_CREATE', { id: 'e4', content: 'ping', group_openid: 'G1', author: { member_openid: 'U9' } });
	await adapter._internals.handleGatewayEvent('GROUP_AT_MESSAGE_CREATE', { id: 'e5', content: 'blocked-g', group_openid: 'G_NO', author: { member_openid: 'U9' } });

	assert.equal(inbound.length, 2, 'only master M1 and allowed group G1 pass default-deny allowlist');
	assert.equal(inbound[0].isMaster, true);
	assert.equal(inbound[1].chatType, 'group');
	assert.equal(adapter.getRecentPeers().some((p) => p.id === 'STRANGER'), true, 'recentPeers captures blocked openid for one-click setup');

	await adapter.runAction('allow_user', { id: 'F1' });
	await adapter._internals.handleGatewayEvent('C2C_MESSAGE_CREATE', { id: 'e6', content: 'hello again', author: { user_openid: 'F1' } });
	assert.equal(inbound.at(-1).linkQqUin, '20002');
	await adapter.runAction('set_master', { id: 'M2' });
	assert.equal(adapter.isMasterChannel('ext:qqbot:private:M2'), true);

	// Voice fallback when encoder missing
	const fallbackRes = await adapter.send({
		chatType: 'private', targetId: 'M2',
		items: [{ voiceBytes: Buffer.from('tts'), voiceText: '早安' }],
		replyContext: { msgId: 'e1' }, proactive: false
	});
	assert.equal(fallbackRes.ok, true);
	assert.equal(fallbackRes.degradedText, true);
	assert.match(fallbackRes.degradeReason, /SILK/);
	assert.equal(apiSent.at(-1).body.msg_type, 0);
	assert.equal(apiSent.at(-1).body.content, '早安');

	// Voice upload succeeds (file_type: 3) when encoder ready
	silkReady = true;
	const voiceRes = await adapter.send({
		chatType: 'private', targetId: 'M2',
		items: [{ voiceBytes: Buffer.from('tts'), voiceText: '晚安' }],
		replyContext: { msgId: 'e1' }, proactive: false
	});
	assert.equal(voiceRes.ok, true);
	assert.equal(voiceRes.degradedText, undefined);
	assert.equal(apiSent.at(-2).body.file_type, 3);
	assert.equal(apiSent.at(-1).body.msg_type, 7);
	adapter.detachBridge();
	console.log('✓ 5. adapter allowlists, links, quick actions, and Strategy A voice');

	// 6. apply() order-independent registration via PENDING_SYMBOL and BRIDGE_SYMBOL
	const prevBridge = globalThis[BRIDGE_SYMBOL];
	const prevPending = globalThis[PENDING_SYMBOL];
	delete globalThis[BRIDGE_SYMBOL];
	globalThis[PENDING_SYMBOL] = [];
	try {
		const disposers = [];
		apply({ effect: (fn) => disposers.push(fn()) }, { enabled: false });
		assert.equal(globalThis[PENDING_SYMBOL].length, 1);
		disposers.forEach((d) => d?.());
		assert.equal(globalThis[PENDING_SYMBOL].length, 0);

		let registered = null;
		globalThis[BRIDGE_SYMBOL] = { registerChannel: (a) => { registered = a; return () => { registered = null; }; } };
		const d2 = [];
		apply({ effect: (fn) => d2.push(fn()) }, { enabled: false });
		assert.equal(registered?.id, 'qqbot');
		d2.forEach((d) => d?.());
		assert.equal(registered, null);
	} finally {
		if (prevBridge === undefined) delete globalThis[BRIDGE_SYMBOL]; else globalThis[BRIDGE_SYMBOL] = prevBridge;
		if (prevPending === undefined) delete globalThis[PENDING_SYMBOL]; else globalThis[PENDING_SYMBOL] = prevPending;
	}
	console.log('✓ 6. apply() pending-queue and live-bridge registration/cleanup');
} finally {
	rmSync(tmp, { recursive: true, force: true });
}

console.log('\nqq-official-bot ok');
