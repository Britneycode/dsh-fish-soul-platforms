// Optional external ffmpeg + SILK v3 encoder wrapper (Strategy A: zero npm deps, async non-blocking, strict basename allowlist).
import { execFile as nodeExecFile } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(nodeExecFile);
const ALLOWED_FFMPEG_NAMES = new Set(['ffmpeg', 'ffmpeg.exe']);
const ALLOWED_SILK_NAMES = new Set(['silk_v3_encoder', 'silk_v3_encoder.exe', 'encoder', 'encoder.exe']);
const probeCache = new Map();

export function isAllowedBinaryPath(filePath, allowedNames) {
	const raw = String(filePath ?? '').trim();
	if (!raw || !isAbsolute(raw)) return false;
	if (!allowedNames.has(basename(raw).toLowerCase())) return false;
	try {
		return statSync(raw).isFile();
	} catch {
		return false;
	}
}

export function invalidateToolchainCache() {
	probeCache.clear();
}

async function canRun(cmd, args = ['-version'], runExec = execFileAsync) {
	if (!cmd) return false;
	try {
		await runExec(cmd, args, { stdio: 'ignore', timeout: 3000, windowsHide: true });
		return true;
	} catch {
		return false;
	}
}

export async function probeVoiceToolchain({ ffmpegPath = '', silkEncoderPath = '', runExec = execFileAsync, useCache = true } = {}) {
	const ffCand = String(ffmpegPath ?? '').trim();
	const silkCand = String(silkEncoderPath ?? '').trim();
	const cacheKey = `${ffCand}\0${silkCand}`;
	if (useCache && probeCache.has(cacheKey)) return probeCache.get(cacheKey);

	let ffmpeg = null;
	if (ffCand && isAllowedBinaryPath(ffCand, ALLOWED_FFMPEG_NAMES)) ffmpeg = ffCand;
	else if (!ffCand && await canRun('ffmpeg', ['-version'], runExec)) ffmpeg = 'ffmpeg';

	let silk = null;
	if (silkCand && isAllowedBinaryPath(silkCand, ALLOWED_SILK_NAMES)) silk = { kind: 'bin', cmd: silkCand };
	else if (!silkCand && await canRun('silk_v3_encoder', ['-h'], runExec)) silk = { kind: 'bin', cmd: 'silk_v3_encoder' };
	else if (!silkCand && await canRun('python3', ['-c', 'import pilk'], runExec)) silk = { kind: 'pilk', cmd: 'python3' };
	else if (!silkCand && await canRun('python', ['-c', 'import pilk'], runExec)) silk = { kind: 'pilk', cmd: 'python' };

	const rejected = (ffCand && !ffmpeg) || (silkCand && !silk);
	const label = ffmpeg && silk
		? `已就绪（ffmpeg + ${silk.kind === 'pilk' ? 'python pilk' : silk.cmd}）`
		: rejected
			? '自定义工具路径未通过安全校验（仅允许绝对路径下的 ffmpeg / silk_v3_encoder 可执行文件）'
			: !ffmpeg
				? '缺少 ffmpeg（出站语音将降级为文字）'
				: '缺少 SILK 编码器（需 silk_v3_encoder 或 python pilk，出站语音将降级为文字）';
	const result = { ffmpeg, silk, ready: Boolean(ffmpeg && silk), label };
	if (useCache) probeCache.set(cacheKey, result);
	return result;
}

/** Optional inbound audio -> WAV conversion for STT; returns original bytes if ffmpeg is unavailable. */
export async function inboundToWav(bytes, { toolchain, ext = '', runExec = execFileAsync } = {}) {
	const tc = toolchain ?? await probeVoiceToolchain({ runExec });
	if (!Buffer.isBuffer(bytes) || bytes.length === 0) return { bytes: Buffer.alloc(0), converted: false };
	if (!tc.ffmpeg) return { bytes, converted: false };
	const safeExt = /^\.(?:silk|amr|wav|mp3|ogg|m4a)$/i.test(ext) ? ext.toLowerCase() : '.silk';
	const dir = mkdtempSync(join(tmpdir(), 'qqbot-in-'));
	try {
		const src = join(dir, `in${safeExt}`);
		const dst = join(dir, 'out.wav');
		writeFileSync(src, bytes);
		await runExec(tc.ffmpeg, ['-y', '-i', src, '-ar', '16000', '-ac', '1', dst], { stdio: 'ignore', timeout: 15_000, windowsHide: true });
		return { bytes: readFileSync(dst), converted: true };
	} catch {
		return { bytes, converted: false };
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

/** Encode arbitrary TTS audio bytes into Tencent SILK v3 via ffmpeg + external encoder. */
export async function encodeToSilk(bytes, { toolchain, runExec = execFileAsync } = {}) {
	const tc = toolchain ?? await probeVoiceToolchain({ runExec });
	if (!Buffer.isBuffer(bytes) || bytes.length === 0) return { ok: false, reason: '语音数据为空' };
	if (!tc.ffmpeg) return { ok: false, reason: '缺少 ffmpeg，已降级为文字发送' };
	if (!tc.silk) return { ok: false, reason: '缺少 SILK 编码器（请安装 silk_v3_encoder 或 python pilk），已降级为文字发送' };
	const dir = mkdtempSync(join(tmpdir(), 'qqbot-out-'));
	try {
		const src = join(dir, 'tts.audio');
		const pcm = join(dir, 'tts.pcm');
		const silk = join(dir, 'tts.silk');
		writeFileSync(src, bytes);
		await runExec(tc.ffmpeg, ['-y', '-i', src, '-f', 's16le', '-ar', '24000', '-ac', '1', pcm], { stdio: 'ignore', timeout: 15_000, windowsHide: true });
		if (tc.silk.kind === 'pilk') {
			await runExec(tc.silk.cmd, ['-c', 'import sys, pilk; pilk.encode(sys.argv[1], sys.argv[2], pcm_rate=24000, tencent=True)', pcm, silk], { stdio: 'ignore', timeout: 15_000, windowsHide: true });
		} else {
			await runExec(tc.silk.cmd, [pcm, silk, '-tencent'], { stdio: 'ignore', timeout: 15_000, windowsHide: true });
		}
		if (!existsSync(silk)) return { ok: false, reason: 'SILK 转码未生成输出文件，已降级为文字发送' };
		return { ok: true, bytes: readFileSync(silk) };
	} catch (error) {
		return { ok: false, reason: `SILK 转码失败（${String(error instanceof Error ? error.message : error).slice(0, 60)}），已降级为文字发送` };
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}
