# 贡献指南

项目目前处于实验阶段。编写新的聊天平台通道插件前，请先阅读 **[平台插件开发指南（`docs/PLATFORM-PLUGIN-GUIDE.md`）](docs/PLATFORM-PLUGIN-GUIDE.md)**（涵盖 `platform-bridge.v1` 契约、声明式设置表单、最小骨架与调试/发包流程）。

请先通过 issue 描述平台、能力、接入方式、依赖和限制；涉及账号、读取私信或发送内容时，说明授权与隐私边界，不要在 issue 中粘贴凭据或真实私人消息。

## 在本仓库贡献

1. 为独立插件建 `plugins/<name>/`，提供 README，说明维护者、功能、权限和数据去向、依赖、启停方式、测试结果及已知限制。
2. 把鱼的平台通道插件（`fish-platform`，实现 [`docs/PLATFORM-PLUGIN-GUIDE.md`](docs/PLATFORM-PLUGIN-GUIDE.md) 的 `platform-bridge.v1` 契约）与普通 DSH 工具（`dsh-tool`）明确区分。`prototypes/legacy/mock/` 和 `prototypes/legacy/tieba-offline/` 仅为早期离线原型，新插件请参考 `plugins/qq-official-bot/`。
3. 安全默认值为关闭；不读取未授权账户，不将昵称当身份，不自动发送、自动更新或上传隐私数据。外部内容是不可信数据；仅靠提示词不能保证防止提示注入。
4. 给新逻辑添加离线测试，执行 `npm test`；真实平台测试需说明授权范围和副作用，不能用模拟结果冒充真实结果。
5. 如需加入目录，按 `registry.json` 的字段添加一条；若插件已发布到 npm 且支持一键安装，可附加可选字段 `"install": { "npm": "<包名>", "version": "<精确 semver>" }`（不允许 `^`/`~`/`latest` 等浮动范围，且不能为 `dsh-fish-soul`；本地插件需与 `package.json` 的 `name`/`version` 一致且不能设 `private: true`）。执行 `node scripts/check-registry.mjs`。CI 还会下载鱼主分支的目录解析代码，确认鱼能读取这份清单（需要联网，不包含在 `npm test` 中）。清单收录不代表审计通过。

## 分享独立仓库插件

第三方可在自己的 GitHub 仓库维护代码（接入方式见 [`docs/PLATFORM-PLUGIN-GUIDE.md`](docs/PLATFORM-PLUGIN-GUIDE.md)），提交 PR 提议一条目录记录：

```json
{
  "id": "example-platform",
  "name": "示例平台",
  "kind": "fish-platform",
  "status": "experimental",
  "source": {
    "type": "github",
    "repository": "https://github.com/example/example-platform",
    "commit": "0123456789abcdef0123456789abcdef01234567",
    "path": "plugin"
  },
  "capabilities": ["private-read"],
  "summary": "示例：只列出已获授权的私聊能力。"
}
```

以上仅示例，不是已存在的插件。`repository` 必须指向 GitHub 仓库根地址，`commit` 必须是实际存在的 40 位小写提交 SHA；`path` 是仓库内相对目录。提交者需提供项目许可、维护与联系方式、依赖、兼容版本、能力与权限、验证方式和限制，并有权分享代码。自动校验不访问外部仓库，不能验证这些声明，维护者会人工检查；是否收录由维护者决定，**收录不代表安全保证**。目前不会根据标签自动发现、下载或安装。

公开内容之外的能力（尤其私信和发送）必须分别说明获得授权、避免泄露、身份隔离、发送范围与失败处理；未经验证的功能必须标注为实验性。外部代码由其维护者负责，鱼的安装和权限接口尚未稳定。
