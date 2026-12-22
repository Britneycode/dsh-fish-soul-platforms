// QQ Official Bot (QQ 开放平台) optional platform adapter for dsh-fish-soul.
// Registers on Symbol.for('dsh-fish-soul.platform-bridge.v1') regardless of load order.
import { createConfigStore, defaultConfigFile, parseLinks } from './config-store.mjs';
import { TokenManager, QqBotGatewayWs } from './gateway-ws.mjs';
import { QqBotRestApi } from './rest-api.mjs';
import { probeVoiceToolchain, encodeToSilk, invalidateToolchainCache } from './voice-silk.mjs';

export const BRIDGE_SYMBOL = Symbol.for('dsh-fish-soul.platform-bridge.v1');
export const PENDING_SYMBOL = Symbol.for('dsh-fish-soul.platform-bridge.pending.v1');
const MAX_RECENT_PEERS = 30;

export const CONFIG_FIELDS = [
	{ key: 'enabled', label: '启用 QQ 官方机器人', type: 'boolean', hint: '需自行在 QQ 开放平台创建机器人并配置密钥；不替代 SnowLuma' },
	{ key: 'appId', label: 'AppID', type: 'text', placeholder: '开放平台 AppID' },
	{ key: 'clientSecret', label: 'ClientSecret', type: 'secret', hasKey: 'hasSecret', hint: '留空保存保持原密钥' },
	{ key: 'sandbox', label: '沙箱环境', type: 'boolean', hint: '调用 sandbox.api.sgroup.qq.com' },
	{ key: 'masterOpenId', label: '主人 OpenID', type: 'text', hint: '可从下方「最近收到过的 ID」一键设置' },
	{ key: 'allowList', label: '私聊白名单 OpenID', type: 'lines', hint: '每行一个 user_openid；为空且未开全放行时仅回主人' },
	{ key: 'allUsers', label: '放行全部私聊用户', type: 'boolean', hint: '默认关闭（建议仅测试时开启）' },
	{ key: 'groupAllowList', label: '群聊白名单 OpenID', type: 'lines', hint: '每行一个 group_openid；群内仅响应 @机器人' },
	{ key: 'allGroups', label: '放行全部群', type: 'boolean', hint: '默认关闭' },
	{ key: 'links', label: 'OpenID 关联 QQ 号', type: 'lines', hint: '每行一条 openid=QQ号，用于与 SnowLuma 合并人物记忆' },
	{ key: 'proactive', label: '允许主动开口', type: 'boolean', hint: '默认关闭；受 QQ 官方月度主动消息配额限制' },
	{ key: 'ffmpegPath', label: 'ffmpeg 路径（可选）', type: 'text', hint: '留空自动从 PATH 查找' },
	{ key: 'silkEncoderPath', label: 'SILK 编码器路径（可选）', type: 'text', hint: '留空自动探测 silk_v3_encoder / python pilk；缺失时自动降级文字' }
];

function isSafeAttachmentUrl(url) {
	return /^https?:\/\//i.test(String(url ?? '').trim());
}

const MAX_ATTACHMENTS = 5;

