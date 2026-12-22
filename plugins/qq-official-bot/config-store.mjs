// Atomic 0600 configuration store for the QQ Official Bot plugin.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export const DEFAULT_CONFIG = Object.freeze({
	enabled: false,
	appId: '',
	clientSecret: '',
	sandbox: false,
	masterOpenId: '',
	allowList: [],
	allUsers: false,
	groupAllowList: [],
	allGroups: false,
	links: [],
	proactive: false,
	silkEncoderPath: '',
	ffmpegPath: ''
});

function cleanList(value, limit = 100) {
	if (!Array.isArray(value)) return [];
	return [...new Set(value.map((x) => String(x ?? '').trim()).filter(Boolean))].slice(0, limit);
}

export function normalizeConfig(raw = {}, prev = DEFAULT_CONFIG) {
	const base = { ...DEFAULT_CONFIG, ...(prev ?? {}) };
	const src = raw && typeof raw === 'object' ? raw : {};
	const next = {
		enabled: src.enabled === undefined ? base.enabled === true : src.enabled === true,
		appId: src.appId === undefined ? String(base.appId ?? '').trim() : String(src.appId ?? '').trim(),
		clientSecret: typeof src.clientSecret === 'string' && src.clientSecret.trim() !== ''
			? src.clientSecret.trim()
			: String(base.clientSecret ?? ''),
		sandbox: src.sandbox === undefined ? base.sandbox === true : src.sandbox === true,
		masterOpenId: src.masterOpenId === undefined ? String(base.masterOpenId ?? '').trim() : String(src.masterOpenId ?? '').trim(),
		allowList: src.allowList === undefined ? cleanList(base.allowList) : cleanList(src.allowList),
		allUsers: src.allUsers === undefined ? base.allUsers === true : src.allUsers === true,
		groupAllowList: src.groupAllowList === undefined ? cleanList(base.groupAllowList) : cleanList(src.groupAllowList),
		allGroups: src.allGroups === undefined ? base.allGroups === true : src.allGroups === true,
		links: src.links === undefined ? cleanList(base.links) : cleanList(src.links),
		proactive: src.proactive === undefined ? base.proactive === true : src.proactive === true,
		silkEncoderPath: src.silkEncoderPath === undefined ? String(base.silkEncoderPath ?? '').trim() : String(src.silkEncoderPath ?? '').trim(),
		ffmpegPath: src.ffmpegPath === undefined ? String(base.ffmpegPath ?? '').trim() : String(src.ffmpegPath ?? '').trim()
	};
	if (src.clearSecret === true) next.clientSecret = '';
	return next;
}

export function maskSecret(secret) {
	const s = String(secret ?? '');
	if (s === '') return '';
	if (s.length <= 4) return '****';
	return `****${s.slice(-4)}`;
}

export function toConfigView(cfg) {
	const c = normalizeConfig(cfg);
	return {
		enabled: c.enabled,
		appId: c.appId,
		hasSecret: c.clientSecret !== '',
		secretPreview: maskSecret(c.clientSecret),
		sandbox: c.sandbox,
		masterOpenId: c.masterOpenId,
		allowList: c.allowList,
		allUsers: c.allUsers,
		groupAllowList: c.groupAllowList,
		allGroups: c.allGroups,
		links: c.links,
		proactive: c.proactive,
		silkEncoderPath: c.silkEncoderPath,
		ffmpegPath: c.ffmpegPath
	};
}

/** Parse `"openid=QQ号"` entries into Map<openid, qqUin>. */
export function parseLinks(links) {
	const map = new Map();
	for (const line of Array.isArray(links) ? links : []) {
		const [left, right] = String(line ?? '').split('=').map((s) => s.trim());
		if (left && /^\d{4,12}$/.test(right ?? '')) map.set(left, right);
	}
	return map;
}

export function defaultConfigFile(dataDir = '') {
	const root = dataDir || join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'fish-soul');
	return join(root, 'qqbot-config.json');
}

export function createConfigStore({ filePath, initialConfig = {} } = {}) {
	let target = filePath || defaultConfigFile();
	let current = normalizeConfig(initialConfig, DEFAULT_CONFIG);
	const loadFromDisk = () => {
		if (existsSync(target)) {
			try {
				const loaded = JSON.parse(readFileSync(target, 'utf8').replace(/^\uFEFF/, ''));
				current = normalizeConfig(loaded, current);
			} catch { /* ignore corrupted file and keep safe defaults */ }
		}
	};
	loadFromDisk();
	return {
		get filePath() { return target; },
		repoint(nextPath) {
			if (!nextPath || nextPath === target) return;
			target = nextPath;
			loadFromDisk();
		},
		get: () => current,
		view: () => toConfigView(current),
		update(patch) {
			const next = normalizeConfig(patch, current);
			mkdirSync(dirname(target), { recursive: true });
			const tmp = `${target}.tmp.${process.pid}.${Date.now()}`;
			try {
				writeFileSync(tmp, JSON.stringify(next, null, 2), { encoding: 'utf8', mode: 0o600 });
				renameSync(tmp, target);
				current = next;
				return current;
			} catch (error) {
				try { rmSync(tmp, { force: true }); } catch { /* ignore temp cleanup error */ }
				throw error;
			}
		}
	};
}
