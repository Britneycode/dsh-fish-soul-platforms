// Zero-dependency QQ Official Bot token manager and WebSocket Gateway client (Node 22+).
const TOKEN_URL = 'https://bots.qq.com/app/getAppAccessToken';
const PROD_API_BASE = 'https://api.sgroup.qq.com';
const SANDBOX_API_BASE = 'https://sandbox.api.sgroup.qq.com';
const RECONNECT_STEPS_MS = [1000, 2000, 5000, 10_000, 30_000];
export const GROUP_AND_C2C_INTENT = 1 << 25;

export function apiBaseFor(sandbox) {
	return sandbox === true ? SANDBOX_API_BASE : PROD_API_BASE;
}

export class TokenManager {
	constructor({ getConfig, fetchImpl = globalThis.fetch, now = Date.now }) {
		this.getConfig = getConfig;
		this.fetchImpl = fetchImpl;
		this.now = now;
		this.token = '';
		this.expiresAt = 0;
		this.appId = '';
		this.clientSecret = '';
		this.inFlight = null;
		this.inFlightKey = '';
		this.tokenGen = 0;
	}

	invalidate() {
		this.tokenGen += 1;
		this.token = '';
		this.expiresAt = 0;
		this.inFlight = null;
		this.inFlightKey = '';
	}

	async getToken({ force = false } = {}) {
		const cfg = this.getConfig();
		const appId = String(cfg?.appId ?? '').trim();
		const clientSecret = String(cfg?.clientSecret ?? '').trim();
		if (!appId || !clientSecret) throw new Error('尚未配置 AppID 或 ClientSecret');
		const key = `${appId}\0${clientSecret}`;
		if (this.token && (this.appId !== appId || this.clientSecret !== clientSecret)) {
			this.invalidate();
		}
		if (!force && this.token && this.appId === appId && this.clientSecret === clientSecret && this.now() < this.expiresAt - 60_000) {
			return this.token;
		}
		if (!force && this.inFlight && this.inFlightKey === key) return await this.inFlight;
		if (this.inFlight && this.inFlightKey !== key) this.invalidate();
		const gen = this.tokenGen;
		const reqPromise = (async () => {
			const res = await this.fetchImpl(TOKEN_URL, {
				method: 'POST',
				redirect: 'error',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ appId, clientSecret }),
				signal: AbortSignal.timeout(15_000)
			});
			if (!res.ok) throw new Error(`获取 AccessToken 失败（HTTP ${res.status}）`);
			const data = await res.json();
			const accessToken = String(data?.access_token ?? '').trim();
			const expiresIn = Number(data?.expires_in ?? 0);
			if (!accessToken) throw new Error(`获取 AccessToken 失败：${data?.message || '响应缺少 access_token'}`);
			if (this.tokenGen === gen) {
				this.token = accessToken;
				this.appId = appId;
				this.clientSecret = clientSecret;
				this.expiresAt = this.now() + (Number.isFinite(expiresIn) && expiresIn > 0 ? expiresIn * 1000 : 7200_000);
			}
			return accessToken;
		})();
		this.inFlight = reqPromise;
		this.inFlightKey = key;
		try {
			return await reqPromise;
		} finally {
			if (this.inFlight === reqPromise) {
				this.inFlight = null;
				this.inFlightKey = '';
			}
		}
	}
}

export class QqBotGatewayWs {
	constructor({ getConfig, tokenManager, fetchImpl = globalThis.fetch, WebSocketImpl = globalThis.WebSocket, log = () => {}, onEvent = () => {} }) {
		this.getConfig = getConfig;
		this.tokenManager = tokenManager;
		this.fetchImpl = fetchImpl;
		this.WebSocketImpl = WebSocketImpl;
		this.log = log;
		this.onEvent = onEvent;
		this.ws = null;
		this.connected = false;
		this.stopped = true;
		this.attempt = 0;
		this.lastError = null;
		this.connectedAt = null;
		this.selfId = '';
		this.nickname = '';
		this.sessionId = '';
		this.lastSeq = null;
		this.heartbeatTimer = null;
		this.reconnectTimer = null;
		this.connectGen = 0;
		this.awaitingAck = false;
	}

