# QQ 官方机器人（QQ 开放平台）平台插件（实验版）

这是为 [鱼（dsh-fish-soul）](https://github.com/Britneycode/dsh-fish-soul) 提供的**独立可选平台插件**，默认不随主插件安装或下载，也不替代现有的 SnowLuma / OneBot 11 通道。

## 能力与限制

- **连接协议**：仅使用 QQ 开放平台 WebSocket Gateway（`intents: 1 << 25` `GROUP_AND_C2C_EVENT`），零 npm 运行时依赖，无需公网域名与 Webhook。
- **消息类型**：
  - 支持单聊 `C2C_MESSAGE_CREATE`、群聊 `@机器人` `GROUP_AT_MESSAGE_CREATE`。
  - 支持图片收发（出站通过 `/files` `file_data` base64 上传 + `msg_type: 7`，无需公网图床）。
  - 支持语音收发（策略 A）：入站可选用本机 `ffmpeg` 转 WAV 后交给鱼的 STT；出站语音需要本机 `ffmpeg` 与 `silk_v3_encoder`（或 Python `pilk`），缺失或转码失败时自动降级为文字并记入动态提示。
  - 支持可选主动开口开关 `proactive`（默认关闭）；开启后仅允许向 `masterOpenId` 发送无 `msg_id` 主动消息，受 QQ 官方月度主动消息配额限制。
- **身份与平台限制**：
  - 官方 API 不提供真实 QQ 号，仅提供 `user_openid` / `group_openid`。
  - 插件通过鱼的 `person_identity` 表支持设置 `masterOpenId` 绑定主人，或填写 `openid=QQ号` 关联已有好友记忆。
  - 群内官方平台仅推送 `@机器人` 的消息，因此无群插话、接着听、历史回拉、好友列表、戳一戳或群审批能力。
  - 单条被动 `msg_id` 有效期为 60 分钟，最多连续回复 4 次（`msg_seq: 1..4`），本插件已自动限制 `maxReplySegments: 4`。

## 安装与配置

需要 Node.js 22.5+ 以及包含外置平台桥接（`Symbol.for('dsh-fish-soul.platform-bridge.v1')`）版本的 `dsh-fish-soul`。

- **DSH 桌面端（推荐）**：打开鱼的设置页「平台 → 插件目录」，找到「QQ 官方机器人」点击「安装」（确认后由宿主 `pluginManager` 从 npm 安装 `dsh-fish-qq-official-bot@0.1.0`）；也可在 DSH 自身的「设置 → 插件」中直接输入 `dsh-fish-qq-official-bot@0.1.0` 安装。
- **DSH Web / CLI**：

```sh
dsh plugin --profile web add dsh-fish-qq-official-bot@0.1.0
```

- **本地源码调试**：官方桌面端运行期间拒绝 `dsh plugin --profile desktop`；如需挂本地源码目录，请使用独立的 `web` profile（`dsh plugin --profile web add link:/绝对路径/dsh-fish-soul-platforms/plugins/qq-official-bot`），或在完全退出桌面端后再修改 desktop profile。

1. 前往 QQ 开放平台创建机器人，获取 `AppID` 与 `ClientSecret`（如后台启用 IP 白名单，需填入本机公网出口 IP）。
2. 启动 DSH，打开鱼的设置页「平台 → 插件目录」，在「已安装的平台插件 → QQ 官方机器人」中填写 `AppID`、`ClientSecret` 并开启开关后保存。
3. 首次给机器人发一条私聊或在群里 `@` 它，在「最近收到过的 ID」中一键点击「设为主人」或「加入白名单」。
4. 配置文件默认保存在 `$DSH_HOME/fish-soul/qqbot-config.json`（权限 `0600`），接口回显始终脱敏 `clientSecret`。

## 可选：出站语音 SILK 转码工具

默认不安装任何第三方依赖。如需出站真语音，请在本机自行准备 `ffmpeg` 以及以下任一编码器：
- `silk_v3_encoder`（放进 PATH 或在设置页填绝对路径），或
- Python 包 `pilk`（确保 `python3 -c "import pilk"` 可用）。

## 隐私与安全边界

- 插件与 DSH/鱼同进程运行，拥有相同权限；不是沙箱。
- 私聊与群聊默认拒绝，仅放行 `masterOpenId` 及白名单中的 ID；`allUsers` / `allGroups` 默认关闭。
- `proactive` 默认关闭，避免误消耗官方主动消息配额。

## 测试与验证状态

在 `dsh-fish-soul-platforms` 根目录运行 `npm test` 执行离线单元测试（覆盖 token 刷新、WS 握手/心跳/重连、白名单、被动回复窗口、图片上传、SILK 降级、主动配额报错与桥接契约）。

当前为实验版：尚未在真实 QQ 开放平台生产 AppID/ClientSecret、真实 DSH 桌面端 UI 或手机 QQ SILK 播放环境下完成联调。
