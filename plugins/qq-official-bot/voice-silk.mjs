// Optional external ffmpeg + SILK v3 encoder wrapper (Strategy A: zero npm deps, graceful text fallback).
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

function canRun(cmd, args = ['-version']) {
	if (!cmd) return false;
	try {
		execFileSync(cmd, args, { stdio: 'ignore', timeout: 3000 });
		return true;
	} catch {
		return false;
	}
}

export function probeVoiceToolchain({ ffmpegPath = '', silkEncoderPath = '' } = {}) {
	let ffmpeg = null;
	const ffCand = String(ffmpegPath ?? '').trim();
	if (ffCand && existsSync(ffCand)) ffmpeg = ffCand;
	else if (canRun('ffmpeg', ['-version'])) ffmpeg = 'ffmpeg';

	let silk = null;
	const silkCand = String(silkEncoderPath ?? '').trim();
	if (silkCand && existsSync(silkCand)) silk = { kind: 'bin', cmd: silkCand };
	else if (canRun('silk_v3_encoder', ['-h'])) silk = { kind: 'bin', cmd: 'silk_v3_encoder' };
	else if (canRun('python3', ['-c', 'import pilk'])) silk = { kind: 'pilk', cmd: 'python3' };
	else if (canRun('python', ['-c', 'import pilk'])) silk = { kind: 'pilk', cmd: 'python' };

	const label = ffmpeg && silk
		? `已就绪（ffmpeg + ${silk.kind === 'pilk' ? 'python pilk' : silk.cmd}）`
		: !ffmpeg
			? '缺少 ffmpeg（出站语音将降级为文字）'
			: '缺少 SILK 编码器（需 silk_v3_encoder 或 python pilk，出站语音将降级为文字）';
	return { ffmpeg, silk, ready: Boolean(ffmpeg && silk), label };
}

/** Optional inbound audio -> WAV conversion for STT; returns original bytes if ffmpeg is unavailable. */
export function inboundToWav(bytes, { toolchain, ext = '' } = {}) {
	const tc = toolchain ?? probeVoiceToolchain();
	if (!Buffer.isBuffer(bytes) || bytes.length === 0) return { bytes: Buffer.alloc(0), converted: false };
	if (!tc.ffmpeg) return { bytes, converted: false };
	const dir = mkdtempSync(join(tmpdir(), 'qqbot-in-'));
	try {
		const src = join(dir, `in${ext || '.silk'}`);
		const dst = join(dir, 'out.wav');
		writeFileSync(src, bytes);
		execFileSync(tc.ffmpeg, ['-y', '-i', src, '-ar', '16000', '-ac', '1', dst], { stdio: 'ignore', timeout: 15_000 });
		return { bytes: readFileSync(dst), converted: true };
	} catch {
		return { bytes, converted: false };
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

/** Encode arbitrary TTS audio bytes into Tencent SILK v3 via ffmpeg + external encoder. */
export function encodeToSilk(bytes, { toolchain, runExec = execFileSync } = {}) {
	const tc = toolchain ?? probeVoiceToolchain();
	if (!Buffer.isBuffer(bytes) || bytes.length === 0) return { ok: false, reason: '语音数据为空' };
	if (!tc.ffmpeg) return { ok: false, reason: '缺少 ffmpeg，已降级为文字发送' };
	if (!tc.silk) return { ok: false, reason: '缺少 SILK 编码器（请安装 silk_v3_encoder 或 python pilk），已降级为文字发送' };
	const dir = mkdtempSync(join(tmpdir(), 'qqbot-out-'));
	try {
		const src = join(dir, 'tts.audio');
		const pcm = join(dir, 'tts.pcm');
		const silk = join(dir, 'tts.silk');
		writeFileSync(src, bytes);
		runExec(tc.ffmpeg, ['-y', '-i', src, '-f', 's16le', '-ar', '24000', '-ac', '1', pcm], { stdio: 'ignore', timeout: 15_000 });
		if (tc.silk.kind === 'pilk') {
			runExec(tc.silk.cmd, ['-c', 'import sys, pilk; pilk.encode(sys.argv[1], sys.argv[2], pcm_rate=24000, tencent=True)', pcm, silk], { stdio: 'ignore', timeout: 15_000 });
		} else {
			runExec(tc.silk.cmd, [pcm, silk, '-tencent'], { stdio: 'ignore', timeout: 15_000 });
		}
		if (!existsSync(silk)) return { ok: false, reason: 'SILK 转码未生成输出文件，已降级为文字发送' };
		return { ok: true, bytes: readFileSync(silk) };
	} catch (error) {
		return { ok: false, reason: `SILK 转码失败（${String(error instanceof Error ? error.message : error).slice(0, 60)}），已降级为文字发送` };
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}
