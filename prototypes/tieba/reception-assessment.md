# 贴吧私信接收方案评估（2026-12-19）

## 决策状态

**尚未批准真实账号接入，尚无已验证的生产接收方案。** 保留纯离线原型；不将任何第三方库接入鱼的生产网关，也不把模拟通过当成真实平台可用。优先确认贴吧官方是否提供并允许所需私信接口；在授权范围和安全传输满足要求之前，不读取真实账号消息、不发消息。

## 已查证的公开能力

| 项目 | 可查证能力 | 未解决的问题 |
| --- | --- | --- |
| 百度官方 OAuth | 文档描述网页授权和获取基本用户信息 | 本次未找到对应的贴吧私信读取、发送权限和开发文档；不能认为登录授权即包含私信授权。 |
| aiotieba 4.9.0 | `get_group_msg(group_ids, get_type=1)` 要求提供组 ID；提供 `send_msg`；公开模型含消息 ID、类型、发送者、时间和组信息。 | 公开文档未给出所有会话的可靠发现方式、消息窗口/排序/完整性或可靠的公开私信订阅方法；旧示例依赖内部接口。 |
| AioTieba4DotNet v3 | 提供读取当前已知消息组和指定组的重载，以及发送和推送负载解析；其文档明确解析器不是后台订阅。 | “当前已知”不等于所有会话；发现、窗口、排序、完整性、断线恢复均未证明。v3 需要 .NET 10。 |

两者均为第三方库，不能据此认定获得百度官方授权。两个库的仓库标注 Unlicense；使用与分发前仍需核对依赖、适用条款和具体版本，不将开源许可等同平台授权。

## 身份和消息类型：不可跨库硬编码

- aiotieba v4.9.0 的公开 `GroupType.PRIVATE_MSG` 定义为 `6`，`MsgType.PRIVATE_MSG` 为 `1`。这是该固定版本的枚举定义，不足以证明所有消息都是可安全自动回复的文本。
- AioTieba4DotNet 在提交 `5efdddbd43e1894850011f4b68ae55a03165f14a` 的公开枚举中，`GroupType.PrivateMessage` 是 `1`、`MsgType.Text` 是 `1`。其 `WsMessage` 还暴露整数和枚举视图；无法仅凭两库枚举值推断两者的运行时映射和兼容性。
- 因此必须锁定选定库和版本，在适配层使用该库经过验证的类型语义，未知或含糊类型默认拒绝，不能把一个库的枚举值直接复制到另一个库。自己账号 ID、对端 ID 和具体一对一会话必须可靠确认；昵称不能当稳定身份。

## 真实测试准入条件（待全部满足）

1. 确认平台允许的接入方式、授权范围以及实际运行所需的传输安全条件；如不能确认，则继续离线，不收集或使用真实凭据。
2. 用户明确授权测试范围；使用两个专用测试账号及双方知情同意的单个私聊。只用测试内容，不接入其他会话；不要求用户把密码、令牌或会话凭据发到聊天中。
3. 先只验证读取与身份识别，默认关闭自动回复、持久化记忆及标记已读；即使只读，也先核实调用是否会更改已读状态。记录版本、配置和汇总数量，避免记录消息正文、身份标识和凭据。
4. 验证新会话发现、消息类型、自身消息排除、同秒多条、重复和乱序；对照测试双方已知的消息数量，记录时间、遗漏和不确定性。随后分别验证断线、重连和重启；不要把单次成功当完整性保证。
5. 只有读取范围和隔离确认后，才另行征得发送授权，用固定测试对端和人工可见的内容验证发送、失败与结果不确定；禁止对不确定结果自动重发。确认关闭和清理测试数据的方式。

## 建议

短期不选择生产依赖。Python 的既有原型运行成本较低，但已知组 ID 是前置条件；.NET 的已知组读取入口更便于研究发现问题，但需要额外运行时，且不保证覆盖全部会话。选择须以官方授权、安全条件和可重复测试结果为准，不以接口数量或开源许可替代验证。

## 来源

- 百度 OAuth：<https://openauth.baidu.com/doc/doc.html>
- aiotieba 客户端与消息模型：<https://aiotieba.cc/ref/client/>、<https://aiotieba.cc/ref/classdef/group_msg/>
- aiotieba v4.9.0 枚举：<https://github.com/lumina37/aiotieba/blob/v4.9.0/src/aiotieba/enums.py>
- AioTieba4DotNet 消息文档、API 与版本要求：<https://docs.tieba.bakasnow.com/how-to/messages.html>、<https://docs.tieba.bakasnow.com/reference/modules.html>、<https://docs.tieba.bakasnow.com/related/release-notes-v3.html>
- 固定提交的枚举与消息模型：<https://github.com/BaWuZhuShou/AioTieba4DotNet/blob/5efdddbd43e1894850011f4b68ae55a03165f14a/AioTieba4DotNet/Models/Messages/MessageEnums.cs>、<https://github.com/BaWuZhuShou/AioTieba4DotNet/blob/5efdddbd43e1894850011f4b68ae55a03165f14a/AioTieba4DotNet/Models/Messages/WsMessage.cs>
- 第三方项目许可：<https://github.com/lumina37/aiotieba>、<https://github.com/BaWuZhuShou/AioTieba4DotNet>
