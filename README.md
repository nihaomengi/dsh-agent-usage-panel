# Agent Usage Panel for DeepSeek Harness

在 Harness 侧栏打开「用量分析」，查看 Token、缓存、模型费用、会话和逐次请求。独立模式在本机运行，无需 API Key、外部服务或额外运行程序。界面使用中文，支持浅色、深色和窄窗口。

Local usage analytics in the DeepSeek Harness sidebar. Browse token totals, cache hits, estimated model costs and session requests offline. No API key required. The panel uses a Chinese UI.

> 项目署名「由gpt6.3astra生成」 · [引用与致谢](#引用与致谢)

![用量概览及交互趋势，图中为演示数据](assets/dashboard.png)

## 安装

选择一种方式即可。请在安装前核对来源，安装后按 Harness 提示启用插件。若侧栏未出现入口，完成当前任务后再重启客户端。

**通过 npm 安装**

在「插件 → 添加插件」中输入 `dsh-agent-usage-panel@1.0.1`，核对[包名和发布版本](https://www.npmjs.com/package/dsh-agent-usage-panel/v/1.0.1)后安装。使用 Web 配置的命令行用户可以运行下面的命令。

```sh
dsh plugin --profile web add dsh-agent-usage-panel@1.0.1
```

**在「发现」中搜索**

1. 在「插件 → 实验性插件」启用「自定义插件索引」。
2. 进入「发现」，选择「添加索引源」，粘贴下面的[公开索引地址](https://raw.githubusercontent.com/nihaomengi/dsh-agent-usage-panel/main/index.json)。
3. 搜索 `Agent Usage Panel`、`dsh-agent-usage-panel` 或「用量分析」，打开条目并安装。

```text
https://raw.githubusercontent.com/nihaomengi/dsh-agent-usage-panel/main/index.json
```

**通过 GitHub 发布包安装**

在「插件 → 添加插件」中粘贴[官方发布包地址](https://github.com/nihaomengi/dsh-agent-usage-panel/releases/download/v1.0.1/dsh-agent-usage-panel-1.0.1.tgz)。该包由本项目提供，无需在安装时构建。命令行用户可在 Web 配置使用以下命令。

```sh
dsh plugin --profile web add https://github.com/nihaomengi/dsh-agent-usage-panel/releases/download/v1.0.1/dsh-agent-usage-panel-1.0.1.tgz
```

以上三种方式任选一种。DeepSeek Harness 的[索引机制](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/guide/plugin-market.zh.md)允许用户选择索引源。本项目为独立社区插件，与 DeepSeek 官方无隶属关系。

## 查看和核对用量

- 选择今天、近 7 天或 30 天。今天按小时显示，跨天窗口使用系统本地日期。曲线支持切换 Token、费用和请求数，键盘方向键也可以读数。
- 点击模型查看相关会话，点击会话短编号查看最近 100 条请求。汇总统计整个筛选范围。每个维度先按费用取前 100 组，再支持对这些行按其他指标排序。
- 「刷新」读取变化的日志，「同步日志」在独立模式下重新扫描当前会话目录。原始输入、缓存读、缓存写各合计一次，推理 Token 已包含在输出中。派生会话不重复计算创建前重放的历史响应。
- 独立模式按 [DeepSeek API 公开价格](https://api-docs.deepseek.com/quick_start/pricing/)的 2026-12-30 快照估算美元费用。仅计算可识别的 DeepSeek 直连渠道及 Flash、V4 Pro 等已匹配模型。按 UTC 周一到周五 01:00–04:00 和 06:00–10:00 估算峰时，未校正中国法定节假日、渠道折扣、订阅权益及历史调价。未识别的模型单列未定价 Token。实际扣款以平台账单为准。

![选择单个模型后展开会话，图中为演示数据](assets/session.png)

## 数据范围与可选接入

独立模式从 `DSH_HOME/sessions` 或默认的 `~/.dsh/sessions` 读取 `session*.jsonl`、`.zst`、`.zstd`。解析过程在本地进行，仅将计量记录保留在内存中。面板不输出对话正文、完整项目路径或会话原始 ID。项目显示目录末段和短编号。仅本机、经 Harness 验证的所有者浏览器会话可读取面板接口。插件不上传日志，不请求在线模型，不增加监听端口。

为保护宿主资源，单次读取最多 4096 个文件、25 万条记录。超大、损坏或未完成的记录会提示数据可能不完整。独立模式没有账号授权或实时余额接口。

如果 Windows 上已通过 [Agent Usage](https://github.com/nihaomengi/Agent-Usage) 安装器绑定了 `DSH_HOME/dsh-agent-usage.json`，本插件会复用绑定的 `agent-usage.exe`。此模式下选用「全部 Agent」查看已接入的账本，「额度」查看最近保存的余额与重置时间。点「同步日志」会调用本地程序增量导入已启用的数据源。请只使用本人信任的安装器及程序路径。原有侧栏版用户可停用旧面板，避免同时出现两个入口。

## 开发与使用许可

支持 Harness 0.2.1 至 0.3.0 之前的兼容版本，使用 Node.js 22.15+ 的 Zstandard 支持。测试环境为 Windows x64、Harness 0.2.2-rc.5 和 Node.js 22.22.3。无需安装第三方依赖。

```sh
node --test tests/*.mjs
npm pack --ignore-scripts
```

[免费使用许可](LICENSE)允许他人免费安装使用，并允许插件市场提供未修改的官方安装包。保留其他权利。

## 引用与致谢

- 本插件的侧栏面板和本机连接沿用了 [nihaomengi 的 Agent Usage 绑定版](https://github.com/nihaomengi/Agent-Usage/tree/4bc8e4c765298e6b15ec7567403de4ee9624a5c2/plugins/deepseek-harness)的实现。感谢 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 团队提供的[侧栏入口](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/client/ui-sidebar/README.zh.md)、[主面板接口](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/client/ui-layout/README.zh.md)和[插件索引规范](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/guide/plugin-market.zh.md)。界面使用宿主提供的 [React](https://react.dev/)。
- 独立模式按 [DeepSeek API 官方价目表](https://api-docs.deepseek.com/quick_start/pricing/)估算费用。多帧 Zstandard 日志按 [Y. Collet 和 M. Kucherawy 编写的 RFC 8878 第 3.1 节](https://www.rfc-editor.org/rfc/rfc8878.html#section-3.1)划分帧，使用 [Node.js 的 Zstandard 接口](https://nodejs.org/api/zlib.html#zlibzstddecompresssyncbuffer-options)解压。
- 绑定模式使用 [Agent Usage 账本](https://github.com/nihaomengi/Agent-Usage#引用与致谢)中的金额。工作台的内置价目表沿用了 [zJay26 / Codex Usage v3.0.0](https://github.com/zJay26/codex-usage/blob/v3.0.0/internal/pricing/catalog.json) 的数据，原作者为 Codex Usage contributors，保留其 [MIT 许可](https://github.com/zJay26/codex-usage/blob/v3.0.0/LICENSE)。工作台还收录了 [BerriAI / LiteLLM](https://github.com/BerriAI/litellm/blob/main/model_prices_and_context_window.json) 的部分报价，详见[上游许可](https://github.com/BerriAI/litellm/blob/main/LICENSE)。

项目署名仅适用于本项目制作的内容。第三方组件和资料保留各自的署名与许可。
