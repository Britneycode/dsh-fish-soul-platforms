// QQ Official Bot REST API v2: passive reply windows, rich media uploads, and proactive quota errors.
import { apiBaseFor } from './gateway-ws.mjs';

const PASSIVE_TTL_MS = 60 * 60_000;
const PASSIVE_MAX_SEQ = 4;
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

export function classifyQqBotError(status, data) {
	const code = data?.code ?? data?.err_code;
	const raw = String(data?.message ?? data?.msg ?? '');
	if (status === 429 || code === 304023 || code === 304024 || code === 22009) {
		return `QQ 官方接口频控/主动消息配额受限（code ${code ?? status}）：${raw || '请稍后再试'}`;
	}
	if (status === 401 || status === 403 || code === 40034102) {
		return `QQ 官方接口权限或凭证被拒绝（code ${code ?? status}）：${raw || '检查 AppID / ClientSecret 与 IP 白名单'}`;
	}
	return `QQ 官方接口错误（HTTP ${status}${code !== undefined ? ` / code ${code}` : ''}）：${raw || '发送失败'}`;
}

export class QqBotRestApi {
	constructor({ getConfig, tokenManager, fetchImpl = globalThis.fetch, now = Date.now }) {
		this.getConfig = getConfig;
		this.tokenManager = tokenManager;
		this.fetchImpl = fetchImpl;
		this.now = now;
		this.passive = new Map();
	}

	passiveKey(msgId, chatType = '', targetId = '') {
		const id = String(msgId ?? '').trim();
		if (!id) return '';
		return `${String(chatType || '')}:${String(targetId || '')}:${id}`;
	}

	nextPassive(msgId, chatType = '', targetId = '') {
		const id = String(msgId ?? '').trim();
		const key = this.passiveKey(id, chatType, targetId);
		if (!key) return null;
		const ts = this.now();
		let entry = this.passive.get(key);
		if (!entry) {
			entry = { seq: 0, at: ts };
			this.passive.set(key, entry);
			while (this.passive.size > 500) this.passive.delete(this.passive.keys().next().value);
		}
		if (ts - entry.at > PASSIVE_TTL_MS || entry.seq >= PASSIVE_MAX_SEQ) return null;
		entry.seq += 1;
		return { msgId: id, msgSeq: entry.seq };
	}

	/** Seed the passive window timestamp scoped to (chatType, targetId, msgId) after authorization. */
	noteInboundMsg(msgId, timeMs = this.now(), { chatType = '', targetId = '' } = {}) {
		const key = this.passiveKey(msgId, chatType, targetId);
		if (!key || this.passive.has(key)) return;
		this.passive.set(key, { seq: 0, at: Number(timeMs) || this.now() });
		while (this.passive.size > 500) this.passive.delete(this.passive.keys().next().value);
	}

	endpoint(chatType, targetId, suffix) {
		const base = apiBaseFor(this.getConfig().sandbox);
		const scope = chatType === 'group' ? 'groups' : 'users';
		return `${base}/v2/${scope}/${encodeURIComponent(String(targetId))}/${suffix}`;
	}

	async request(url, body) {
		const token = await this.tokenManager.getToken();
		const res = await this.fetchImpl(url, {
			method: 'POST',
			redirect: 'error',
			headers: {
				Authorization: `QQBot ${token}`,
				'content-type': 'application/json'
			},
			body: JSON.stringify(body),
			signal: AbortSignal.timeout(20_000)
		});
		if (res.status === 401) this.tokenManager.invalidate?.();
		let data = {};
		try { data = await res.json(); } catch { data = {}; }
		if (!res.ok) return { ok: false, error: classifyQqBotError(res.status, data), status: res.status, code: data?.code ?? data?.err_code };
		return { ok: true, data };
	}

	/** Upload rich media via base64 `file_data` (1=image, 3=voice/silk) with `srv_send_msg: false`. */
	async uploadMedia({ chatType, targetId, fileType, bytes }) {
		if (!Buffer.isBuffer(bytes) || bytes.length === 0) return { ok: false, error: '媒体内容为空' };
		if (bytes.length > MAX_UPLOAD_BYTES) return { ok: false, error: '媒体文件超过 10MB 上限' };
		const res = await this.request(this.endpoint(chatType, targetId, 'files'), {
			file_type: fileType,
			file_data: bytes.toString('base64'),
			srv_send_msg: false
		});
		if (!res.ok) return res;
		const fileInfo = String(res.data?.file_info ?? '').trim();
		if (!fileInfo) return { ok: false, error: 'QQ 官方接口未返回 file_info' };
		return { ok: true, fileInfo };
	}

	async sendMessage({ chatType, targetId, content = '', media = null, replyMsgId = '', proactive = false }) {
		const body = media
			? { msg_type: 7, media: { file_info: media }, ...(content ? { content } : {}) }
			: { msg_type: 0, content: String(content) };
		if (replyMsgId) {
			const passive = this.nextPassive(replyMsgId, chatType, targetId);
			if (passive) {
				body.msg_id = passive.msgId;
				body.msg_seq = passive.msgSeq;
			} else if (!proactive) {
				return { ok: false, error: '被动回复窗口已过期或超过 4 条上限（未开启主动开口）' };
			}
		} else if (!proactive) {
			return { ok: false, error: '缺少 msg_id 且未开启主动开口，已拒绝发送' };
		}
		return await this.request(this.endpoint(chatType, targetId, 'messages'), body);
	}
}
