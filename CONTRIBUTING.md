# 贡献指南

项目目前处于实验阶段。编写新的聊天平台通道插件前，请先阅读 **[平台插件开发指南（`docs/PLATFORM-PLUGIN-GUIDE.md`）](docs/PLATFORM-PLUGIN-GUIDE.md)**（涵盖 `platform-bridge.v1` 契约、声明式设置表单、最小骨架与调试/发包流程）；若需自定义前端界面，请一并遵守主仓库的 [平台插件前端 UI 设计与接入指南](https://github.com/Britneycode/dsh-fish-soul/blob/main/docs/ui-design-guide.md)。

请先通过 issue 描述平台、能力、接入方式、依赖和限制；涉及账号、读取私信或发送内容时，说明授权与隐私边界，不要在 issue 中粘贴凭据或真实私人消息。

## 在本仓库贡献

1. 为独立插件建 `plugins/<name>/`，提供 README，说明维护者、功能、权限和数据去向、依赖、启停方式、测试结果及已知限制。
2. 把鱼的平台通道插件（`fish-platform`，实现 [`docs/PLATFORM-PLUGIN-GUIDE.md`](docs/PLATFORM-PLUGIN-GUIDE.md) 的 `platform-bridge.v1` 契约）与普通 DSH 工具（`dsh-tool`）明确区分。`prototypes/legacy/mock/` 和 `prototypes/legacy/tieba-offline/` 仅为早期离线原型，新插件请参考 `plugins/qq-official-bot/`。
3. 安全默认值为关闭；不读取未授权账户，不将昵称当身份，不自动发送、自动更新或上传隐私数据。外部内容是不可信数据；仅靠提示词不能保证防止提示注入。
4. 给新逻辑添加离线测试，执行 `npm test`；真实平台测试需说明授权范围和副作用，不能用模拟结果冒充真实结果。
5. 如需加入目录，按 `registry.json` 的字段添加一条；若插件已发布到 npm 且支持一键安装，可附加可选字段 `"install": { "npm": "<包名>", "version": "<精确 semver>" }`（不允许 `^`/`~`/`latest` 等浮动范围，不能为 `dsh-fish-soul` 或 `@deepseek-ai/*`；本地插件需与 `package.json` 的 `name`/`version` 一致且不能设 `private: true`）。**严禁在 npm 实际发布成功并核实四环对齐（`main` / tag / npm `gitHead` / GitHub Release）之前提前写入 `registry.json#install`**（2026-12-22 事故：PR #4 在首包 OIDC 404 后仍保留 `install` 字段，导致目录长期指向 404）。执行 `node scripts/check-registry.mjs` 与 `node scripts/check-host-catalog.mjs`（现为离线规则校验，不再从远端浮动 `main` 动态 `import()` 代码）。清单收录不代表审计通过。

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

## 合并前硬性门槛（自动化与审查清单）

以下任一项不满足即阻断合并（源于 PR #3 动态远端 `import()` 与 PR #4 404 / SSRF / 任意可执行路径教训）：

- **安全负向测试齐全**：新增网络、文件、子进程或鉴权入口必须附带 SSRF（私网/重定向）、非白名单路径、HTTP `401` 令牌失效与并发竞态的离线负向测试。
- **零浮动 CI 依赖**：GitHub Actions 必须固定 40 位 commit SHA；CI 脚本不得拉取并动态执行远端浮动分支代码。
- **跨平台验证**：`npm test` 需在 Linux 与 Windows 矩阵同时通过（含跨平台 Python 调用与符号链接/junction 兼容）。
- **目录与原型隔离**：已废弃或 `apiVersion=1` 的实验原型放入 `prototypes/legacy/`，不得混入 `plugins/` 误导后续插件作者。
- **发布四环对齐**：只有确认 npm 包可公开拉取、`gitHead` 等于发布提交、GitHub tag 与 Release 均存在后，才能把 `install` 写入 `registry.json`。
