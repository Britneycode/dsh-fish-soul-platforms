# dsh-fish-soul-platforms

[鱼（dsh-fish-soul）](https://github.com/Britneycode/dsh-fish-soul)的平台插件、开发样例与实验目录。开发者可以在这里探索接入方式，或分享自己维护的插件。

> **目前处于实验阶段。** 鱼主仓库已支持在设置页浏览插件目录，并在用户手动确认后通过宿主 `pluginManager` 安装、更新或卸载声明了精确 npm 版本的插件（需使用包含该功能的版本）。默认不预装或自动下载；收录不代表安全审计，请勿将离线样例用于真实账号。

## 自己开发平台插件

想把 Telegram、Discord、飞书、钉钉等新平台接进鱼？请先阅读 **[平台插件开发指南（`docs/PLATFORM-PLUGIN-GUIDE.md`）](docs/PLATFORM-PLUGIN-GUIDE.md)**，里面包含：

- `fish-platform`（聊天通道）与 `dsh-tool`（模型工具）的区分；
- 真实生产桥接 `platform-bridge.v1` / `pending.v1` 契约与声明式设置页 `configFields`；
- 自定义前端页面对齐主插件视觉与交互，请另读主仓库的 [平台插件前端 UI 设计与接入指南](https://github.com/Britneycode/dsh-fish-soul/blob/main/docs/ui-design-guide.md)；
- 可直接复制改写的最小 `index.mjs` 骨架；
- 本地联调、离线测试、发 npm 及提 `registry.json` PR 上架一键安装的完整流程。

完整生产参考实现见 [QQ 官方机器人插件](plugins/qq-official-bot/)。

## 插件与样例

| 内容 | 类型与状态 | 简介 |
| --- | --- | --- |
| [QQ 官方机器人（QQ 开放平台）](plugins/qq-official-bot/README.md) | 实验性 **鱼平台插件**（npm 首次发布前暂不提供目录一键直装） | 通过 QQ 开放平台 WebSocket Gateway 接入私聊 C2C、群 `@`、图片与可选 SILK 语音/主动开口 |
| [贴吧公开内容只读工具](plugins/tieba-public-read/README.md) | 实验性 **DSH 工具**，不是鱼的平台通道插件 | 匿名读取公开帖子摘要及指定帖子第一页正文 |
| [模拟平台插件](prototypes/legacy/mock/README.md) | 历史离线原型（旧接口） | 仅作本仓库旧版离线测试用，新插件请看 [平台插件开发指南](docs/PLATFORM-PLUGIN-GUIDE.md) |
| [贴吧离线模拟插件](prototypes/legacy/tieba-offline/README.md) | 历史离线原型（旧接口） | 测试构造的贴吧私信事件，不连接贴吧，新插件请看 [平台插件开发指南](docs/PLATFORM-PLUGIN-GUIDE.md) |
| [贴吧私信原型与风险评估](prototypes/tieba/README.md) | 离线研究 | 验证模拟收发和恢复流程；不能用于真实账号 |

各项目的功能、配置、验证情况和限制，以其文档为准。DSH 工具与鱼的平台通道插件是不同类型，不能相互替代。

## 插件目录与分享

[`registry.json`](registry.json) 是实验性目录清单，格式和字段可能变化。它记录插件类型、状态、来源和能力；清单校验只检查格式与本地路径，**不会下载、运行、审计或核实外部代码**。

开发者可以在本仓库或自己的仓库维护插件，通过 PR 提议收录。提交方式和要求请参阅[贡献指南](CONTRIBUTING.md)。目前收录不会自动安装插件。

## 本地检查

需要 Node.js 22.5+ 和 Python 3。以下离线测试不连接真实平台，也不需要账号或额外 Python 依赖：

```sh
npm test
```

离线检查不包含真实网络、宿主启动或模型调用验证；具体测试方式和结果请查阅各项目文档。

## 安全

插件代码可以执行，可能拥有宿主用户的文件和网络权限；**仅安装自己信任并审阅过的代码**。默认不自动安装或更新，不提供安全沙箱。安全问题报告方式见 [SECURITY.md](SECURITY.md)。
