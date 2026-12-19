# 贴吧私信离线验证样例

**仅用于本地模拟，不是可用的真实贴吧插件。** 本原型不连接贴吧、不读取或接收账号凭据、不使用 aiotieba，也不直接进入鱼的网关。可由 [贴吧离线模拟插件](../../plugins/tieba-offline/README.md) 包装，使用构造数据验证鱼的实验接口；不会自动启用，也不会发送真实消息。

## 测试

需要 Node.js 22+ 和 Python 3。无需额外安装依赖：

```sh
node prototypes/tieba/test.mjs
```

Node 样例启动一个仅支持虚构操作的 Python 假进程，以标准输入输出交换 JSON 行。测试覆盖空白名单、私聊/账号/用户/会话校验、历史消息拒绝、同会话重复消息、不同会话的同 ID、消费者失败后重新投递、目标授权、模拟发送失败与不确定结果，以及进程重启后的状态重置。

## 限制和接入前条件

- 所有数据都是构造的假数据；`live` 只是样例输入字段，**不能证明真实消息是新消息**。需要验证真实平台的消息类型、自身账号、会话、时间和重连游标来源；不允许用猜测的字段决定回复目标。
- 去重与已观察目标只在内存中保存，重启后丢失且有数量上限；断线补偿、持久化去重、启动基线和跨重启防历史重放尚未实现。样例不承诺消息恰好一次送达。
- 假发送成功只代表假进程收到请求；子进程发送后退出时返回“结果未知”，不自动重发。真实平台的交付状态和幂等能力尚未验证。
- 回调失败或返回拒绝时仅允许下次重新投递，尚无可观察错误或排队机制。停止时不再等待未完成的消费回调，但不能撤销回调已开始的操作；进程通信的队列上限、回调取消、异常隔离、凭据传递及安全配置未完成。
- 还没有真实贴吧私信适配器、平台市场或设置界面。公开只读工具见 [贴吧公开内容只读工具](../../plugins/tieba-public-read/README.md)，它不是私信适配器。模拟插件只能使用鱼的实验性模拟身份，不能用于生产。

## 后续验证与参考

1. 按独立进程接口验证 aiotieba 当前版本的私信通知、消息组读取、发送结果及其公开 API 边界；2023 年示例使用内部接口，不能直接假定当前版本兼容。
2. 获得授权后，用测试账号验证实时收发、离线重连、重复通知、失败与限流。不要把账号凭据提交或放进日志。
3. 确认可行后，再单独设计鱼的网关授权、身份与记忆隔离及重启恢复，补充真实接线测试。

参考资料：
- aiotieba 客户端文档：<https://aiotieba.cc/ref/client/>
- aiotieba 历史私信示例：<https://github.com/lumina37/aiotieba/issues/97>
- FluxTie v1.4.0 私信与离线同步说明：<https://github.com/makise2060/FluxTie/releases/tag/v1.4.0>
- BungleCat 的跨语言接口设计思路；不复制其代码：<https://github.com/adk23333/BungleCat>、<https://github.com/adk23333/BungleCat/blob/main/LICENSE>

## aiotieba 4.9.0 离线接口检查

在隔离的 Python 3.13 环境安装 `aiotieba==4.9.0` 后，可运行：

```sh
python prototypes/tieba/check-aiotieba.py
```

该检查禁止 socket 连接，不提供凭据，只检查导入、无账号的初始化与关闭、公开方法是否存在，以及旧示例使用的内部字段是否变化。`send_msg` 和 `get_group_msg` 存在；旧示例使用的 `_ws_core` 已不存在，当前客户端使用 `_ws_cores`。这不等于已找到稳定的公开私信接收接口，也不证明真实收发或断线恢复可用。

安全注意：4.9.0 的私信 WebSocket 源码使用 `ws://`，并非 TLS 传输；不能仅凭这一点断言消息内容明文，但使用真实账号前必须评估传输与凭据风险。不要将测试凭据提供给聊天记录。

版本固定参考：<https://github.com/lumina37/aiotieba/blob/v4.9.0/src/aiotieba/client.py>、<https://github.com/lumina37/aiotieba/blob/v4.9.0/src/aiotieba/core/websocket/core.py>。

## 私信接收与传输调研

