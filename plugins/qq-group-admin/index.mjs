// index.mjs —— QQ 群管理平台插件（dsh-fish-qq-group-admin）。
// 发版公告 + 入群申请，自鱼本体拆出。平台桥接没有 QQ 事件/动作 API，所以插件自己起一个到
// SnowLuma 的 OneBot 正向 WS 客户端，只处理两类事件，其余一律忽略（绝不转发给鱼，避免双重处理）。
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { GroupAdmin } from './group-admin.mjs';
import { createConfigStore, createStateStore, defaultConfigFile, defaultStateFile } from './config-store.mjs';

export { GroupAdmin, normalizeConfig, normalizeState, cleanNotes, changelogSection, formatAnnouncement, describeRequest, compareVersions } from './group-admin.mjs';
export { createConfigStore, createStateStore, defaultConfigFile, defaultStateFile, toConfigView } from './config-store.mjs';

export const BRIDGE_SYMBOL = Symbol.for('dsh-fish-soul.platform-bridge.v1');
export const PENDING_SYMBOL = Symbol.for('dsh-fish-soul.platform-bridge.pending.v1');

export const CONFIG_FIELDS = [
	{ key: 'enabled', label: '启用 QQ 群管理', type: 'boolean', hint: '默认关闭；关或没填群号时什么都不干' },
	{ key: 'groupId', label: '群号', type: 'text', placeholder: '要管的群号（公告发这里、入群申请也管这里）' },
	{ key: 'announce', label: '发版公告', type: 'boolean', hint: 'npm 有新版本时把更新说明发到群里（每个版本只发一次）' },
	{ key: 'autoApprove', label: '入群申请自动同意', type: 'boolean', hint: '关 = 私聊通知主人，主人回"/鱼 同意"或"/鱼 拒绝"拍板（需填主人 QQ）' },
	{ key: 'approveReason', label: '同意时的理由（可选）', type: 'text' },
	{ key: 'rejectReason', label: '拒绝时的理由（可选）', type: 'text' },
	{ key: 'releasePollMinutes', label: '查新版本间隔（分钟）', type: 'text', hint: '1-1440，默认 5' },
	{ key: 'requestPollSeconds', label: '查入群申请间隔（秒）', type: 'text', hint: '15-3600，默认 60（事件兜底轮询）' },
	{ key: 'wsUrl', label: 'SnowLuma OneBot WS 地址', type: 'text', hint: '默认 ws://127.0.0.1:3001' },
	{ key: 'accessToken', label: 'SnowLuma 访问令牌', type: 'secret', hasKey: 'hasSecret', hint: '留空保存保持原值；与鱼本体 QQ 连接填同一个' },
	{ key: 'masterQq', label: '主人 QQ', type: 'text', hint: '入群申请拍板通知与"/鱼 同意/拒绝"核验用；不填则手动拍板模式不可用，只记日志' }
];

/** 主人拍板命令：/鱼 同意 或 /鱼 拒绝（与本体网关 COMMAND_RE 的同意/拒绝支等价收窄）。 */
export const MASTER_DECIDE_RE = /^\s*[/／]鱼\s*(同意|拒绝)/;

/** OneBot 消息正文：message 可能是字符串或分段数组，取不到再退 raw_message。 */
export function extractMessageText(ev) {
	if (typeof ev?.message === 'string') return ev.message;
	if (Array.isArray(ev?.message)) {
		return ev.message.map((seg) => String(seg?.data?.text ?? '')).join('');
	}
	return String(ev?.raw_message ?? '');
}

/** 当前鱼版本：每次查新版时读 dataDir 旁 ../plugins/dsh-fish-soul/package.json；读不到回退 '0.0.0'。 */
export function readFishVersion(dataDir) {
	try {
		const path = join(String(dataDir ?? ''), '..', 'plugins', 'dsh-fish-soul', 'package.json');
		return String(JSON.parse(readFileSync(path, 'utf8')).version ?? '0.0.0');
	} catch {
		return '0.0.0';
	}
}

const CALL_TIMEOUT_MS = 8000;
const RECONNECT_MAX_MS = 30_000;

/**
 * 到 SnowLuma 的 OneBot 正向 WS 客户端（Node 全局 WebSocket）：URL 带 access_token 查询参数
 * （仿鱼本体 lib/channels/snowluma.js 的 buildUrl）；请求-响应 echo 配对 + 8 秒超时；
 * 断线自动重连，退避封顶 30 秒。
 */
