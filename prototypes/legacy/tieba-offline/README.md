# 贴吧离线模拟插件（历史离线原型）

> **注意：这是早期的离线原型接口样例，不是当前生产用的 `platform-bridge.v1` 接入方式，也不是实际贴吧插件。** 开发真实平台插件请阅读 [`docs/PLATFORM-PLUGIN-GUIDE.md`](../../docs/PLATFORM-PLUGIN-GUIDE.md)，生产参考实现见 [`plugins/qq-official-bot/README.md`](../qq-official-bot/README.md)。

这是把 `prototypes/tieba` 的虚构 Python 子进程接到早期实验接口的**离线测试样例**，不连接贴吧、不读取凭据、不依赖 aiotieba，也不发送真实消息；不保证示例字段与贴吧真实事件一致。

仅用于本地开发：账号固定为 `fixture-bot`，允许的模拟对方是 `alice`、`bob`，平台标识固定为 `mock-tieba`。测试驱动使用 `injectFixture(event)` 提供合成事件，通过 `sent` 查看成功的模拟回复；`failNextFixtureSend` 只用于模拟失败。插件启停和 `sendText` 符合鱼的实验接口，真实平台接入尚未开放。

鱼的实验性加载器需显式设置绝对路径、启用状态和完整四元组白名单，并重启；只有 `mock-` 身份可用。示例仓库中的代码与鱼同权限，必须先审阅和信任；不提供沙箱。插件停用后拒绝新发送，不能撤销已开始的发送；发送结果不确定时不会自动重发。`injectFixture` 返回 `true` 只表示模拟注入请求已交给子进程，不代表宿主接受；`sent` 和 `sent` 状态只表示模拟子进程确认，不代表真实投递。

```sh
node test/tieba-offline-plugin.mjs
node prototypes/tieba/test.mjs
```

在隔离的 DSH Web 0.3.0-rc.4 中，使用测试驱动注入两个合成用户的消息、本地确定性模型与真实数据库，验证了往返、按用户记忆隔离、拒绝不合规消息及停用。该驱动仅用于本次实验室验证，不包含在插件 API 中。

仍未解决：真实私信订阅接口、消息身份和来源核验、重连补漏、跨重启去重、凭据管理及真实账号测试。当前去重和目标仅在内存中保存；`live` 是模拟输入，不证明真实消息是新消息。不要连接真实账号，也不要把该样例当成生产适配器。
