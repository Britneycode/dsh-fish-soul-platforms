# 贴吧公开内容只读工具（实验版）

这是实验中的 **DSH 工具插件，不是鱼的平台消息接入插件**。默认关闭，不是正式发布；没有插件市场。匿名读取公开吧首页的前 5 条帖子摘要，或指定帖子第一页的最多 5 楼正文和回复；不登录、不读私信、不发帖或回复。第三方库和贴吧接口可能变化，使用者应自行确认适用条款。

## 能力与限制

- 模型工具名：`tieba_public_read`。`threads` 使用吧名；`post` 使用数字帖子 ID，不接受任意 URL。
- 每次只读取第一页，单条文本有长度上限；不保证帖子完整、实时或不遗漏。网络错误不回显底层异常。
- 进程内每 10 分钟最多 5 次、同一时刻一次；进程重启后限额重置，不是服务端配额或安全沙箱。
- 提供的吧名、帖子 ID 和公开内容会交给你为 DSH 配置的模型服务，可能产生流量与模型费用。帖子内容是不可信的外部数据；工具会标注这一点，但**提示词不能保证防止提示注入**。
- 工具注册在 DSH 宿主中，其他有权访问宿主工具的会话也可能看见它。鱼只在主人私聊显式放行 `extraAllow` 时纳入候选，但其他全局会话授权或宽松工具模式可能另行放开。请先确认宿主和鱼的权限配置。

## 隔离环境试用

需 Node.js 22.5+、Python 3、DSH 及可解析的 `@deepseek-ai/dsh-tools` / `@deepseek-ai/schemastery` 宿主依赖。以下示例以 Linux/macOS 的独立测试环境为例，不应直接用于含私人账号的配置：

```sh
python3 -m venv .venv
.venv/bin/python -m pip install -r plugins/tieba-public-read/requirements.txt
dsh plugin --profile web add link:/绝对路径/dsh-fish-soul-platforms/plugins/tieba-public-read
```

在独立 DSH Web profile 的 `cordis.patch.yml` 显式开启并填写上一步虚拟环境的 Python **绝对路径**：

```yaml
- id: fish-tieba-public-read
  config:
    enabled: true
    python: /绝对路径/dsh-fish-soul-platforms/.venv/bin/python
```

要在鱼的已验证主人私聊使用，在鱼的配置中将 `tieba_public_read` 加到 `tools.extraAllow`，并确保主人身份已正确配置。重启 DSH 并检查实际工具权限；关闭时将 `enabled` 改为 `false` 并重启。不要把密钥写进本仓库。若 DSH 无法解析上述宿主依赖，工具不会加载；不同 DSH 安装方式的依赖解析尚需验证。

上述本地 link 安装、工具注册、主人候选权限和公开帖直接读取曾在隔离 DSH Web `0.3.0-rc.4` 环境测试；该环境手动提供了宿主依赖。

2026-12-19，另在隔离的 DSH Web `0.3.0-rc.4` 和鱼 `0.19.61` 中进行一次真实模型测试：使用模拟主人私聊请求、模拟回复通道，模型选择调用本工具读取公开帖，并正确概括首楼内容。测试没有连接真实 QQ、登录贴吧或发送平台消息；测试驱动仅用于本次隔离验证，不包含在仓库中。单次成功不证明稳定性或其他模型兼容性；未完成跨平台安装验证、安全审计或正式发布。请勿作为生产插件使用。

## 测试

在仓库根目录运行 `npm test`；它使用假数据验证，不连接贴吧。真实公开读取需安装 `requirements.txt` 的第三方依赖并单独获授权，不包含在默认测试中。