export class OneBotWsClient {
	constructor({ getConfig, log, WebSocketImpl = globalThis.WebSocket, onEvent, callTimeoutMs = CALL_TIMEOUT_MS }) {
		this.getConfig = getConfig ?? (() => ({}));
		this.log = log ?? (() => {});
		this.WebSocketImpl = WebSocketImpl;
		this.onEvent = onEvent ?? (() => {});
		this.callTimeoutMs = callTimeoutMs;
		this.ws = null;
		this.connected = false;
		this.stopped = true;
		this.pending = new Map();
		this.seq = 0;
		this.attempt = 0;
		this.reconnectTimer = null;
		this.lastError = null;
	}

	buildUrl() {
		const cfg = this.getConfig();
		const url = new URL(String(cfg.wsUrl || 'ws://127.0.0.1:3001'));
		const tok = String(cfg.accessToken ?? '');
		if (tok !== '') url.searchParams.set('access_token', tok);
		return url.toString();
	}

	start() {
		this.stopped = false;
		this.connect();
	}

	stop() {
		this.stopped = true;
		if (this.reconnectTimer !== null) { clearTimeout(this.reconnectTimer); this.reconnectTimer = null; }
		this.closeSocket();
	}

	restart() {
		this.stop();
		this.start();
	}

	closeSocket() {
		const ws = this.ws;
		this.ws = null;
		this.connected = false;
		for (const [, p] of this.pending) { clearTimeout(p.timer); p.reject(new Error('连接已断开')); }
		this.pending.clear();
		if (ws !== null) { try { ws.close(); } catch { /* 已关闭 */ } }
	}

	connect() {
		if (this.stopped) return;
		if (typeof this.WebSocketImpl !== 'function') {
			this.lastError = '当前 Node 没有内置 WebSocket（需要 Node 22 及以上）';
			this.log('error', `[qq-group-admin] ${this.lastError}`);
			return;
		}
		let ws;
		try {
			ws = new this.WebSocketImpl(this.buildUrl());
		} catch (error) {
			this.lastError = `地址无效：${String(error instanceof Error ? error.message : error)}`;
			this.log('error', `[qq-group-admin] ${this.lastError}`);
			this.scheduleReconnect();
			return;
		}
		this.ws = ws;
		ws.onopen = () => {
			if (this.ws !== ws) return;
			this.connected = true;
			this.attempt = 0;
			this.lastError = null;
		};
		ws.onmessage = (ev) => {
			if (this.ws !== ws) return;
			this.handleFrame(typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString('utf8'));
		};
		ws.onerror = (ev) => {
			if (this.ws !== ws) return;
			this.lastError = String(ev?.message ?? ev?.error?.message ?? '连接出错（SnowLuma 没开、端口不对或令牌错误）');
			if (!this.connected) {
				this.closeSocket();
				this.scheduleReconnect();
			}
		};
		ws.onclose = (ev) => {
			if (this.ws !== ws) return;
			const wasConnected = this.connected;
			this.closeSocket();
			this.lastError = this.lastError ?? `连接已关闭（code ${ev?.code ?? '?'}）`;
			if (wasConnected) this.log('warn', `[qq-group-admin] 和 SnowLuma 的连接断开（${ev?.code ?? '?'}），稍后重连`);
			else if (this.attempt === 0) this.log('warn', `[qq-group-admin] ${this.lastError}`);
			this.scheduleReconnect();
		};
	}

	scheduleReconnect() {
		if (this.stopped || this.reconnectTimer !== null) return;
		const delay = Math.min(RECONNECT_MAX_MS, 1000 * 2 ** this.attempt);
		this.attempt++;
		this.reconnectTimer = setTimeout(() => { this.reconnectTimer = null; this.connect(); }, delay);
		this.reconnectTimer.unref?.();
	}

	handleFrame(text) {
		let msg;
		try { msg = JSON.parse(text); } catch { return; }
		if (msg === null || typeof msg !== 'object') return;
		if (msg.echo !== undefined && this.pending.has(String(msg.echo))) {
			const p = this.pending.get(String(msg.echo));
			this.pending.delete(String(msg.echo));
			clearTimeout(p.timer);
			if (msg.status === 'ok' || msg.retcode === 0) p.resolve(msg.data ?? null);
			else p.reject(new Error(`${msg.wording || msg.message || msg.msg || 'OneBot 调用失败'}（retcode ${msg.retcode ?? '?'}）`));
			return;
		}
		if (msg.post_type === undefined) return;
		try { this.onEvent(msg); } catch (error) {
			this.log('error', `[qq-group-admin] 处理事件出错：${String(error instanceof Error ? error.message : error)}`);
		}
	}