	status() {
		return {
			connected: this.connected,
			selfId: this.selfId,
			nickname: this.nickname,
			lastError: this.lastError,
			connectedAt: this.connectedAt
		};
	}

	start() {
		this.stopped = false;
		void this.connect();
	}

	stop() {
		this.stopped = true;
		this.connectGen += 1;
		this.clearTimers();
		this.closeSocket();
	}

	restart() {
		this.tokenManager.invalidate();
		this.sessionId = '';
		this.lastSeq = null;
		this.attempt = 0;
		this.stop();
		if (this.getConfig().enabled === true) this.start();
	}

	clearTimers() {
		if (this.heartbeatTimer !== null) { clearInterval(this.heartbeatTimer); this.heartbeatTimer = null; }
		if (this.reconnectTimer !== null) { clearTimeout(this.reconnectTimer); this.reconnectTimer = null; }
	}

	closeSocket() {
		const ws = this.ws;
		this.ws = null;
		this.connected = false;
		if (this.heartbeatTimer !== null) { clearInterval(this.heartbeatTimer); this.heartbeatTimer = null; }
		if (ws) { try { ws.close(); } catch { /* already closed */ } }
	}

	scheduleReconnect() {
		if (this.stopped || this.reconnectTimer !== null) return;
		const delay = RECONNECT_STEPS_MS[Math.min(this.attempt, RECONNECT_STEPS_MS.length - 1)];
		this.attempt++;
		this.reconnectTimer = setTimeout(() => { this.reconnectTimer = null; void this.connect(); }, delay);
		this.reconnectTimer.unref?.();
	}

	async fetchGatewayUrl(token) {
		const base = apiBaseFor(this.getConfig().sandbox);
		const res = await this.fetchImpl(`${base}/gateway`, {
			method: 'GET',
			redirect: 'error',
			headers: { Authorization: `QQBot ${token}` },
			signal: AbortSignal.timeout(15_000)
		});
		if (res.status === 401) this.tokenManager.invalidate?.();
		if (!res.ok) throw new Error(`获取 Gateway 地址失败（HTTP ${res.status}）`);
		const data = await res.json();
		const rawUrl = String(data?.url ?? '').trim();
		let parsed;
		try { parsed = new URL(rawUrl); } catch { throw new Error('Gateway 响应缺少有效 wss:// 地址'); }
		if (parsed.protocol !== 'wss:' || !(parsed.hostname === 'qq.com' || parsed.hostname.endsWith('.qq.com'))) {
			throw new Error('Gateway 响应地址不在允许的 *.qq.com 域名内');
		}
		return parsed.toString();
	}

	async connect() {
		if (this.stopped) return;
		const gen = ++this.connectGen;
		if (typeof this.WebSocketImpl !== 'function') {
			this.lastError = '当前 Node 缺少内置 WebSocket（需要 Node 22+）';
			return;
		}
		let token;
		let url;
		try {
			token = await this.tokenManager.getToken();
			if (this.stopped || gen !== this.connectGen) return;
			url = await this.fetchGatewayUrl(token);
		} catch (error) {
			if (this.stopped || gen !== this.connectGen) return;
			this.lastError = String(error instanceof Error ? error.message : error);
			this.log('warn', `[qq-official-bot] ${this.lastError}`);
			this.scheduleReconnect();
			return;
		}
		if (this.stopped || gen !== this.connectGen) return;
		this.closeSocket();
		let ws;
		try {
			ws = new this.WebSocketImpl(url);
		} catch (error) {
			this.lastError = `连接 Gateway 失败：${String(error instanceof Error ? error.message : error)}`;
			this.scheduleReconnect();
			return;
		}
		this.ws = ws;
		ws.onmessage = (ev) => {
			if (this.ws !== ws) return;
			const text = typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString('utf8');
			this.handlePayload(text, token, ws);
		};
		ws.onerror = (ev) => {
			if (this.ws !== ws) return;
			this.lastError = String(ev?.message ?? ev?.error?.message ?? 'WebSocket 连接出错');
			if (!this.connected) {
				this.closeSocket();
				this.scheduleReconnect();
			}
		};
		ws.onclose = (ev) => {
			if (this.ws !== ws) return;
			this.closeSocket();
			if (!this.stopped) {
				this.lastError = `连接已断开（code ${ev?.code ?? '?'}），正在重连`;
				this.scheduleReconnect();
			}
		};
	}

