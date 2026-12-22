# 模拟平台插件（历史离线原型）

> **注意：这是早期的离线原型接口样例（`apiVersion = 1` + `createPlugin()`），无法接入当前版本的鱼。** 开发真实平台插件请阅读 [`docs/PLATFORM-PLUGIN-GUIDE.md`](../../docs/PLATFORM-PLUGIN-GUIDE.md)，生产参考实现见 [`plugins/qq-official-bot/README.md`](../qq-official-bot/README.md)。

仅用于本仓库历史离线测试，不连接贴吧或其他真实平台。它通过 `inject(event)` 模拟入站消息，用 `sent` 记录出站；停止后不再接收。插件与鱼同权限，不是沙箱。

```sh
node test/mock-plugin.mjs
```