	/** 调一个 OneBot 接口；未连接直接拒绝。 */
	call(action, params = {}, timeoutMs = this.callTimeoutMs) {
		const ws = this.ws;
		if (ws === null || !this.connected) return Promise.reject(new Error('QQ 未连接'));
		const echo = `ga-${Date.now().toString(36)}-${++this.seq}`;
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				this.pending.delete(echo);
				reject(new Error(`${action} 超时`));
			}, timeoutMs);
			timer.unref?.();
			this.pending.set(echo, { resolve, reject, timer });
			try {
				ws.send(JSON.stringify({ action, params, echo }));
			} catch (error) {
				clearTimeout(timer);
				this.pending.delete(echo);
				reject(error instanceof Error ? error : new Error(String(error)));
			}
		});
	}
}

export function createQqGroupAdminAdapter({ filePath = null, stateFilePath = null, initialConfig = {}, initialState = {}, fetchImpl, now, WebSocketImpl, current, log: depLog } = {}) {
	const configStore = createConfigStore({ filePath, initialConfig });
	const stateStore = createStateStore({ filePath: stateFilePath, initialState });
	const explicitConfigPath = Boolean(filePath);
	const explicitStatePath = Boolean(stateFilePath);
	let bridge = null;
	let currentDataDir = '';
	const log = (level, msg) => {
		try {
			if (typeof bridge?.log === 'function') bridge.log(level, msg);
			else depLog?.(level, msg);
		} catch { /* 日志失败不能拖垮主流程 */ }
	};
	const errText = (e) => (e instanceof Error ? e.message : String(e));

	const transport = new OneBotWsClient({
		getConfig: () => configStore.get(),
		log,
		WebSocketImpl,
		onEvent: (ev) => { void handleWsEvent(ev).catch((e) => log('error', `[qq-group-admin] 处理事件失败：${errText(e)}`)); }
	});

	// 私聊主人：masterQq 没填（或不是纯数字）就只记日志，不发消息（手动拍板模式不可用）
	const notifyMaster = (text) => {
		const masterQq = configStore.get().masterQq;
		if (!/^\d{5,12}$/.test(masterQq)) {
			log('info', `[qq-group-admin] 未配置主人 QQ（masterQq），入群申请仅记录不通知：${text}`);
			return;
		}
		void transport.call('send_private_msg', { user_id: Number(masterQq), message: text })
			.catch((e) => log('warn', `[qq-group-admin] 通知主人失败：${errText(e)}`));
	};

	const groupAdmin = new GroupAdmin({
		getConfig: () => configStore.get(),
		log,
		call: (action, params) => transport.call(action, params),
		sendGroup: async (groupId, text) => { await transport.call('send_group_msg', { group_id: Number(groupId), message: text }); },
		notifyMaster,
		fetchImpl,
		now,
		current: current ?? (() => readFishVersion(currentDataDir)),
		state: stateStore.state,
		persist: () => stateStore.save()
	});

	/**
	 * 只处理两类事件：群入群申请、主人私聊拍板命令。其余一切事件忽略，
	 * 绝不转发给鱼（bridge.onMessage 永不主动投递），避免与鱼本体双重处理。
	 * @returns {Promise<boolean>} 是否处理了
	 */
	async function handleWsEvent(ev) {
		const cfg = configStore.get();
		if (!cfg.enabled) return false;
		if (ev?.post_type === 'request' && ev.request_type === 'group') {
			await groupAdmin.handleRequestEvent(ev);
			return true;
		}
		if (ev?.post_type === 'message' && ev.message_type === 'private') {
			const sender = String(ev.user_id ?? '');
			if (cfg.masterQq === '' || sender !== cfg.masterQq) return false;
			const m = MASTER_DECIDE_RE.exec(extractMessageText(ev));
			if (m === null) return false;
			const reply = await groupAdmin.decide(m[1] === '同意');
			try {
				await transport.call('send_private_msg', { user_id: Number(sender), message: reply });
			} catch (e) {
				log('warn', `[qq-group-admin] 拍板回执发送失败：${errText(e)}`);
			}
			return true;
		}
		return false;
	}

	function startRuntime() {
		transport.start();
		groupAdmin.start();
	}

	function stopRuntime() {
		transport.stop();
		groupAdmin.stop();
	}

	const adapter = {
		id: 'qq-group-admin',
		name: 'QQ 群管理',
		capabilities: ['private-read', 'send'],
		configFields: CONFIG_FIELDS,
		attachBridge(api) {
			bridge = api;
			const dir = typeof api?.dataDir === 'function' ? String(api.dataDir() ?? '').trim() : '';
			if (dir) {
				currentDataDir = dir;
				if (!explicitConfigPath) configStore.repoint(defaultConfigFile(dir));
				if (!explicitStatePath) stateStore.repoint(defaultStateFile(dir));
			}
			if (configStore.get().enabled === true) startRuntime();
		},
		detachBridge() {
			bridge = null;
			stopRuntime();
		},
		status() {
			const cfg = configStore.get();
			return {
				connected: cfg.enabled === true && transport.connected === true,
				...(transport.lastError ? { lastError: transport.lastError } : {})
			};
		},
		getConfigView: () => configStore.view(),
		async saveConfig(patch) {
			try {
				const next = configStore.update(patch);
				if (next.enabled) {
					transport.restart();
					groupAdmin.start();
				} else {
					stopRuntime();
				}
				return { ok: true, configView: configStore.view() };
			} catch (error) {
				return { ok: false, error: `配置保存失败：${errText(error).slice(0, 80)}` };
			}
		},
		async runAction(action, payload = {}) {
			if (action === 'reconnect') {
				if (configStore.get().enabled !== true) return { ok: false, error: '请先启用 QQ 群管理' };
				transport.restart();
				return { ok: true, message: '已发起重连' };
			}
			if (action === 'set_master') {
				const id = String(payload?.id ?? '').trim();
				if (!id) return { ok: false, error: '缺少目标 QQ 号' };
				try { configStore.update({ masterQq: id }); } catch (error) { return { ok: false, error: `保存失败：${errText(error).slice(0, 80)}` }; }
				return { ok: true, message: `已设为主人 QQ：${id}` };
			}
			return { ok: false, error: `未知操作：${action}` };
		},
		masterChannelId() {
			const m = configStore.get().masterQq;
			return m ? `ext:qq-group-admin:private:${m}` : '';
		},
		isMasterChannel(channelId) {
			const m = configStore.get().masterQq;
			return m !== '' && channelId === `ext:qq-group-admin:private:${m}`;
		},
		proactiveAllowed: () => false,
		// 兜底出站：按 targetId 走 send_private_msg/send_group_msg；只发文本段，非文本段降级不发。
		async send({ chatType, targetId, items = [] }) {
			if (configStore.get().enabled !== true) return { ok: false, error: 'QQ 群管理未启用' };
			if (!transport.connected) return { ok: false, error: 'QQ 群管理未连接（SnowLuma WS）' };
			let degradedText = false;
			let degradeReason = '';
			for (const item of items) {
				const text = String(item?.text ?? '').trim();
				if (text !== '') {
					try {
						await transport.call(
							chatType === 'group' ? 'send_group_msg' : 'send_private_msg',
							chatType === 'group' ? { group_id: Number(targetId), message: text } : { user_id: Number(targetId), message: text }
						);
					} catch (error) {
						return { ok: false, error: errText(error) };
					}
					continue;
				}
				if (item && (item.voiceBytes || item.imageBytes || item.voiceText)) {
					degradedText = true;
					degradeReason = 'qq-group-admin 插件仅支持文本出站，非文本段已跳过';
				}
			}
			return { ok: true, ...(degradedText ? { degradedText, degradeReason } : {}) };
		},
		_internals: { configStore, stateStore, transport, groupAdmin, handleWsEvent }
	};
	return adapter;
}

export const name = 'fish-qq-group-admin';
export const inject = [];

export function apply(ctx, config = {}) {
	const adapter = createQqGroupAdminAdapter({ initialConfig: config });
	let dispose = null;
	const existing = globalThis[BRIDGE_SYMBOL];
	if (existing && typeof existing.registerChannel === 'function') {
		const inner = existing.registerChannel(adapter);
		dispose = () => { try { inner?.(); } catch { /* 已注销 */ } adapter.detachBridge(); };
	} else {
		globalThis[PENDING_SYMBOL] = Array.isArray(globalThis[PENDING_SYMBOL]) ? globalThis[PENDING_SYMBOL] : [];
		const entry = { adapter, onRegistered: (fn) => { dispose = () => { try { fn?.(); } catch { /* 已注销 */ } adapter.detachBridge(); }; } };
		globalThis[PENDING_SYMBOL].push(entry);
		dispose = () => {
			const list = globalThis[PENDING_SYMBOL];
			if (Array.isArray(list)) {
				const idx = list.indexOf(entry);
				if (idx >= 0) list.splice(idx, 1);
			}
			adapter.detachBridge();
		};
	}
	ctx?.effect?.(() => () => { dispose?.(); }, 'fish-qq-group-admin: unregister');
}
