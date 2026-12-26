// 离线测试：plugins/qq-group-admin（QQ 群管理：发版公告 + 入群申请）。
// 纯函数与流程断言移植自鱼本体 test/qq-group-admin.mjs（kv 换内存状态对象），
// 另加假 WS transport、配置脱敏、桥接两种注册顺序与卸载清理。不碰真实网络/账号。
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
	GroupAdmin, normalizeConfig, normalizeState, cleanNotes, formatAnnouncement, describeRequest, changelogSection,
	createQqGroupAdminAdapter, OneBotWsClient, readFishVersion,
	BRIDGE_SYMBOL, PENDING_SYMBOL, apply
} from '../plugins/qq-group-admin/index.mjs';

const tmp = mkdtempSync(join(tmpdir(), 'qq-ga-test-'));
const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
try {
	// ── 1. 配置归一（含插件新增三字段）──
	let cfg = normalizeConfig(undefined);
	assert.equal(cfg.enabled, false);
	assert.equal(cfg.groupId, '');
	assert.equal(cfg.announce, true);
	assert.equal(cfg.autoApprove, true);
	assert.equal(cfg.releasePollMinutes, 5);
	assert.equal(cfg.requestPollSeconds, 60);
	assert.equal(cfg.wsUrl, 'ws://127.0.0.1:3001');
	assert.equal(cfg.accessToken, '');
	assert.equal(cfg.masterQq, '');
	cfg = normalizeConfig({ enabled: true, groupId: 'group:123456', releasePollMinutes: 9999, requestPollSeconds: 1 });
	assert.equal(cfg.groupId, '123456');
	assert.equal(cfg.releasePollMinutes, 1440);
	assert.equal(cfg.requestPollSeconds, 15);
	cfg = normalizeConfig({ enabled: true, groupId: '123456', announce: false, autoApprove: false, wsUrl: 'ws://127.0.0.1:4001', accessToken: 'tok', masterQq: '20001' });
	assert.equal(cfg.announce, false);
	assert.equal(cfg.autoApprove, false);
	assert.equal(cfg.wsUrl, 'ws://127.0.0.1:4001');
	assert.equal(cfg.accessToken, 'tok');
	assert.equal(cfg.masterQq, '20001');
	console.log('✓ 1. normalizeConfig defaults/clamps + wsUrl/accessToken/masterQq');

	// ── 2. 更新说明清洗 / 公告正文（移植自本体测试的关键断言）──
	const lines = cleanNotes('- v0.15.9：修好了——\n  - **#68 删除人物卡**：person 行软删除\n  - 修抖音回评论\n');
	assert.deepEqual(lines, ['v0.15.9：修好了——', '#68 删除人物卡：person 行软删除', '修抖音回评论']);
	assert.equal(cleanNotes('').length, 0);
	assert.equal(cleanNotes('   \n\n  ').length, 0);
	const capped = cleanNotes(Array.from({ length: 50 }, (_, i) => `第${i}行`).join('\n'), 60);
	assert.ok(capped.join('').length <= 80, '太长的说明要截断');
	assert.match(capped[capped.length - 1], /Release 页面/);
	{
		const oneLine = '先说第一件事。然后说第二件事，这里啰嗦一点凑长度。最后是第三件事。';
		const got = cleanNotes(oneLine, 20);
		assert.ok(got.length > 0, '单行超长不能整行丢掉');
		assert.ok(got[0].length <= 20, '单行超长也要压在字数上限内');
		assert.ok(got.some((l) => /Release 页面/.test(l)), '截断了要指路到 Release');
		assert.match(cleanNotes(oneLine, 30)[0], /。$/, '能在句末切就切在句末');
		assert.ok(!cleanNotes('短说明。', 100).some((l) => /Release 页面/.test(l)), '没截断就不用指路');
	}
	const cl = [
		'（暂无）',
		'',
		'- v0.15.9：删除整个人物卡——',
		'  - **#68 删除人物卡**：person 行软删除',
		'    - 更细的一行',
		'',
		'- v0.15.8：设置页重排',
		''].join('\n');
	const sec = changelogSection(cl, '0.15.9');
	assert.match(sec, /^- v0\.15\.9：删除整个人物卡$/m);
	assert.match(sec, /#68 删除人物卡/);
	assert.match(sec, /更细的一行/);
	assert.doesNotMatch(sec, /0\.15\.8/);
	assert.equal(changelogSection(cl, '0.15.99'), '');
	assert.equal(changelogSection('', '0.15.9'), '');

	const text = formatAnnouncement({ version: '0.15.10', notes: '- 群管理上线' });
	assert.match(text, /dsh-fish-soul v0\.15\.10/);
	assert.match(text, /· 群管理上线/);
	assert.match(text, /releases\/tag\/v0\.15\.10/);
	assert.match(formatAnnouncement({ version: '0.1.0', notes: '' }), /没写更新说明/);
	assert.equal(describeRequest({ userId: '123', nick: '小明', comment: '求进群' }), '小明（123）：求进群');
	assert.equal(describeRequest({ userId: '123', nick: '', comment: '' }), '123');
	console.log('✓ 2. cleanNotes/changelogSection/formatAnnouncement/describeRequest');

	// ── 3. 发版公告（假 fetch；状态走注入的内存对象）──
	const sent = [];
	let npmVersion = '0.15.9';
	let releaseBody = '- v0.15.9：上一版';
	let rawChangelog = '';
	const fetchImpl = async (url) => {
		const u = String(url);
		if (u.includes('registry.npmjs.org')) return { ok: true, status: 200, json: async () => ({ version: npmVersion }) };
		if (u.includes('raw.githubusercontent.com')) return { ok: true, status: 200, text: async () => rawChangelog };
		if (u.includes('api.github.com')) return { ok: true, status: 200, json: async () => ({ body: releaseBody }) };
		throw new Error('unexpected ' + u);
	};
	const sharedState = normalizeState({});
	const persisted = [];
	const mk = (over = {}) => new GroupAdmin({
		state: sharedState,
		persist: (s) => persisted.push(JSON.parse(JSON.stringify(s))),
		getConfig: () => ({ enabled: true, groupId: '1125962189', ...over }),
		log: () => {},
		call: async () => null,
		sendGroup: async (gid, t) => { sent.push([gid, t]); },
		fetchImpl,
		now: () => 1000,
		current: '0.15.8'
	});

	let admin = mk();
	// 第一次见到的版本就播一次（发版完立刻重启也不漏）
	assert.equal(await admin.checkRelease(), '0.15.9');
	assert.equal(sent.length, 1);
	assert.equal(sharedState.announced, '0.15.9');
	assert.equal(persisted.at(-1).announced, '0.15.9', 'persist 收到最新状态快照');
	// 没新版本 → 不重复发
	assert.equal(await admin.checkRelease(), null);
	assert.equal(sent.length, 1);
	// 出了新版本 → 公告一次
	npmVersion = '0.15.10';
	releaseBody = '- v0.15.10：群管理上线\n  - **入群申请**：自动同意';
	assert.equal(await admin.checkRelease(), '0.15.10');
	assert.equal(sent.length, 2);
	assert.equal(sent[1][0], '1125962189');
	assert.match(sent[1][1], /v0\.15\.10/);
	assert.match(sent[1][1], /群管理上线/);
	// 同一版本不重复发
	assert.equal(await admin.checkRelease(), null);
	assert.equal(sent.length, 2);
	// 更新说明优先取仓库里那个 tag 的 CHANGELOG
	npmVersion = '0.15.11';
	rawChangelog = '- v0.15.11：从 CHANGELOG 来的说明——\n  - 群管理上线\n\n- v0.15.10：上一版\n';
	assert.equal(await admin.checkRelease(), '0.15.11');
	assert.equal(sent.length, 3);
	assert.match(sent[2][1], /从 CHANGELOG 来的说明/);
	assert.doesNotMatch(sent[2][1], /上一版/);
	// npm 上的版本比本地还老 → 不是新闻
	npmVersion = '0.15.10';
	admin = mk();
	admin.current = '0.15.20';
	assert.equal(await admin.checkRelease(), null);
	assert.equal(sent.length, 3);
	// 公告关了 → 不发
	npmVersion = '0.15.12';
	admin = mk({ announce: false });
	assert.equal(await admin.checkRelease(), null);
	assert.equal(sent.length, 3);
	// 没开群管理 → 不联网也不发
	admin = mk({ enabled: false });
	admin.fetchImpl = async () => { throw new Error('不该联网'); };
	assert.equal(await admin.checkRelease(), null);
	assert.equal(sent.length, 3);
	console.log('✓ 3. checkRelease/announce 去重与版本门槛');

	// ── 4. 入群申请：自动同意 / 主人拍板 / 拒绝 / 兜底轮询（状态对象代替 kv）──
	const calls = [];
	const notifies = [];
	const reqAdmin = (over = {}) => new GroupAdmin({
		state: sharedState,
		getConfig: () => ({ enabled: true, groupId: '1125962189', ...over }),
		log: () => {},
		call: async (action, params) => { calls.push([action, params]); return null; },
		sendGroup: async () => {},
		notifyMaster: (t) => notifies.push(t),
		now: () => 2000
	});
	const ev = { post_type: 'request', request_type: 'group', sub_type: 'add', group_id: 1125962189, user_id: '10001', comment: '求进群', flag: 'FLAG-A' };

	admin = reqAdmin();
	assert.equal(await admin.handleRequestEvent({ post_type: 'message' }), null);
	assert.equal(await admin.handleRequestEvent({ ...ev, group_id: 999 }), null);
	const r = await admin.handleRequestEvent(ev);
	assert.equal(r.approved, true);
	assert.equal(calls.length, 1);
	assert.equal(calls[0][0], 'set_group_add_request');
	assert.equal(calls[0][1].flag, 'FLAG-A');
	assert.equal(calls[0][1].sub_type, 'add');
	assert.equal(calls[0][1].approve, true);
	assert.equal(sharedState.members.length, 1);
	assert.match(notifies.at(-1), /已同意入群/);

	// 自动同意关掉 → 记下来等主人拍板
	calls.length = 0; notifies.length = 0;
	admin = reqAdmin({ autoApprove: false });
	const r2 = await admin.handleRequestEvent(ev);
	assert.equal(r2.approved, false);
	assert.equal(calls.length, 0);
	assert.equal(sharedState.pending.length, 1);
	assert.match(notifies.at(-1), /\/鱼 同意/);
	const reply = await admin.decide(true);
	assert.match(reply, /已同意/);
	assert.equal(calls.length, 1);
	assert.equal(calls[0][1].approve, true);
	assert.equal(sharedState.pending.length, 0);
	assert.match(await admin.decide(true), /没有待处理/);

	// 拒绝
	calls.length = 0;
	admin = reqAdmin({ autoApprove: false });
	await admin.handleRequestEvent(ev);
	assert.match(await admin.decide(false), /已拒绝/);
	assert.equal(calls[0][1].approve, false);

	// 兜底轮询 + 同一 flag 不重复处理
	calls.length = 0;
	admin = reqAdmin();
	admin.call = async (action, params) => {
		calls.push([action, params]);
		if (action === 'get_group_system_msg') {
			return [{ group_id: 1125962189, request_id: 7, requester_uin: 20002, requester_nick: '路人', message: '带我走', checked: false, flag: 'FLAG-B', inviter_uin: 0 }];
		}
		return null;
	};
	const handledRows = await admin.pollRequests();
	assert.equal(handledRows.length, 1);
	assert.equal(calls[0][0], 'get_group_system_msg');
	assert.equal(calls[0][1].only_pending, true);
	assert.equal(calls[1][0], 'set_group_add_request');
	assert.equal(calls[1][1].flag, 'FLAG-B');
	assert.equal(calls[1][1].approve, true);
	await admin.pollRequests();
	assert.equal(calls.filter((c) => c[0] === 'set_group_add_request').length, 1);
	console.log('✓ 4. handleRequestEvent/decide/pollRequests');

	// ── 4b. 并发同 flag 去重：首次 set_group_add_request 挂起时，另一条路不得再处理同一个 flag ──
	{
		const concState = normalizeState({});
		const concCalls = [];
		let release;
		const gate = new Promise((res) => { release = res; });
		let first = true;
		const concAdmin = new GroupAdmin({
			state: concState,
			getConfig: () => ({ enabled: true, groupId: '1125962189', autoApprove: true }),
			log: () => {},
			call: async (action, params) => {
				concCalls.push([action, params]);
				if (action === 'set_group_add_request') {
					if (first) { first = false; await gate; } // 首次调用挂起，直到测试放行
					return null;
				}
				if (action === 'get_group_system_msg') {
					return [{ flag: 'FLAG-DUP', requester_uin: 30003, requester_nick: '并发', message: '同一个人', inviter_uin: 0 }];
				}
				return null;
			},
			sendGroup: async () => {},
			notifyMaster: () => {},
			now: () => 3000
		});
		const dupEv = { post_type: 'request', request_type: 'group', sub_type: 'add', group_id: 1125962189, user_id: '30003', comment: '同一个人', flag: 'FLAG-DUP' };
		// 事件路先到，卡在挂起的 set_group_add_request 上
		const evP = concAdmin.handleRequestEvent(dupEv);
		await sleep(5);
		assert.equal(concCalls.filter((c) => c[0] === 'set_group_add_request').length, 1);
		// 轮询路与事件路同时在跑，拿同一个 flag（还没写进 handled）：必须被挡住，不重复调用
		const pollP = concAdmin.pollRequests();
		const directP = concAdmin.processRequest({ flag: 'FLAG-DUP', subType: 'add', userId: '30003', nick: '并发', comment: '同一个人', groupId: '1125962189', at: 3000 });
		assert.equal(await directP, null, '同 flag 在途时直接跳过');
		const polled = await pollP;
		assert.deepEqual(polled, [], '轮询不能把在途 flag 当新申请再处理');
		assert.equal(concCalls.filter((c) => c[0] === 'set_group_add_request').length, 1, '同一 flag 只应调用一次 set_group_add_request');
		release();
		const evR = await evP;
		assert.equal(evR.approved, true);
		assert.equal(concCalls.filter((c) => c[0] === 'set_group_add_request').length, 1, '放行后总数仍是 1');
		assert.equal(concState.handled.filter((f) => f === 'FLAG-DUP').length, 1);
		assert.equal(concState.members.filter((m) => m.userId === '30003').length, 1, 'members 不能重复入账');
		assert.equal(concAdmin.inFlight.size, 0, '结束后占位释放，后续新 flag 不受影响');
		// 占位只挡在途：处理完的新 flag 照常走
		const okCall = await concAdmin.processRequest({ flag: 'FLAG-NEXT', subType: 'add', userId: '30004', nick: '下一位', comment: '', groupId: '1125962189', at: 3001 });
		assert.equal(okCall.approved, true);
	}
	console.log('✓ 4b. processRequest in-flight per-flag dedup (event vs poll concurrent)');

	// ── 5. 假 WS transport：请求事件与主人拍板走完整链路，别的事情一律忽略 ──
	class FakeWs {
		static instances = [];
		constructor(url) { this.url = url; this.sent = []; FakeWs.instances.push(this); }
		send(data) { this.sent.push(JSON.parse(data)); }
		close() { this.closed = true; }
		emitOpen() { this.onopen?.(); }
		emit(obj) { this.onmessage?.({ data: JSON.stringify(obj) }); }
	}
	// 把假 WS 上还没回的 echo 全部回 ok，顺带等异步处理链跑完
	async function drainWs(ws) {
		const responded = new Set();
		for (let i = 0; i < 60; i++) {
			await sleep(5);
			let progressed = false;
			for (const frame of ws.sent) {
				if (frame.echo && !responded.has(frame.echo)) {
					responded.add(frame.echo);
					ws.emit({ status: 'ok', retcode: 0, data: null, echo: frame.echo });
					progressed = true;
				}
			}
			if (!progressed) break;
		}
	}
	const actionsOf = (ws) => ws.sent.map((f) => [f.action, f.params]);

	const wsAdapter = createQqGroupAdminAdapter({
		initialConfig: {
			enabled: true, groupId: '1125962189', autoApprove: false,
			accessToken: 'tok-secret-ws', masterQq: '20001', wsUrl: 'ws://127.0.0.1:3001'
		},
		WebSocketImpl: FakeWs
	});
	const bridgeMsgs = [];
	const wsLogs = [];
	wsAdapter.attachBridge({
		dataDir: () => join(tmp, 'fish-data'),
		log: (l, m) => wsLogs.push([l, m]),
		onMessage: async (m) => { bridgeMsgs.push(m); return true; }
	});
	const ws1 = FakeWs.instances.at(-1);
	assert.ok(ws1.url.includes('access_token=tok-secret-ws'), `WS URL 带 access_token 查询参数：${ws1.url}`);
	assert.equal(wsAdapter.status().connected, false, 'WS 未 open 前不算已连接');
	ws1.emitOpen();
	assert.equal(wsAdapter.status().connected, true);
	// 入群申请事件 → 手动模式：私聊主人拍板提醒，不自动处理
	ws1.emit({ post_type: 'request', request_type: 'group', sub_type: 'add', group_id: 1125962189, user_id: '10001', comment: '求进群', flag: 'FLAG-WS-1' });
	await drainWs(ws1);
	assert.equal(wsAdapter._internals.stateStore.state.pending.length, 1);
	assert.ok(actionsOf(ws1).some(([a, p]) => a === 'send_private_msg' && p.user_id === 20001 && /\/鱼 同意/.test(p.message)), '已私聊主人提醒拍板');
	assert.equal(bridgeMsgs.length, 0, 'onMessage 永不主动投递');
	// 路人发 /鱼 同意 → 忽略；群里的 /鱼 同意 → 忽略；普通消息 → 忽略
	ws1.emit({ post_type: 'message', message_type: 'private', user_id: 99999, message: '/鱼 同意' });
	ws1.emit({ post_type: 'message', message_type: 'group', group_id: 1125962189, user_id: 20001, message: '/鱼 同意' });
	ws1.emit({ post_type: 'message', message_type: 'private', user_id: 20001, message: '你好' });
	await drainWs(ws1);
	assert.equal(actionsOf(ws1).some(([a]) => a === 'set_group_add_request'), false, '只有主人私聊拍板命令能触发处理');
	// 主人私聊 /鱼 同意 → decide：set_group_add_request + 私聊回执
	ws1.emit({ post_type: 'message', message_type: 'private', user_id: 20001, message: '/鱼 同意' });
	await drainWs(ws1);
	assert.ok(actionsOf(ws1).some(([a, p]) => a === 'set_group_add_request' && p.flag === 'FLAG-WS-1' && p.approve === true), '已按主人拍板同意入群');
	assert.ok(actionsOf(ws1).some(([a, p]) => a === 'send_private_msg' && p.user_id === 20001 && /已同意/.test(p.message)), '已私聊回执');
	assert.equal(wsAdapter._internals.stateStore.state.pending.length, 0);
	assert.equal(bridgeMsgs.length, 0);
	// 落盘检查：状态文件已写、配置不含…（配置走 dataDir）
	const stateOnDisk = JSON.parse(readFileSync(join(tmp, 'fish-data', 'qq-group-admin-state.json'), 'utf8'));
	assert.equal(stateOnDisk.handled.includes('FLAG-WS-1'), true);
	wsAdapter.detachBridge();
	assert.equal(wsAdapter.status().connected, false, '卸载后断开');
	assert.equal(ws1.closed, true, '卸载关 WS');
	console.log('✓ 5. Fake WS: request→拍板提醒→主人decide→回执，其余事件忽略');

	// ── 6. OneBotWsClient：echo 配对、超时拒绝、断线重连定时器
	{
		const client = new OneBotWsClient({ getConfig: () => ({ wsUrl: 'ws://127.0.0.1:3001', accessToken: '' }), WebSocketImpl: FakeWs, callTimeoutMs: 40, log: () => {} });
		client.start();
		const cws = FakeWs.instances.at(-1);
		cws.emitOpen();
		const p = client.call('get_login_info', {});
		const frame = cws.sent.at(-1);
		cws.emit({ status: 'ok', retcode: 0, data: { user_id: 42 }, echo: frame.echo });
		assert.deepEqual(await p, { user_id: 42 });
		// call 的超时定时器是 unref 的（指南要求），测试要自己用引用定时器把事件循环撑住等它触发
		const rejection = assert.rejects(client.call('get_login_info', {}), /超时/, '8 秒（此处缩短）没回 → 超时拒绝');
		await sleep(90);
		await rejection;
		cws.onclose?.({ code: 1006 });
		assert.notEqual(client.reconnectTimer, null, '断线排重连');
		client.stop();
		assert.equal(client.reconnectTimer, null, 'stop 清掉重连定时器');
	}
	console.log('✓ 6. OneBotWsClient echo/timeout/reconnect');

	// ── 7. 配置脱敏：视图无明文、空 token 保存保留、dataDir 落盘 ──
	{
		const dataDir = join(tmp, 'cfg-data');
		const a = createQqGroupAdminAdapter({
			initialConfig: { enabled: false, groupId: '1125962189', accessToken: 'super-secret-token', masterQq: '20001' },
			WebSocketImpl: FakeWs
		});
		a.attachBridge({ dataDir: () => dataDir, log: () => {}, onMessage: async () => true });
		const view = a.getConfigView();
		assert.equal('accessToken' in view, false, 'getConfigView 不回令牌字段');
		assert.equal(view.hasSecret, true);
		assert.equal(JSON.stringify(view).includes('super-secret-token'), false, '视图任何地方都没有明文');
		assert.equal(view.masterQq, '20001');
		const r1 = await a.saveConfig({ accessToken: '' });
		assert.equal(r1.ok, true);
		assert.equal(a._internals.configStore.get().accessToken, 'super-secret-token', '空 token 保存保留原值');
		await a.saveConfig({ accessToken: 'rotated-token' });
		assert.equal(a._internals.configStore.get().accessToken, 'rotated-token');
		assert.equal(JSON.stringify(a.getConfigView()).includes('rotated-token'), false);
		const onDisk = JSON.parse(readFileSync(join(dataDir, 'qq-group-admin-config.json'), 'utf8'));
		assert.equal(onDisk.accessToken, 'rotated-token', '配置已落盘到 dataDir');
		a.detachBridge();
	}
	console.log('✓ 7. 配置脱敏与空 token 保留');

	// ── 8. adapter.send 兜底：未启用/未连接拒绝，连接后按 chatType 发文本 ──
	{
		const a = createQqGroupAdminAdapter({
			initialConfig: { enabled: true, groupId: '1125962189', accessToken: 't', masterQq: '20001' },
			WebSocketImpl: FakeWs
		});
		a.attachBridge({ dataDir: () => join(tmp, 'send-data'), log: () => {}, onMessage: async () => true });
		const ws2 = FakeWs.instances.at(-1);
		const notConn = await a.send({ chatType: 'private', targetId: '20001', items: [{ text: '你好' }] });
		assert.equal(notConn.ok, false, 'WS 未连接时 send 失败（不假装成功）');
		ws2.emitOpen();
		const rp = a.send({ chatType: 'private', targetId: '20001', items: [{ text: '拍板回执' }] });
		// drain 需要在 await 前把请求回掉
		await drainWs(ws2);
		assert.equal((await rp).ok, true);
		assert.ok(actionsOf(ws2).some(([act, p]) => act === 'send_private_msg' && p.user_id === 20001 && p.message === '拍板回执'));
		const rg = a.send({ chatType: 'group', targetId: '1125962189', items: [{ text: '公告' }] });
		await drainWs(ws2);
		assert.equal((await rg).ok, true);
		assert.ok(actionsOf(ws2).some(([act, p]) => act === 'send_group_msg' && p.group_id === 1125962189));
		a.detachBridge();
		const off = await a.send({ chatType: 'private', targetId: '20001', items: [{ text: 'x' }] });
		assert.equal(off.ok, false, '未启用时 send 拒绝');
	}
	console.log('✓ 8. adapter.send 兜底');

	// ── 9. readFishVersion：dataDir 旁 plugins/dsh-fish-soul/package.json，读不到回退 ──
	{
		const base = join(tmp, 'fv');
		mkdirSync(join(base, 'plugins', 'dsh-fish-soul'), { recursive: true });
		writeFileSync(join(base, 'plugins', 'dsh-fish-soul', 'package.json'), JSON.stringify({ version: '9.9.9' }));
		assert.equal(readFishVersion(join(base, 'fish-data')), '9.9.9');
		assert.equal(readFishVersion(join(tmp, 'no-such-data')), '0.0.0');
		assert.equal(readFishVersion(''), '0.0.0');
	}
	console.log('✓ 9. readFishVersion');

	// ── 10. apply() 乱序安全注册：pending 先到 / bridge 先到，卸载都清理 ──
	{
		const prevBridge = globalThis[BRIDGE_SYMBOL];
		const prevPending = globalThis[PENDING_SYMBOL];
		delete globalThis[BRIDGE_SYMBOL];
		globalThis[PENDING_SYMBOL] = [];
		try {
			const disposers = [];
			apply({ effect: (fn) => disposers.push(fn()) }, { enabled: false });
			assert.equal(globalThis[PENDING_SYMBOL].length, 1);
			assert.equal(globalThis[PENDING_SYMBOL][0].adapter.id, 'qq-group-admin');
			disposers.forEach((d) => d?.());
			assert.equal(globalThis[PENDING_SYMBOL].length, 0, 'pending 注册卸载要清队列');

			let registered = null;
			globalThis[BRIDGE_SYMBOL] = { registerChannel: (a) => { registered = a; return () => { registered = null; }; } };
			const d2 = [];
			apply({ effect: (fn) => d2.push(fn()) }, { enabled: false });
			assert.equal(registered?.id, 'qq-group-admin');
			assert.equal(registered.name, 'QQ 群管理');
			assert.deepEqual(registered.capabilities, ['private-read', 'send']);
			d2.forEach((d) => d?.());
			assert.equal(registered, null, 'live 注册卸载要注销通道');
		} finally {
			if (prevBridge === undefined) delete globalThis[BRIDGE_SYMBOL]; else globalThis[BRIDGE_SYMBOL] = prevBridge;
			if (prevPending === undefined) delete globalThis[PENDING_SYMBOL]; else globalThis[PENDING_SYMBOL] = prevPending;
		}
	}
	console.log('✓ 10. apply() pending-queue and live-bridge registration/cleanup');
} finally {
	rmSync(tmp, { recursive: true, force: true });
}

console.log('\nqq-group-admin ok');
