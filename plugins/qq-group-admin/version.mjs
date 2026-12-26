// version.mjs —— semver 比较，自鱼本体 lib/update-check.js 平移（公告判断要用）。

/** "v1.2.3-rc.1" → { nums:[1,2,3], pre:['rc',1] }；看不懂返回 null。 */
function parse(v) {
	const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/.exec(String(v ?? '').trim());
	if (!m) return null;
	return { nums: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ? m[4].split('.').map((x) => (/^\d+$/.test(x) ? Number(x) : x)) : [] };
}

/** semver 比较：a > b 返回 1，相等 0，小于 -1；看不懂的当作 0。 */
export function compareVersions(a, b) {
	const x = parse(a); const y = parse(b);
	if (x === null || y === null) return 0;
	for (let i = 0; i < 3; i++) if (x.nums[i] !== y.nums[i]) return x.nums[i] > y.nums[i] ? 1 : -1;
	// 正式版 > 预发布版
	if (x.pre.length === 0 || y.pre.length === 0) return x.pre.length === y.pre.length ? 0 : x.pre.length === 0 ? 1 : -1;
	for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
		const p = x.pre[i]; const q = y.pre[i];
		if (p === undefined) return -1;
		if (q === undefined) return 1;
		if (p === q) continue;
		if (typeof p === 'number' && typeof q === 'number') return p > q ? 1 : -1;
		if (typeof p === 'number') return -1;
		if (typeof q === 'number') return 1;
		return p > q ? 1 : -1;
	}
	return 0;
}