export function createQqOfficialBotAdapter({ filePath, initialConfig = {}, fetchImpl = globalThis.fetch, WebSocketImpl = globalThis.WebSocket, encodeSilk = encodeToSilk, probeToolchain = probeVoiceToolchain } = {}) {
	const store = createConfigStore({ filePath, initialConfig });
	const explicitFilePath = Boolean(filePath);
	let bridge = null;
	let cachedToolchain = { ffmpeg: null, silk: null, ready: false, label: '待检测（启动后异步探测）' };
	const recentPeers = [];
	const log = (level, msg) => bridge?.log?.(level, msg);
	const refreshToolchain = async () => {
		const cfg = store.get();
		const tc = await probeToolchain({ ffmpegPath: cfg.ffmpegPath, silkEncoderPath: cfg.silkEncoderPath });
		if (tc) cachedToolchain = tc;
		return cachedToolchain;
	};
	const tokenManager = new TokenManager({ getConfig: () => store.get(), fetchImpl });
	const rest = new QqBotRestApi({ getConfig: () => store.get(), tokenManager, fetchImpl });
	const ws = new QqBotGatewayWs({
		getConfig: () => store.get(),
		tokenManager,
		fetchImpl,
		WebSocketImpl,
		log,
		onEvent: (type, data) => {
			void handleGatewayEvent(type, data).catch((err) => {
				log('error', `[qq-official-bot] 处理事件 ${type} 失败：${String(err instanceof Error ? err.message : err)}`);
			});
		}
	});

	function rememberPeer(chatType, id, preview) {
		if (!id) return;
		const idx = recentPeers.findIndex((p) => p.chatType === chatType && p.id === id);
		if (idx >= 0) recentPeers.splice(idx, 1);
		recentPeers.unshift({ chatType, id, preview: String(preview ?? '').slice(0, 40), at: Date.now() });
		if (recentPeers.length > MAX_RECENT_PEERS) recentPeers.length = MAX_RECENT_PEERS;
	}

	async function handleGatewayEvent(type, d) {
		if (type !== 'C2C_MESSAGE_CREATE' && type !== 'GROUP_AT_MESSAGE_CREATE') return;
		const cfg = store.get();
		if (cfg.enabled !== true) return;
		const isGroup = type === 'GROUP_AT_MESSAGE_CREATE';
		const userId = String(d?.author?.user_openid ?? d?.author?.member_openid ?? d?.author?.id ?? '').trim();
		const groupId = isGroup ? String(d?.group_openid ?? '').trim() : '';
		const msgId = String(d?.id ?? '').trim();
		const text = String(d?.content ?? '').trim();
		const ts = d?.timestamp ? Date.parse(d.timestamp) : Date.now();
		if (!userId || (isGroup && !groupId)) return;
		const chatType = isGroup ? 'group' : 'private';
		const targetId = isGroup ? groupId : userId;
		rememberPeer(chatType, targetId, text || '[附件]');

		const isMaster = !isGroup && cfg.masterOpenId !== '' && userId === cfg.masterOpenId;
		if (isGroup) {
			if (!cfg.allGroups && !cfg.groupAllowList.includes(groupId)) return;
		} else if (!isMaster && !cfg.allUsers && !cfg.allowList.includes(userId)) {
			return;
		}
		// 仅在通过主人 / 白名单鉴权后再记录被动回复窗口，防止陌生人刷量驱逐合法窗口
		if (msgId) rest.noteInboundMsg(msgId, ts, { chatType, targetId });

		const images = [];
		const records = [];
		for (const att of (Array.isArray(d?.attachments) ? d.attachments : []).slice(0, MAX_ATTACHMENTS)) {
			const url = String(att?.url ?? '').trim();
			const ct = String(att?.content_type ?? '').toLowerCase();
			if (!isSafeAttachmentUrl(url)) continue;
			if (ct.startsWith('image/')) images.push({ url });
			else if (ct.startsWith('audio/') || /\.(silk|amr|wav|mp3|ogg)(?:\?|$)/i.test(url)) {
				// 不在插件内裸 fetch 附件 URL，统一交由宿主 safeDownload 做 SSRF 防护与字节上限下载
				records.push({ url });
			}
		}

		const linkMap = parseLinks(cfg.links);
		await bridge?.onMessage?.({
			chatType: isGroup ? 'group' : 'private',
			externalUserId: userId,
			externalGroupId: groupId,
			displayName: isMaster ? '主人' : '',
			messageId: msgId,
			text,
			images,
			records,
			timeMs: Number.isFinite(ts) ? ts : Date.now(),
			mentioned: true,
			isMaster,
			linkQqUin: linkMap.get(userId) ?? '',
			replyContext: { msgId }
		});
	}

	const adapter = {
		id: 'qqbot',
		name: 'QQ 官方机器人',
		capabilities: ['private-read', 'send'],
		configFields: CONFIG_FIELDS,
		maxReplySegments: 4,
		attachBridge(api) {
			bridge = api;
			if (!explicitFilePath && typeof api?.dataDir === 'function') {
				const dir = String(api.dataDir() ?? '').trim();
				if (dir) store.repoint(defaultConfigFile(dir));
			}
			void refreshToolchain().catch(() => { /* keep default label */ });
			if (store.get().enabled === true) ws.start();
		},
		detachBridge() {
			bridge = null;
			ws.stop();
		},
		status() {
			void refreshToolchain().catch(() => { /* keep cached label */ });
			return { ...ws.status(), voiceToolchain: cachedToolchain.label };
		},
		getConfigView: () => store.view(),
		getRecentPeers: () => [...recentPeers],
		isMasterChannel(channelId) {
			const m = store.get().masterOpenId;
			return m !== '' && channelId === `ext:qqbot:private:${m}`;
		},
		masterChannelId() {
			const m = store.get().masterOpenId;
			return m !== '' ? `ext:qqbot:private:${m}` : '';
		},
		proactiveAllowed(channelId) {
			const cfg = store.get();
			return cfg.enabled === true && cfg.proactive === true && cfg.masterOpenId !== '' && channelId === `ext:qqbot:private:${cfg.masterOpenId}`;
		},
		async saveConfig(patch) {
			try {
				const next = store.update(patch);
				invalidateToolchainCache();
				void refreshToolchain().catch(() => { /* keep cached label */ });
				if (next.enabled) ws.restart();
				else ws.stop();
				return { ok: true, configView: store.view() };
			} catch (error) {
				return { ok: false, error: `配置保存失败：${String(error instanceof Error ? error.message : error).slice(0, 80)}` };
			}
		},
		async runAction(action, payload = {}) {
			if (action === 'reconnect') {
				if (store.get().enabled !== true) return { ok: false, error: '请先启用 QQ 官方机器人' };
				ws.restart();
				return { ok: true, message: '已发起重连' };
			}
			const id = String(payload?.id ?? '').trim();
			if (!id) return { ok: false, error: '缺少目标 ID' };
			try {
				if (action === 'set_master') {
					store.update({ masterOpenId: id });
					return { ok: true, message: `已设为主人 OpenID：${id}` };
				}
				if (action === 'allow_user') {
					const cur = store.get().allowList;
					store.update({ allowList: [...cur, id] });
					return { ok: true, message: `已加入私聊白名单：${id}` };
				}
				if (action === 'allow_group') {
					const cur = store.get().groupAllowList;
					store.update({ groupAllowList: [...cur, id] });
					return { ok: true, message: `已加入群白名单：${id}` };
				}
			} catch (error) {
				return { ok: false, error: `保存操作失败：${String(error instanceof Error ? error.message : error).slice(0, 80)}` };
			}
			return { ok: false, error: `未知操作：${action}` };
		},
		async send({ chatType, targetId, items = [], replyContext = null, proactive = false }) {
			const cfg = store.get();
			if (cfg.enabled !== true) return { ok: false, error: 'QQ 官方机器人未启用' };
			const replyMsgId = String(replyContext?.msgId ?? '').trim();
			const allowProactive = proactive === true && cfg.proactive === true;
			const tc = await refreshToolchain();
			let degradedText = false;
			let degradeReason = '';

			for (const item of items) {
				if (Buffer.isBuffer(item?.voiceBytes) && item.voiceBytes.length > 0) {
					const enc = await encodeSilk(item.voiceBytes, { toolchain: tc });
					if (enc.ok) {
						const up = await rest.uploadMedia({ chatType, targetId, fileType: 3, bytes: enc.bytes });
						if (!up.ok) return up;
						const r = await rest.sendMessage({ chatType, targetId, media: up.fileInfo, replyMsgId, proactive: allowProactive });
						if (!r.ok) return r;
						continue;
					}
					degradedText = true;
					degradeReason = enc.reason;
					if (item.voiceText) {
						const r = await rest.sendMessage({ chatType, targetId, content: item.voiceText, replyMsgId, proactive: allowProactive });
						if (!r.ok) return r;
					}
					continue;
				}
				if (Buffer.isBuffer(item?.imageBytes) && item.imageBytes.length > 0) {
					const up = await rest.uploadMedia({ chatType, targetId, fileType: 1, bytes: item.imageBytes });
					if (!up.ok) return up;
					const r = await rest.sendMessage({ chatType, targetId, media: up.fileInfo, content: item.text || '', replyMsgId, proactive: allowProactive });
					if (!r.ok) return r;
					continue;
				}
				const text = String(item?.text ?? '').trim();
				if (text !== '') {
					const r = await rest.sendMessage({ chatType, targetId, content: text, replyMsgId, proactive: allowProactive });
					if (!r.ok) return r;
				}
			}
			return { ok: true, ...(degradedText ? { degradedText: true, degradeReason } : {}) };
		},
		_internals: { store, tokenManager, rest, ws, handleGatewayEvent }
	};
	return adapter;
}

export const name = 'fish-qq-official-bot';
export const inject = [];

export function apply(ctx, config = {}) {
	const adapter = createQqOfficialBotAdapter({ initialConfig: config });
	let dispose = null;
	const existing = globalThis[BRIDGE_SYMBOL];
	if (existing && typeof existing.registerChannel === 'function') {
		dispose = existing.registerChannel(adapter);
	} else {
		globalThis[PENDING_SYMBOL] = Array.isArray(globalThis[PENDING_SYMBOL]) ? globalThis[PENDING_SYMBOL] : [];
		const entry = { adapter, onRegistered: (fn) => { dispose = fn; } };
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
	ctx?.effect?.(() => () => { dispose?.(); }, 'fish-qq-official-bot: unregister');
}