	sendJson(ws, payload) {
		try { ws.send(JSON.stringify(payload)); } catch { /* socket closing */ }
	}

	startHeartbeat(ws, intervalMs) {
		if (this.heartbeatTimer !== null) clearInterval(this.heartbeatTimer);
		this.awaitingAck = false;
		const ms = Math.max(5000, Number(intervalMs) || 30_000);
		this.heartbeatTimer = setInterval(() => {
			if (this.ws !== ws) return;
			if (this.awaitingAck) {
				this.lastError = '心跳 ACK 超时，正在重连';
				this.closeSocket();
				this.scheduleReconnect();
				return;
			}
			this.awaitingAck = true;
			this.sendJson(ws, { op: 1, d: this.lastSeq });
		}, ms);
		this.heartbeatTimer.unref?.();
	}

	handlePayload(text, token, ws) {
		let msg;
		try { msg = JSON.parse(text); } catch { return; }
		if (!msg || typeof msg !== 'object') return;
		if (typeof msg.s === 'number') this.lastSeq = msg.s;
		const op = Number(msg.op);
		if (op === 10) {
			this.startHeartbeat(ws, msg.d?.heartbeat_interval);
			if (this.sessionId && this.lastSeq !== null) {
				this.sendJson(ws, { op: 6, d: { token: `QQBot ${token}`, session_id: this.sessionId, seq: this.lastSeq } });
			} else {
				this.sendJson(ws, {
					op: 2,
					d: {
						token: `QQBot ${token}`,
						intents: GROUP_AND_C2C_INTENT,
						shard: [0, 1],
						properties: { $os: process.platform, $browser: 'dsh-fish-qqbot', $device: 'dsh-fish-qqbot' }
					}
				});
			}
			return;
		}
		if (op === 11) { this.awaitingAck = false; return; } // Heartbeat ACK
		if (op === 7) { this.closeSocket(); this.scheduleReconnect(); return; }
		if (op === 9) {
			this.tokenManager.invalidate?.();
			this.sessionId = '';
			this.lastSeq = null;
			this.closeSocket();
			this.scheduleReconnect();
			return;
		}
		if (op === 0) {
			const type = String(msg.t ?? '');
			if (type === 'READY') {
				this.connected = true;
				this.attempt = 0;
				this.lastError = null;
				this.connectedAt = Date.now();
				this.sessionId = String(msg.d?.session_id ?? '');
				this.selfId = String(msg.d?.user?.id ?? '');
				this.nickname = String(msg.d?.user?.username ?? '');
				this.log('info', `[qq-official-bot] 已连接：${this.nickname || this.selfId}`);
				return;
			}
			if (type === 'RESUMED') {
				this.connected = true;
				this.attempt = 0;
				this.lastError = null;
				this.connectedAt = Date.now();
				return;
			}
			try { this.onEvent(type, msg.d ?? {}); } catch (error) {
				this.log('error', `[qq-official-bot] 处理事件 ${type} 出错：${String(error instanceof Error ? error.message : error)}`);
			}
		}
	}
}
