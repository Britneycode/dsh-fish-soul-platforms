# 平台插件开发指南（`platform-bridge.v1`）

本指南面向希望为 [鱼（dsh-fish-soul）](https://github.com/Britneycode/dsh-fish-soul) 接入新聊天平台（如 Telegram、Discord、飞书、钉钉等）的开发者。

所有字段名均以鱼主仓库以下源码为准：
- `lib/ext-platform-bridge.js`（注册表、生命周期、状态视图）
- `lib/ext-platform-gateway.js`（入站 `onExtMessage` 与出站 `sendExtReply`）
- `lib/client.platform-catalog.js`（设置页「已安装的平台插件」渲染）
- 本仓库 `scripts/check-registry.mjs`（目录清单校验）

完整生产参考实现见 [`plugins/qq-official-bot/`](../plugins/qq-official-bot/)。

---

## 1. 先分清两种插件类型

| `registry.json` 的 `kind` | 用途 | 接入方式 | 代表样例 |
| --- | --- | --- | --- |
| `fish-platform` | **聊天平台通道插件**：把消息收发接进鱼的人格、按人记忆、群聊与主动开口闭环 | 注册到 `Symbol.for('dsh-fish-soul.platform-bridge.v1')` | `plugins/qq-official-bot/` |
| `dsh-tool` | **DSH 模型工具插件**：只给模型提供一个可调用工具，不收发平台消息 | 注册到宿主 DSH 工具服务 | `plugins/tieba-public-read/` |

> **注意**：`prototypes/legacy/mock/` 和 `prototypes/legacy/tieba-offline/` 使用的是早期离线原型接口（`apiVersion = 1` + `createPlugin()`），**无法**接入当前版本的鱼；开发新平台请以本文档与 `plugins/qq-official-bot/` 为准。

---

## 2. 目录结构与 DSH 打包要求

一个可发布到 npm 并被 DSH 加载的平台插件最小目录：

```text
my-platform/
├── package.json
├── cordis.patch.yml
├── index.mjs
└── README.md
```

### `package.json`

```json
{
  "name": "dsh-fish-my-platform",
  "version": "0.1.0",
  "description": "My Platform 可选平台插件，适用于 dsh-fish-soul（鱼）",
  "type": "module",
  "main": "./index.mjs",
  "files": [
    "index.mjs",
    "cordis.patch.yml",
    "README.md"
  ],
  "license": "MIT",
  "publishConfig": {
    "access": "public"
  },
  "engines": {
    "node": ">=22.5.0"
  },
  "dsh": {
    "bundle": {
      "patch": "./cordis.patch.yml"
    }
  }
}
```

- 必备字段：`"type": "module"`、`"main": "./index.mjs"`、`"files"`、`"dsh": { "bundle": { "patch": "./cordis.patch.yml" } }`。
- 发布到 npm 并希望加入鱼的目录一键安装时，**不要**设置 `"private": true`，`"version"` 必须是精确 semver（如 `0.1.0`、`1.2.3-rc.1`），并建议加上 `"publishConfig": { "access": "public" }`。

### `cordis.patch.yml`

```yaml
- insert:
    - id: fish-my-platform
      name: 'dsh-fish-my-platform'
```

---

## 3. 乱序安全的桥接注册（`platform-bridge.v1`）

外部平台插件与 `dsh-fish-soul` 是两个独立的 DSH 插件，启动顺序不确定。不要依赖自定义 Cordis `inject` 名称，改用两个全局 Symbol：

- `Symbol.for('dsh-fish-soul.platform-bridge.v1')`：宿主已启动时直接调用 `bridge.registerChannel(adapter)`，返回卸载函数 `dispose`。
- `Symbol.for('dsh-fish-soul.platform-bridge.pending.v1')`：宿主尚未启动时把 `{ adapter, onRegistered: (fn) => { dispose = fn; } }` 推入数组；宿主启动调用 `getGlobalExtPlatformBridge()` 时会自动逐项补接并回调 `onRegistered(dispose)`。

在 DSH `apply(ctx)` 中用 `ctx?.effect?.(() => () => { dispose?.(); }, ...)` 确保插件卸载或热重载时清理待接入队列并调用 `detachBridge()`。

统一通道 ID 格式由宿主生成和解析：

```text
ext:<platform>:<private|group>:<targetId>
```

- `<platform>` 必须匹配 `/^[a-z0-9][a-z0-9_-]{0,31}$/`。
- `<targetId>` 必须匹配 `/^[^\x00-\x1f\x7f\s]{1,128}$/`。

---

## 4. Adapter 契约参考

### 必选成员

| 成员 | 类型 / 签名 | 说明 |
| --- | --- | --- |
| `id` | `string` | 平台唯一标识，匹配 `/^[a-z0-9][a-z0-9_-]{0,31}$/` |
| `name` | `string` | 非空展示名（设置页卡片标题） |
| `status()` | `() => { connected: boolean, lastError?: string, voiceToolchain?: string }` | 连接状态；`connected !== true` 时出站会直接失败并提示未连接，绝不回落到 SnowLuma |
| `send(envelope)` | `async (envelope) => { ok: boolean, error?: string, degradedText?: boolean, degradeReason?: string }` | 出站发送方法，详见第 5 节 |

### 可选成员（零前端代码自动生成设置页）

已安装的平台插件会在鱼的设置页「平台 → `<plugin.name>`」（子页签 ID 为 `ext-<id>`）拥有独立通道页并渲染配置表单；「平台 → 插件目录 → 已安装的平台插件」只展示状态、「打开设置」跳转与「最近收到过的 ID」快捷操作（不再重复渲染表单）。前端视觉令牌、控件契约和自定义页面规范见主仓库的 [平台插件前端 UI 设计与接入指南](https://github.com/Britneycode/dsh-fish-soul/blob/main/docs/ui-design-guide.md)。

| 成员 | 类型 / 签名 | 说明 |
| --- | --- | --- |
| `capabilities` | `string[]` | 如 `['private-read', 'send']` |
| `configFields` | `Array<ConfigField>` | 声明式表单字段数组，支持 `type: 'boolean' \| 'text' \| 'secret' \| 'lines'`；字段支持 `key`、`label`、`hint?`、`placeholder?`、`hasKey?`（`boolean` 渲染为统一 `ui.Switch`，保存体恒为 `true`/`false`，禁原生 `input[type=checkbox]`；`secret` 读 `configView.hasSecret` 等布尔标志，留空时不会出现在保存体里以免冲掉原密钥；仅当声明了 `key: 'enabled'` 或 `getConfigView()` 自带 `enabled` 时，第一行才渲染「`<name>` 接入」即时开关） |
| `getConfigView()` | `() => object` | 返回当前配置视图。**密钥字段必须脱敏**，改用 `hasSecret: true/false` 等布尔标志回显 |
| `saveConfig(patch)` | `async (patch) => { ok: boolean, error?: string }` | 保存设置页提交的配置并按需重连 |
| `getRecentPeers()` | `() => Array<{ chatType: 'private' \| 'group', id: string, preview?: string }>` | 最近收到过的用户/群 ID 列表；目录页已安装卡片会自动渲染「设为主人」「加入白名单」按钮 |
| `quickActions` | `Array<object>` | 可选快捷动作元数据（透传给状态视图） |
| `runAction(action, payload)` | `async (action, payload) => { ok: boolean, message?: string, error?: string }` | 内置 UI 会调用的 `action`：`reconnect`、`set_master`（`{ id }`）、`allow_user`（`{ id }`）、`allow_group`（`{ id }`） |
| `attachBridge(api)` | `(api) => void` | 宿主挂载时传入 `api` 对象（详见第 5 节） |
| `detachBridge()` | `() => void` | 宿主或本插件卸载时调用 |
| `maxReplySegments` | `number` | 单轮回复最大段落/条数（默认沿用 `QQ_MAX_PARAGRAPHS`）；超出时宿主会自动折叠段落 |
| `masterChannelId()` | `() => string` | 返回当前主人的 `ext:<platform>:private:<id>` 通道 ID（用于主动开口） |
| `isMasterChannel(channelId)` | `(channelId) => boolean` | 判断该私聊通道是否为配置的主人 |
| `proactiveAllowed(channelId)` | `(channelId) => boolean` | 是否允许对该通道主动开口（默认应返回 `false`） |

`status()` 返回非空 `lastError` 时，通道页会自动渲染「连接提示」行；返回非空 `voiceToolchain` 时，会自动渲染「语音工具链」行。

---

## 5. 宿主 `api`、入站与出站数据结构

### `attachBridge(api)` 传入的 `api`

| 成员 | 说明 |
| --- | --- |
| `platformId` | 当前插件的 `id` |
| `onMessage(rawMsg)` | 投递一条入站消息给鱼；返回 `Promise<boolean>` |
| `log(level, message)` | 写入鱼的诊断日志 |
| `dataDir()` | 返回鱼的数据目录路径 |
| `transcribeVoice(input)` | 可选：调用鱼已配置的 STT 把音频转文字 |
| `synthesizeVoice(text)` | 可选：调用鱼已配置的 TTS 生成音频 |
| `getVoiceConfig()` | 可选：读取鱼当前的语音配置 |

### 入站 `api.onMessage(rawMsg)`

```js
await api.onMessage({
  chatType: 'private',       // 'private' | 'group'
  externalUserId: 'user-1',  // 必选：发送者平台唯一 ID
  externalGroupId: '',       // chatType === 'group' 时必选
  displayName: 'Alice',      // 可选：仅用于展示，严禁用来判断身份
  messageId: 'msg-123',      // 可选：用于宿主去重（channelId#messageId）
  timeMs: Date.now(),        // 可选：用于过期消息判断（超过回复窗口仅记不回）
  mentioned: true,           // 群聊是否 @机器人；私聊宿主固定视为 true
  replyId: null,             // 可选：引用消息 ID
  text: '你好',              // 文本内容（无文本且无图片会被忽略）
  images: [],                // 可选：图片附件列表
  links: [],                 // 可选：链接列表
  records: [],               // 可选：语音附件，元素支持 { audioBytes?: Buffer, url?: string }
  isMaster: false,           // 必须由适配器根据配置的主人 ID 严格比对得出
  linkQqUin: '',             // 可选：显式绑定已有 QQ 号以合并人物记忆
  replyContext: null,        // 可选：原样透传给后续 send() 的上下文（如被动 msg_id）
  replyWindowMinutes: 60,    // 可选：覆盖回复过期窗口
  batchMs: 3000,             // 可选：合并连发消息的防抖时间
  batchMaxWaitMs: 8000       // 可选：合并等待上限
});
```

> 宿主会自动通过 `person_identity` 表隔离外部联系人；设置 `isMaster: true` 会绑定到 `user:master`，填写 `linkQqUin` 会合并对应 QQ 号的记忆。

### 出站 `send(envelope)`

宿主调用：

```js
await adapter.send({
  channelId: 'ext:my-platform:private:user-1',
  chatType: 'private', // 'private' | 'group'
  targetId: 'user-1',
  items: [
    { text: '普通文本段落' },
    { text: '', voiceBytes: Buffer.from('...'), voiceText: '语音对应文字' },
    { imageBytes: Buffer.from('...'), text: '' }
  ],
  replyContext: { /* 来自入站 rawMsg.replyContext，可能为 null */ },
  proactive: false // true 表示主动开口
});
```

返回值：
- 成功：`{ ok: true }`。
- 语音转码失败并已降级为发送文字：`{ ok: true, degradedText: true, degradeReason: '具体原因' }`。鱼会保留自动语音配额并把原因记入最近动态。
- 失败：`{ ok: false, error: '可读错误信息' }`。

---

## 6. 最小可复制骨架（`index.mjs`）

```js
// Minimal platform-bridge.v1 skeleton (replace transport calls with your platform SDK/API).
const BRIDGE_SYMBOL = Symbol.for('dsh-fish-soul.platform-bridge.v1');
const PENDING_SYMBOL = Symbol.for('dsh-fish-soul.platform-bridge.pending.v1');

export const CONFIG_FIELDS = [
  { key: 'enabled', label: '启用示例平台', type: 'boolean', hint: '默认关闭' },
  { key: 'apiToken', label: 'API Token', type: 'secret', hasKey: 'hasSecret', hint: '留空保持不变' },
  { key: 'masterId', label: '主人 ID', type: 'text', hint: '从最近收到过的 ID 一键设置' },
  { key: 'allowList', label: '私聊白名单', type: 'lines', hint: '每行一个外部用户 ID' }
];

export function createMyPlatformAdapter(initialConfig = {}) {
  let bridge = null;
  let cfg = { enabled: false, apiToken: '', masterId: '', allowList: [], ...initialConfig };
  const recentPeers = [];

  const rememberPeer = (chatType, id, preview) => {
    const idx = recentPeers.findIndex((p) => p.chatType === chatType && p.id === id);
    if (idx >= 0) recentPeers.splice(idx, 1);
    recentPeers.unshift({ chatType, id, preview: String(preview ?? '').slice(0, 40) });
    if (recentPeers.length > 30) recentPeers.length = 30;
  };

  const adapter = {
    id: 'my-platform',
    name: '示例平台',
    capabilities: ['private-read', 'send'],
    configFields: CONFIG_FIELDS,
    maxReplySegments: 4,
    status: () => ({ connected: cfg.enabled && cfg.apiToken !== '' }),
    getConfigView: () => ({
      enabled: cfg.enabled,
      hasSecret: cfg.apiToken !== '',
      masterId: cfg.masterId,
      allowList: cfg.allowList
    }),
    getRecentPeers: () => recentPeers.slice(),
    async saveConfig(patch = {}) {
      if (typeof patch.enabled === 'boolean') cfg.enabled = patch.enabled;
      if (typeof patch.apiToken === 'string' && patch.apiToken.trim() !== '') cfg.apiToken = patch.apiToken.trim();
      if (typeof patch.masterId === 'string') cfg.masterId = patch.masterId.trim();
      if (Array.isArray(patch.allowList)) cfg.allowList = [...new Set(patch.allowList.map((x) => String(x ?? '').trim()).filter(Boolean))];
      return { ok: true };
    },
    async runAction(action, payload = {}) {
      const id = String(payload.id ?? '').trim();
      if (action === 'reconnect') return { ok: true, message: '已触发重连' };
      if (action === 'set_master' && id) { cfg.masterId = id; return { ok: true, message: '已设为主人' }; }
      if (action === 'allow_user' && id && !cfg.allowList.includes(id)) {
        cfg.allowList.push(id);
        return { ok: true, message: '已加入白名单' };
      }
      return { ok: false, error: `不支持的操作：${action}` };
    },
    masterChannelId: () => (cfg.masterId ? `ext:my-platform:private:${cfg.masterId}` : ''),
    isMasterChannel: (ch) => Boolean(cfg.masterId) && ch === `ext:my-platform:private:${cfg.masterId}`,
    proactiveAllowed: () => false,
    attachBridge(api) { bridge = api; },
    detachBridge() { bridge = null; },
    // Call this from your webhook/WebSocket/poller listener:
    async handleInbound({ userId, displayName, messageId, text, replyContext }) {
      if (!cfg.enabled || !bridge) return false;
      rememberPeer('private', userId, text);
      const isMaster = cfg.masterId !== '' && userId === cfg.masterId;
      if (!isMaster && !cfg.allowList.includes(userId)) return false;
      return await bridge.onMessage({
        chatType: 'private',
        externalUserId: userId,
        displayName,
        messageId,
        text,
        isMaster,
        replyContext
      });
    },
    async send({ targetId, items }) {
      if (!cfg.enabled || !cfg.apiToken) return { ok: false, error: '平台未启用或缺少 Token' };
      for (const item of items ?? []) {
        if (item?.text) {
          // TODO: call your platform's send-message HTTP/WS API here.
          // Do NOT log raw private message text (SECURITY.md).
          bridge?.log?.('info', `[my-platform] send to ${targetId} (${String(item.text).length} chars)`);
        }
      }
      return { ok: true };
    }
  };
  return adapter;
}

export const name = 'fish-my-platform';
export const inject = [];

export function apply(ctx, config = {}) {
  const adapter = createMyPlatformAdapter(config);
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
  ctx?.effect?.(() => () => { dispose?.(); }, 'fish-my-platform: unregister');
}
```

---

## 7. 本地调试、离线测试与上架一键安装

### 本地联调

- 推荐使用独立的 `web` profile 挂软链调试：
  ```sh
  dsh plugin --profile web add link:/绝对路径/dsh-fish-my-platform
  ```
- 官方 DSH 桌面端运行期间拒绝 `dsh plugin --profile desktop`；如需在桌面端调试本地包，必须完全退出桌面端后再改 profile。

### 离线测试清单

至少在离线测试（不依赖真实账号或网络）中覆盖：
1. `pending.v1` 早于宿主加载与 `platform-bridge.v1` 已存在两种注册顺序，以及卸载清理。
2. 默认拒绝（fail-closed）：未启用或不在主人/白名单内的消息必须丢弃。
3. 密钥脱敏：`getConfigView()` 不返回明文凭据；`saveConfig({ apiToken: '' })` 保留原密钥。
4. `send()` 对文本、图片、语音及降级返回值的处理。

### 发 npm 并提交目录 PR（支持一键安装）

1. 在插件目录检查打包内容（确认无测试垃圾、密钥或多余文件）：
   ```sh
   npm pack --dry-run
   ```
2. 发布到 npm（首次需本机 `npm login`；后续可绑定 GitHub OIDC Trusted Publishing 自动发版）：
   ```sh
   npm publish --access public
   ```
3. 按 [`CONTRIBUTING.md`](../CONTRIBUTING.md) 向本仓库 [`registry.json`](../registry.json) 提交 PR，并附加精确的 `install` 字段：
   ```json
   "install": { "npm": "dsh-fish-my-platform", "version": "0.1.0" }
   ```
   - 同时支持本仓库 `source.type: "local"` 与第三方独立仓库 `source.type: "github"`（需 40 位小写 commit SHA）。
   - `version` 必须是精确 semver，不允许 `^`、`~`、`*` 或 `latest`，且 `npm` 不能为 `dsh-fish-soul`。
4. 提交前运行 `node scripts/check-registry.mjs` 确认格式通过；鱼的「平台 → 插件目录」在用户确认风险后即可通过宿主 `pluginManager` 一键安装、更新与卸载。

---

## 8. 安全与隐私底线

- **默认关闭、fail-closed**：新安装插件不得自动连接真实账号或放行全部陌生用户。
- **不以昵称判身份**：`isMaster` 和白名单只能使用平台稳定唯一 ID。
- **凭据安全**：配置文件建议原子写入并设权限 `0600`；`getConfigView()`、日志和报错信息不得回显密钥或 Cookie。
- **主动消息默认关**：`proactiveAllowed()` 默认返回 `false`，避免误触平台限额或骚扰用户。
- **无沙箱声明**：在 README 中如实告知用户插件与 DSH/鱼同进程运行、无安全沙箱。
- **附件严禁裸 `fetch`**：入站图片或音频 URL 只能以 `{ url }` 交给宿主 `ext-platform-gateway` 的 `safeDownload`（SSRF 与字节上限防护）；插件内禁止直接 `fetch(url)` 并 `arrayBuffer()`。
- **禁止通过 Web 配置透传任意可执行文件路径**：调用外部工具（如 `ffmpeg`）须使用异步 `execFile`、绝对路径 + 常规文件校验 + 文件名白名单，禁止把未校验路径直传 `execFileSync`。
- **先发包、后上架 `registry.json#install`**：首次发布须完成 npm 上架与四环对齐（`gitHead === HEAD`、tag、Release）后再合入 `install` 字段，禁止提前暴露 404 安装项。
