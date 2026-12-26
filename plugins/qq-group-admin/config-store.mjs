// config-store.mjs —— QQ 群管理插件的配置/状态落盘：原子写 + 0600，仿 qq-official-bot 的 config-store.mjs。
// bridge 未挂载、dataDir 拿不到时先纯内存，挂载后 repoint 落盘。
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { normalizeConfig, normalizeState } from './group-admin.mjs';

export function defaultConfigFile(dataDir = '') {
	return dataDir ? join(dataDir, 'qq-group-admin-config.json') : '';
}

export function defaultStateFile(dataDir = '') {
	return dataDir ? join(dataDir, 'qq-group-admin-state.json') : '';
}

/** 原子写 JSON（临时文件 + rename，0600）。path 为空则只在内存里，不落盘。 */
export function writeJsonAtomic(path, data) {
	if (!path) return;
	mkdirSync(dirname(path), { recursive: true });
	const tmp = `${path}.tmp.${process.pid}.${Date.now()}`;
	try {
		writeFileSync(tmp, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 });
		renameSync(tmp, path);
	} catch (error) {
		try { rmSync(tmp, { force: true }); } catch { /* ignore temp cleanup error */ }
		throw error;
	}
}

export function readJsonSafe(path) {
	if (!path || !existsSync(path)) return null;
	try {
		const parsed = JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
		return parsed && typeof parsed === 'object' ? parsed : null;
	} catch { return null; }
}

/** 配置视图：accessToken 只回 hasSecret 布尔，绝不回明文。 */
export function toConfigView(cfg) {
	const c = normalizeConfig(cfg);
	return {
		enabled: c.enabled,
		groupId: c.groupId,
		announce: c.announce,
		autoApprove: c.autoApprove,
		approveReason: c.approveReason,
		rejectReason: c.rejectReason,
		releasePollMinutes: c.releasePollMinutes,
		requestPollSeconds: c.requestPollSeconds,
		wsUrl: c.wsUrl,
		hasSecret: c.accessToken !== '',
		masterQq: c.masterQq
	};
}

// 磁盘上的旧配置与内存合并：磁盘有值用磁盘的，accessToken 空则保留内存现值（防丢密钥）。
function mergeLoaded(current, loaded) {
	if (!loaded) return current;
	return normalizeConfig({
		...current,
		...loaded,
		accessToken: typeof loaded.accessToken === 'string' && loaded.accessToken.trim() !== '' ? loaded.accessToken : current.accessToken
	});
}

export function createConfigStore({ filePath = null, initialConfig = {} } = {}) {
	let target = filePath || '';
	let current = normalizeConfig(initialConfig);
	const loadFromDisk = () => {
		const loaded = readJsonSafe(target);
		if (loaded) current = mergeLoaded(current, loaded);
	};
	loadFromDisk();
	return {
		get filePath() { return target; },
		/** dataDir 挂载后改指向鱼数据目录：有存档就读回，没有就把内存配置落盘。 */
		repoint(nextPath) {
			if (!nextPath || nextPath === target) return;
			target = nextPath;
			const loaded = readJsonSafe(target);
			if (loaded) current = mergeLoaded(current, loaded);
			else writeJsonAtomic(target, current);
		},
		get: () => current,
		view: () => toConfigView(current),
		update(patch = {}) {
			const p = patch && typeof patch === 'object' ? patch : {};
			const merged = { ...current, ...p };
			// 空 token 保存保留原值（面板脱敏回显的惯例）；clearSecret=true 才清空
			if (typeof p.accessToken === 'string' && p.accessToken.trim() === '') merged.accessToken = current.accessToken;
			if (p.clearSecret === true) merged.accessToken = '';
			delete merged.hasSecret;
			delete merged.clearSecret;
			const next = normalizeConfig(merged);
			writeJsonAtomic(target, next);
			current = next;
			return current;
		}
	};
}

export function createStateStore({ filePath = null, initialState = {} } = {}) {
	let target = filePath || '';
	const state = normalizeState(initialState);
	const loadInto = (loaded) => {
		if (!loaded) return false;
		const next = normalizeState(loaded);
		state.announced = next.announced;
		state.pending = next.pending;
		state.handled = next.handled;
		state.members = next.members;
		return true;
	};
	loadInto(readJsonSafe(target));
	return {
		get filePath() { return target; },
		state,
		/** dataDir 挂载后改指向鱼数据目录：有存档就读回（就地更新同一对象），没有就落盘。 */
		repoint(nextPath) {
			if (!nextPath || nextPath === target) return;
			target = nextPath;
			if (!loadInto(readJsonSafe(target))) writeJsonAtomic(target, state);
		},
		save() { writeJsonAtomic(target, state); }
	};
}