- aiotieba 4.9.0 对外提供发送和消息组读取方法；旧版示例依赖内部 `_ws_core.callbacks`，该字段在本版已变化。当前文档未找到稳定的公开私信推送订阅接口，不能据此判定私信接收不可实现。参考：<https://github.com/lumina37/aiotieba/issues/97>、<https://aiotieba.cc/ref/client/>。
- AioTieba4DotNet 提供消息组读取和推送解析接口，但其文档明确说明调用方自行提供推送负载；解析函数不是后台订阅。读取是否覆盖全部离线消息、游标行为和漏消息边界仍需真实测试。参考：<https://docs.tieba.bakasnow.com/how-to/messages.html>。
- 已查看的 BungleCat 推送代码列出 thread、post、comment；这不足以证明它支持私信推送，且其许可证有使用和分发限制。参考：<https://github.com/adk23333/BungleCat/blob/main/reviewer.py>、<https://github.com/adk23333/BungleCat/blob/main/LICENSE>。
- aiotieba 4.9.0 和查看到的 AioTieba4DotNet 源码均使用非 TLS 的 `ws://` 私信连接；未验证服务端是否提供受支持的 TLS 私信接口，不能将它们描述为已验证安全的替代方案。参考：<https://github.com/lumina37/aiotieba/blob/v4.9.0/src/aiotieba/core/websocket/core.py>、<https://github.com/BaWuZhuShou/AioTieba4DotNet/blob/main/AioTieba4DotNet/Transport/WebSockets/TiebaWebSocketOptions.cs>。
- 本次检索未找到百度官方公开的贴吧私信开发文档；不代表该文档不存在。真实账户测试前应确认平台授权、可接受的传输风险、来源稳定性和测试账号范围。

## 离线轮询边界原型

```sh
node prototypes/tieba/poll-probe.test.mjs
```

`poll-probe.mjs` **不是贴吧客户端，也没有接入插件或鱼**；它仅处理手工构造、参考公开 `WsMsgGroups` 字段形状的内存快照，不发网络请求、不读取凭据。跨语言输入假定已将整数 ID 无损转成十进制字符串；测试里的类型数字完全虚构，不能用于真实贴吧。

- 调用者必须明确提供自身 ID、消息组与对端的一对一绑定，以及经验证的消息组类型和文本类型；未绑定组、其他发送者、未知类型、空文本及过期/未来时间不转发。时间窗口只是保守过滤，**不能证明消息实时或完整**。
- 每个组首次出现时只建立基线；错误或含糊结果、容量耗尽或回调结果不确定时清空状态，下次建立新基线，不补发间隙消息。内存去重有上限；重启不恢复。消费回调严格返回 `true` 才算接收；`false` 必须表示无副作用、允许后续快照重试，抛错则重建基线。
- 不按消息 ID 或时间推断顺序，不只取末条；不承诺无漏消息、顺序或恰好一次。若服务端只返回部分消息、窗口之间发生多条消息、消息被延迟展示或会话未被发现，快照差分可能漏掉甚至错误判定消息；纯离线测试无法验证这些假设。
- Python 的 `get_group_msg` 文档要求传入消息组 ID；.NET 文档提供读取当前已知消息组的重载，但两者的会话发现、消息窗口、排序、断线和类型语义仍需独立验证。见 <https://aiotieba.cc/ref/client/>、<https://aiotieba.cc/ref/classdef/group_msg/>、<https://docs.tieba.bakasnow.com/reference/modules.html>。

真实接入前，先确认受支持的账号与安全方案、官方授权和类型/身份语义，再经用户授权用专门测试账号验证读取范围、遗漏与恢复；不要将这份原型当作生产接收器。

详细的公开接口、枚举差异和真实测试准入条件见 [接收方案评估](reception-assessment.md)。

## 离线连接器与恢复契约

```sh
node prototypes/tieba/recovery-fixture.test.mjs
```

`recovery-fixture.mjs` 是独立的**虚构连接器测试契约**，没有网络、文件或凭据访问，也没有接入鱼的插件宿主；所有身份和游标都必须使用 `fixture-` 前缀。提供 `start`、`disconnect`、`sync`、`injectLive`、模拟 `sendText` 和 `stop`，仅供验证控制流，并不是可用的真实平台 SDK。

- 启动或断线后进入同步状态，不转发实时注入，也不允许模拟发送。显式完成一批虚构历史数据的同步后才进入实时状态；历史消息被标记去重但不触发回调，不写鱼的记忆。断线期间拒绝的事件不会排队或补发。
- 测试存储仅为进程内 `Map`，以账号分区，保存虚构游标和已见消息键；测试通过复用同一个内存对象模拟连接器重建，**不是进程重启后的真实持久化**。不比较游标大小，也不假定消息有序。去重键包含账号分区、对端、会话、消息 ID，超过容量时停止而不驱逐旧键。
- 严格校验账号与对端/会话白名单，忽略自己、未知会话和非私聊文本；仅已被回调接受的当前连接目标可以进行模拟发送。断线或停止清空目标；`simulated` 不代表任何真实投递。
- 回调返回 `false` 约定无副作用，可在后续人工注入时重试；抛错或返回非布尔值表示结果不确定，恢复同步且不自动重试。回调已启动时断线或停止无法撤销其副作用；回调成功与检查点保存之间可能存在崩溃窗口，不能承诺恰好一次。测试存储未处理多实例并发、崩溃一致性、真实持久化和过期策略。
- `history`、`cursor` 及“实时”均由测试人为指定。真实连接器是否能完整发现会话、获取历史、判断来源和可靠同步尚未证明；如果服务端遗漏或延迟消息，本契约不能保证无漏收或避免历史误判。不能将其用于真实账号。
