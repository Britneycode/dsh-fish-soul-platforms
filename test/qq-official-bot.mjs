// Offline unit and contract tests for plugins/qq-official-bot (no live QQ Open Platform requests).
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TokenManager, QqBotGatewayWs, GROUP_AND_C2C_INTENT, apiBaseFor } from '../plugins/qq-official-bot/gateway-ws.mjs';
import { QqBotRestApi } from '../plugins/qq-official-bot/rest-api.mjs';
import { createConfigStore, maskSecret } from '../plugins/qq-official-bot/config-store.mjs';
import { isAllowedBinaryPath, probeVoiceToolchain, invalidateToolchainCache } from '../plugins/qq-official-bot/voice-silk.mjs';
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
	rest.noteInboundMsg('MSG_A', restNow, { chatType: 'private', targetId: 'U1' });
	for (let i = 1; i <= 4; i++) {
		const r = await rest.sendMessage({ chatType: 'private', targetId: 'U1', content: `r${i}`, replyMsgId: 'MSG_A', proactive: false });
		assert.equal(r.ok, true);
		assert.equal(restCalls.at(-1).payload.msg_seq, i);
	}
	const fifth = await rest.sendMessage({ chatType: 'private', targetId: 'U1', content: 'r5', replyMsgId: 'MSG_A', proactive: false });
	assert.equal(fifth.ok, false, '5th passive reply rejected when proactive=false');

	rest.noteInboundMsg('MSG_EXP', restNow, { chatType: 'group', targetId: 'G1' });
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

	// Cross-target passive reuse: M2 must NOT reuse M1's msgId 'e1'
	const crossTarget = await adapter.send({
		chatType: 'private', targetId: 'M2',
		items: [{ text: 'hijack' }],
		replyContext: { msgId: 'e1' }, proactive: false
	});
	// Because passive key is scoped by (chatType, targetId, msgId), M2 starts fresh at seq 1 instead of consuming M1's window
	assert.equal(crossTarget.ok, true);
	assert.equal(adapter._internals.rest.passive.get('private:M1:e1')?.seq, 0, 'M2 send must not consume M1 passive seq');

	// Voice fallback when encoder missing (send to M1 who owns msgId 'e1')
	const fallbackRes = await adapter.send({
		chatType: 'private', targetId: 'M1',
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
		chatType: 'private', targetId: 'M1',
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

	// 7. Security regressions (Batch B)
	// 7a. Arbitrary executable path rejected; only ffmpeg/silk_v3_encoder basenames accepted
	const evilBin = join(tmp, 'evil.exe');
	const validFf = join(tmp, process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
	writeFileSync(evilBin, 'not-ffmpeg');
	writeFileSync(validFf, 'fake-ffmpeg');
	assert.equal(isAllowedBinaryPath(evilBin, new Set(['ffmpeg', 'ffmpeg.exe'])), false);
	assert.equal(isAllowedBinaryPath(validFf, new Set(['ffmpeg', 'ffmpeg.exe'])), true);
	assert.equal(isAllowedBinaryPath('ffmpeg.exe', new Set(['ffmpeg', 'ffmpeg.exe'])), false, 'relative path rejected');
	invalidateToolchainCache();
	let execCount = 0;
	const tc1 = await probeVoiceToolchain({ ffmpegPath: evilBin, silkEncoderPath: evilBin, runExec: async () => { execCount++; throw new Error('missing'); } });
	assert.equal(tc1.ffmpeg, null);
	assert.equal(tc1.silk, null);
	assert.match(tc1.label, /安全校验/);
	const tc2 = await probeVoiceToolchain({ ffmpegPath: evilBin, silkEncoderPath: evilBin, runExec: async () => { execCount++; throw new Error('missing'); } });
	assert.equal(tc2, tc1, 'probeVoiceToolchain result is cached');
	assert.equal(execCount, 0, 'rejected custom path does not spawn subprocess');

	// 7b. Unauthorized strangers cannot evict legitimate passive window; audio attachments never raw-fetch
	const audioFetches = [];
	const secAdapter = createQqOfficialBotAdapter({
		filePath: join(tmp, 'sec-adapter.json'),
		initialConfig: { enabled: true, appId: 'a1', clientSecret: 's1', masterOpenId: 'MASTER_1', ffmpegPath: validFf },
		fetchImpl: async (url) => { audioFetches.push(url); return new Response('nope', { status: 200 }); },
		WebSocketImpl: FakeWs,
		probeToolchain: async () => ({ ffmpeg: validFf, silk: null, ready: false, label: 'ok' })
	});
	const receivedMsgs = [];
	const logs = [];
	secAdapter.attachBridge({
		onMessage: async (msg) => { receivedMsgs.push(msg); if (msg.text === 'boom') throw new Error('bridge crash'); return true; },
		log: (lvl, msg) => logs.push({ lvl, msg })
	});
	await secAdapter._internals.handleGatewayEvent('C2C_MESSAGE_CREATE', {
		id: 'M_LEGIT', content: 'hi', author: { user_openid: 'MASTER_1' },
		attachments: [
			{ content_type: 'audio/silk', url: 'http://127.0.0.1:9/internal.silk' },
			{ content_type: 'audio/silk', url: 'file:///etc/passwd' }
		]
	});
	assert.equal(audioFetches.filter((u) => u.includes('127.0.0.1') || u.includes('internal.silk')).length, 0, 'plugin must never raw-fetch inbound audio URLs');
	assert.equal(receivedMsgs[0].records.length, 1, 'non-http(s) attachment URL filtered out');
	for (let i = 0; i < 600; i++) {
		await secAdapter._internals.handleGatewayEvent('C2C_MESSAGE_CREATE', { id: `SPAM_${i}`, content: 'spam', author: { user_openid: `BAD_${i}` } });
	}
	assert.equal(secAdapter._internals.rest.passive.has('private:MASTER_1:M_LEGIT'), true, 'strangers must not evict master passive window');
	secAdapter.detachBridge();

	// 7c. TokenManager invalidates on clientSecret change & coalesces concurrent requests & 401 invalidates cache
	let secret = 'sec-A';
	let tmCalls = 0;
	const tm = new TokenManager({
		getConfig: () => ({ appId: '1001', clientSecret: secret }),
		fetchImpl: async () => {
			tmCalls++;
			return new Response(JSON.stringify({ access_token: `tok-${tmCalls}`, expires_in: 7200 }), { status: 200 });
		}
	});
	const [p1, p2] = await Promise.all([tm.getToken(), tm.getToken()]);
	assert.equal(p1, p2);
	assert.equal(tmCalls, 1, 'concurrent getToken coalesced');
	secret = 'sec-B';
	assert.equal(await tm.getToken(), 'tok-2', 'secret change invalidates cached token');

	let invalidated = 0;
	const rest401 = new QqBotRestApi({
		getConfig: () => ({ sandbox: false }),
		tokenManager: { getToken: async () => 'stale-tok', invalidate: () => { invalidated++; } },
		fetchImpl: async () => new Response(JSON.stringify({ message: 'unauthorized' }), { status: 401 })
	});
	const r401 = await rest401.sendMessage({ chatType: 'private', targetId: 'U1', content: 'hi', proactive: true });
	assert.equal(r401.ok, false);
	assert.equal(invalidated, 1, 'HTTP 401 invalidates token cache');

	// 7d. REST uploadMedia caps at 10MB
	const tooBig = await rest401.uploadMedia({ chatType: 'private', targetId: 'U1', fileType: 1, bytes: Buffer.alloc(10 * 1024 * 1024 + 1) });
	assert.equal(tooBig.ok, false);
	assert.match(tooBig.error, /10MB/);

	// 7e. fetchGatewayUrl rejects non-qq.com host & WS op:9 invalidates token & restart cancels stale connect
	let wsInvalidated = 0;
	const badWs = new QqBotGatewayWs({
		getConfig: () => ({ enabled: true, sandbox: false }),
		tokenManager: { getToken: async () => 't', invalidate: () => { wsInvalidated++; } },
		WebSocketImpl: FakeWs,
		fetchImpl: async () => new Response(JSON.stringify({ url: 'wss://evil.example.com/ws' }), { status: 200 })
	});
	await assert.rejects(() => badWs.fetchGatewayUrl('t'), /qq\.com/);
	const staleWs = new FakeWs('wss://api.sgroup.qq.com/ws');
	badWs.ws = staleWs;
	badWs.handlePayload(JSON.stringify({ op: 9, d: false }), 't', staleWs);
	assert.equal(wsInvalidated, 1, 'op:9 invalidates token');

	// 7f. attachBridge({ dataDir }) honors host dataDir when filePath omitted
	const hostDir = join(tmp, 'host-data');
	const dpAdapter = createQqOfficialBotAdapter({ initialConfig: { enabled: false }, WebSocketImpl: FakeWs });
	dpAdapter.attachBridge({ dataDir: () => hostDir, onMessage: async () => true, log: () => {} });
	await dpAdapter.saveConfig({ appId: 'FROM_HOST_DIR' });
	assert.equal(JSON.parse(readFileSync(join(hostDir, 'qqbot-config.json'), 'utf8')).appId, 'FROM_HOST_DIR');
	dpAdapter.detachBridge();

	// 7g. Async rejection in onMessage is caught by ws onEvent wrapper (no unhandledRejection)
	const errAdapter = createQqOfficialBotAdapter({
		filePath: join(tmp, 'err-adapter.json'),
		initialConfig: { enabled: true, masterOpenId: 'M1' },
		WebSocketImpl: FakeWs
	});
	const errLogs = [];
	errAdapter.attachBridge({ onMessage: async () => { throw new Error('async boom'); }, log: (l, m) => errLogs.push({ l, m }) });
	const fakeSocket = new FakeWs('wss://api.sgroup.qq.com/ws');
	errAdapter._internals.ws.ws = fakeSocket;
	errAdapter._internals.ws.handlePayload(JSON.stringify({ op: 0, s: 1, t: 'C2C_MESSAGE_CREATE', d: { id: 'e_boom', content: 'hi', author: { user_openid: 'M1' } } }), 't', fakeSocket);
	await new Promise((r) => setTimeout(r, 20));
	assert.ok(errLogs.some((x) => x.l === 'error' && x.m.includes('async boom')), 'async onMessage rejection must be caught and logged');
	errAdapter.detachBridge();

	console.log('✓ 7. Batch B security & reliability regressions');
} finally {
	rmSync(tmp, { recursive: true, force: true });
}

console.log('\nqq-official-bot ok');
