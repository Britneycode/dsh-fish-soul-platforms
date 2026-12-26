# QQ 群管理平台插件（实验版）

为 [鱼（dsh-fish-soul）](https://github.com/Britneycode/dsh-fish-soul) 提供的**独立可选平台插件**：发版公告 + 入群申请。它取代鱼本体旧的「群管理」功能（本体已删除该功能，不再保留配置与代码）。

- **发版公告**：盯 npm 上 `dsh-fish-soul` 的最新版，出现高于已公告的版本时，取该版本 tag 的 CHANGELOG 段（取不到退 GitHub Release 正文）发到指定群；每个版本只发一次。
- **入群申请**：OneBot `request`（group）事件直处理 + `get_group_system_msg` 轮询兜底；自动同意，或（关掉自动同意时）私聊主人拍板。

平台桥接（`platform-bridge.v1`）没有 QQ 事件/动作 API，所以本插件自己起一个到 SnowLuma 的 OneBot 正向 WS 客户端，只处理入群申请与主人拍板命令，其余事件一律忽略、绝不转发给鱼。本插件在桥接上注册为通道 `qq-group-admin`，但**永不主动往桥接投递消息**；`send()` 仅作兜底文本发送。

## 安装与配置

需要 Node.js 22.5+，以及已在运行的 SnowLuma（OneBot 11 正向 WS）。

1. 在鱼的设置页「平台 → 插件目录」安装「QQ 群管理」（或在 DSH 中执行 `dsh plugin add dsh-fish-qq-group-admin@0.1.0`），安装后**重启 DSH** 生效。
2. 打开设置页「已安装的平台插件 → QQ 群管理」，按下表填写后保存（保存即按新配置重连）：
   - `enabled` 启用 QQ 群管理（默认关；关或没填群号时什么都不干）
   - `groupId` 群号（公告发这里、入群申请也管这里）
   - `announce` 发版公告（默认开）
   - `autoApprove` 入群申请自动同意（默认开；关 = 主人手动拍板）
   - `approveReason` / `rejectReason` 同意/拒绝时带上的理由（可选）
   - `releasePollMinutes` 查新版本间隔分钟数（1-1440，默认 5）
   - `requestPollSeconds` 查入群申请间隔秒数（15-3600，默认 60）
   - `wsUrl` SnowLuma OneBot WS 地址（默认 `ws://127.0.0.1:3001`）
   - `accessToken` SnowLuma 访问令牌（与鱼本体 QQ 连接填同一个；面板里只回「已保存」，留空保存保持原值）
   - `masterQq` 主人 QQ（拍板通知与命令发送者核验用；不填则手动拍板模式不可用，只记日志）
3. 手动拍板模式下，主人私聊机器人发 `/鱼 同意` 或 `/鱼 拒绝` 即可处理最近一条待审申请，插件会私聊回执。

配置文件与状态（已公告版本、待拍板申请、已处理 flag、已入群成员）保存在鱼数据目录的
`qq-group-admin-config.json` / `qq-group-admin-state.json`（原子写、权限 `0600`）；配置视图永不回显令牌明文。

## 已知小瑕疵

装了本插件后，鱼本体仍会把主人的 `/鱼 同意`、`/鱼 拒绝` 当普通聊天消息回一句（本体网关只认暂停/继续/新会话等命令，同意/拒绝已随群管理一并删除）。拍板本身由本插件完成并私聊回执，那句本体回话可忽略。

## 隐私与安全边界

- 插件与 DSH/鱼同进程运行，拥有相同权限；**不是沙箱**。
- 默认关闭、fail-closed：没开启或没填群号时不连 SnowLuma、不发任何消息。
- 只有发送者 QQ 与配置的 `masterQq` 严格相等时，`/鱼 同意|拒绝` 才会被当成拍板命令；其余私聊一律忽略。
- 定时器全部 `unref`，插件卸载/停用时清理 WS 连接与定时器。

## 测试

在 `dsh-fish-soul-platforms` 根目录运行 `npm test`，其中包含 `test/qq-group-admin.mjs` 离线测试（纯函数、公告去重、入群申请自动/手动、轮询兜底、配置脱敏、桥接两种注册顺序与卸载清理）。
