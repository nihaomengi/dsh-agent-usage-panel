# Agent Usage Panel for DeepSeek Harness

在 DeepSeek Harness 侧栏打开「用量分析」，从项目一路看到单次请求。**哪段对话最贵、哪个模型用得最多、缓存命中了多少**，都能从同一张表往下查。读取本机用量无需 API Key，可离线使用。

[安装 1.0.13](#安装) · [功能截图](#功能截图) · [模型价格](#每个环境自动更新模型价格) · [额度与接入](#额度与接入设置) · [报告问题](https://github.com/nihaomengi/dsh-agent-usage-panel/issues/new?title=%5BBug%5D%20) · [建议新功能](https://github.com/nihaomengi/dsh-agent-usage-panel/issues/new?title=%5BFeature%5D%20)

![项目总览 · 比较七天费用趋势、缓存命中率和各模型的费用占比（演示数据）](https://raw.githubusercontent.com/nihaomengi/dsh-agent-usage-panel/v1.0.13/assets/dashboard.png)

**图中是 7 个演示项目。** 七天合计约 47.10 元，其中 DeepSeek V4 Pro 占 74.4%。点开「电商工作台」，可以继续查到「优化商品搜索与筛选」这段对话的 355 次请求。

| 想查什么 | 在面板中怎么做 |
| --- | --- |
| 一次对话花了多少 | 展开项目，再选对话。主对话与子任务分别列出，合计只算一次。 |
| 一笔费用怎么算的 | 展开请求，对照普通输入、缓存、推理和输出，查看报价来源与日期。未知单价的 Token 单列。 |
| 哪个时段消耗最高 | 切换费用、Token 或请求数，查看峰值与时段明细。可自选起止日期和分钟。 |
| 还能用多少 | 分开查看 Harness 钱包与 DeepSeek API 余额。绑定 Windows 版 Agent Usage 后可查更多平台，上限和重置时间按来源显示。 |
| 怎么换算和刷新 | 搜索币种或自定汇率。切换视图复用缓存，用量默认每分钟刷新，可改间隔或立即刷新。 |

**各环境独立更新。** 插件运行时每天检查模型价格，断网保留上次可用价目。汇率、余额查询和插件更新各自独立。费用是估算值，实际扣费以平台账单为准。

Trace local DeepSeek Harness usage from projects to conversations, subtasks and requests. Compare per-model costs, cache hits and trends, filter by minute, convert currencies and check balances. Local analytics work offline without an API key. Online prices refresh daily in each installation. The UI is in Chinese.

> 项目署名「由gpt6.3astra生成」 · [引用与致谢](#引用与致谢)

## 功能截图

以下为 1.0.13 实际界面，使用虚构的项目和对话。账号、额度、汇率与更新状态为演示快照。浅色和深色界面跟随宿主主题。点击图片可查看大图。

### 从对话核对到单次请求

对话合计约 10.58 元。左侧列出主对话和三个子任务，右侧按模型拆分用量。展开一条请求，就能核对当时引用的单价。

![对话与子任务 · 展开主对话、三个子任务和两种模型的用量，逐页查看请求（演示数据）](https://raw.githubusercontent.com/nihaomengi/dsh-agent-usage-panel/v1.0.13/assets/session.png)

![单次请求 · 在深色模式下核对输入、缓存、推理、报价日期与费用来源（演示数据）](https://raw.githubusercontent.com/nihaomengi/dsh-agent-usage-panel/v1.0.13/assets/request.png)

### 余额、额度和平台接入

独立模式支持查看 Harness 账号钱包和单次查询 DeepSeek API 余额。图中的多平台列表、凭据管理和 Codex 额度窗口需要绑定 [Agent Usage Windows 版](https://github.com/nihaomengi/Agent-Usage/releases/tag/v1.4.1)。平台缺少的重置时间会标为「未提供」。

![额度查询 · 分开查看 Harness 钱包、API 余额和订阅重置时间（绑定模式）（演示数据）](https://raw.githubusercontent.com/nihaomengi/dsh-agent-usage-panel/v1.0.13/assets/quota.png)

![接入设置 · 按平台选择凭据、客户端授权或本机日志（绑定模式）（演示数据）](https://raw.githubusercontent.com/nihaomengi/dsh-agent-usage-panel/v1.0.13/assets/connections.png)

### 币种、时间和更新方式

选择显示币种后，项目、模型和请求一起换算。账号页保留原币余额，并列显示折算金额。

![多币种换算 · 搜索币种，核对汇率和报价日期，也可自定汇率（演示数据）](https://raw.githubusercontent.com/nihaomengi/dsh-agent-usage-panel/v1.0.13/assets/currency.png)

![自定义时段 · 选择跨天区间，起止时间可精确到分钟（演示数据）](https://raw.githubusercontent.com/nihaomengi/dsh-agent-usage-panel/v1.0.13/assets/range.png)

![插件更新 · 选择自动安装、仅提醒或关闭，在兼容安装上查看热更新状态（演示数据）](https://raw.githubusercontent.com/nihaomengi/dsh-agent-usage-panel/v1.0.13/assets/updates.png)

## 插件自动更新

在「用量分析」顶部选择云下载图标「插件更新」，可查看当前版本、[npm 稳定版](https://registry.npmjs.org/dsh-agent-usage-panel/latest)和上次检查时间。

- **自动安装**。本机已登记的独立安装和 npm 安装默认每 24 小时检查一次。启动 Harness 时若已到期，会延迟 15 秒再检查。点「检查更新」会立即检查，在此模式下也会自动安装通过校验的新版。兼容的本机安装会优先尝试在原窗口热更新。
- **仅提醒**。每天检查一次，发现新版会在工具栏显示圆点。点「立即安装」才下载。
- **关闭**。停止定时检查，仍可手动查询和安装。此设置与用量的「立即刷新」和每分钟刷新互相独立。
- 检查只访问固定的 npm 包地址，不附带会话内容、本机账本或平台凭据。插件核对 [npm 注册表签名](https://docs.npmjs.com/about-registry-signatures/)、版本和下载文件的 SHA-512 摘要。仅接受兼容的正式版，不降级。断网或校验失败时可继续使用当前版本。
- 安装器登记的独立目录用本地清单核对文件，存在本地更改时停止替换。同级的 `dsh-agent-usage-panel-updates` 目录保存设置和每次安装前的 `backup-*` 备份。切换失败时尝试自动恢复。若需手动回退，先关闭自动更新、退出 Harness，将当前插件目录另存，再把备份目录复制为原目录名，保留其中的隐藏清单。
- npm 安装交给 Harness 插件管理器处理。源码、Git 和其他不支持自动替换的来源需要在插件管理中手动升级。更新范围仅为此插件，不更新 Agent Usage 统计程序、CC Switch 或 Harness 本身。

### 热更新

看到「支持热更新」时，兼容的独立安装会在用量查询和日志同步空闲后请求 Harness 切换插件。等候超过两分钟、宿主要求重启或文件核对失败时，面板会提示尚未生效。可用时点「重试热更新」即可重试，不重复下载。通过 npm 安装的插件遵循 Harness 插件管理器的生效方式。

热更新只在当前窗口内存中短暂交接筛选状态和一份当前视图，最长 15 秒。新版会重新读取数据。只有界面版本和宿主报告的运行版本一致，才会显示「已热更新」。从尚不支持热更新的旧版首次升级时，可能仍需重新加载插件或重启一次 Harness。

## 安装

选择一种方式即可。请在安装前核对来源，安装后按 Harness 提示启用插件。若侧栏未出现入口，完成当前任务后再重启客户端。

**通过 npm 安装**

在「插件 → 添加插件」中输入 `dsh-agent-usage-panel@1.0.13`，核对[包名和发布版本](https://www.npmjs.com/package/dsh-agent-usage-panel/v/1.0.13)后安装。使用 Web 配置的命令行用户可以运行下面的命令。

```sh
dsh plugin --profile web add dsh-agent-usage-panel@1.0.13
```

**在「发现」中搜索**

1. 在「插件 → 实验性插件」启用「自定义插件索引」。
2. 进入「发现」，选择「添加索引源」，粘贴下面的[公开索引地址](https://raw.githubusercontent.com/nihaomengi/dsh-agent-usage-panel/main/index.json)。
3. 搜索 `Agent Usage Panel`、`dsh-agent-usage-panel` 或「用量分析」，打开条目并安装。

```text
https://raw.githubusercontent.com/nihaomengi/dsh-agent-usage-panel/main/index.json
```

**通过 GitHub 发布包安装**

在「插件 → 添加插件」中粘贴[官方发布包地址](https://github.com/nihaomengi/dsh-agent-usage-panel/releases/download/v1.0.13/dsh-agent-usage-panel-1.0.13.tgz)。该包由本项目提供，无需在安装时构建。命令行用户可在 Web 配置使用以下命令。

```sh
dsh plugin --profile web add https://github.com/nihaomengi/dsh-agent-usage-panel/releases/download/v1.0.13/dsh-agent-usage-panel-1.0.13.tgz
```

以上三种方式任选一种。DeepSeek Harness 的[索引机制](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/guide/plugin-market.zh.md)允许用户选择索引源。本项目为独立社区插件，与 DeepSeek 官方无隶属关系。

## 查看和核对用量

- 选择今天、近 7 天或 30 天。今天按小时显示，跨天窗口使用系统本地日期。曲线支持切换 Token、费用和请求数，键盘方向键也可以读数。
- 趋势图下方列出当前指标的峰值时段及其占比。打开「时段明细」可按时间、费用、Token、请求数排序，逐行核对金额和用量。圆环可在费用和 Token 构成之间切换。
- 「用量与计价」显示完整数字。普通输入、缓存读取、缓存写入、其他输出和推理输出五项之和等于总 Token。缓存命中率按缓存读取除以输入合计计算。每百万 Token 均费根据已计价总额与总量计算，可能包含多种模型或费率。用量不全或有未定价 Token 时隐藏不可靠的均费。
- 点击明细行左侧的箭头展开用量、费用来源、首次和最近时间、失败记录与平均耗时。点击数字列标题切换排序方向，搜索框只过滤当前明细表。切到「完整数字」可直接核对 Token 数。点击模型名称查看其费用构成和相关会话。
- 会话内可以按时间、Token、费用和耗时排查请求，支持搜索模型、状态和报价来源。展开请求可核对缓存写入、推理、报价日期、输入档位等来源提供的字段。参考单价按所选币种 / 百万 Token 显示，保留原始美元小计，平台上报总价不做拆分。缺失的字段显示「—」，未定价用量单列。
- 绑定版额度页在快照提供相应信息时显示余额、已用量、上限、剩余百分比、剩余次数、共享模型、记录及重置时间。停用和过期后隐藏旧余量。
- 在项目栏展开「默认工作区」或其他项目，即可逐条查看所选时段内有用量的对话。只有一个项目时自动展开。点对话名查看合计、模型分布与逐次请求，点左侧箭头可分别查看「仅主对话」和各个子任务。子任务费用已计入对话合计。只在子任务中有消耗的时段也会保留对应的对话。
- 依据 Harness 日志记录的父子关系归组，同名对话用序号区分。缺少关联信息时单独展示，不按标题推断。没有会话标识的来源会标为「未关联对话」。完整目录和请求翻页需要独立模式或支持对话索引的本机账本，旧账本仍可使用会话排行。
- 点击模型查看相关会话，会话列表的「项目名称」优先显示工作区名或项目目录名。默认工作区会显示会话标题或子任务名，同名会话可用子任务标签、角色和时间区分。点击名称可查看请求明细，每页 100 条，可直接选择页码。汇总覆盖整个筛选范围。排行按费用取前 100 组，项目栏的对话清单不受此上限影响。
- 点击左上角图标可展开或收起项目列表。按项目名、对话名、子任务名或模型名搜索，使用排序按钮切换费用、Token、最近使用和名称排序。选定项目后，趋势、费用构成、排行及会话详情都只统计该项目。点击「全部项目」可返回汇总。
- 点击顶部币种按钮，按中文、英文或代码搜索。默认显示人民币。项目、趋势、排行、请求和模型参考单价按同一汇率折算。账户余额保留原币，旁列所选币种的估算值，Token、积分、次数和百分比不参与换算。
- 通过 [Frankfurter v2](https://frankfurter.dev/) 获取美元基准公开参考汇率。面板打开时按天缓存，每种报价标明自己的数据日期。点「更新汇率」可以手动刷新。不把金额、会话或凭据传给汇率服务。不同币种的报价日期可能不同，当前参考换算不还原历史结算金额。
- 可选择「人民币采用账本汇率」。也可点「自定汇率」填写 3 至 8 位字母代码和 1 美元对应的金额，覆盖单个币种。网络失败时优先保留缓存，人民币缺少报价时使用账本汇率或 6.8 的离线参考值，其他币种没有有效报价时回到美元并提示。
- 点击「本月」可查看月初至今的数据，「全部」可查看全部已接入的历史。选择「自定义」，填写开始和结束日期后点「应用时段」。默认包含首尾两天。打开「精确到分钟」可以选择跨天或同一天内的时间段，按本机时间统计，包含结束分钟。点击「修改时段」重新选择，点击任一预设可退出自定义模式。
- 自定义时段适用于用量、趋势、费用和会话请求，额度仍显示最近快照。一天内按小时、2 到 366 天按天，更长区间按月汇总。绑定 Windows 账本时，分钟筛选和完整长区间趋势需要支持该功能的统计程序。
- 在同一批数据内切换模型、会话、项目等维度时，直接显示已汇总的表格。切换日期或范围时，面板保留上一次的结果并标注其范围，直到新数据就绪。切到其他侧栏再回来时，会保留筛选条件和滚动位置。窗口内存保留最近 32 个查询，项目、时段、模型和会话分别缓存。过期后先显示同一天的旧结果，后台更新成功后再替换。宿主在本机内存中最多复用 24 份已完成的总览，合计不超过 12 MB，最多复用 5 分钟，且不会超过当前刷新间隔。缓存不会写入浏览器存储。
- 绑定本机统计程序时，连续查询复用一个空闲的只读 MCP 进程。空闲 75 秒或插件卸载后退出。配套统计程序在内存中保留最近一个筛选时段的分组，最多 4096 行，超过时完整流式计算。切换项目和模型无需重复扫描同一批数据。账本或附加数据源版本改变时重新汇总。手动和定时刷新都跳过结果与分组缓存，日志同步仍是独立命令。
- 顶部「立即刷新」绕过查询结果缓存，读取最新用量。旁边可设置自动刷新，默认每 1 分钟一次，可选预设间隔、「仅手动」或「自定义」输入 1 至 86400 秒。浏览器本地存储仅保存间隔、币种偏好和公开或自定的汇率。选「仅手动」后不定时查询，打开其他筛选条件时仍会按需加载。
- 自动刷新仅在面板可见时运行，每次读取结束后开始计时。回到已到期的面板会补刷一次。正在进行的读取不会叠加，失败时保留最近一次成功的结果。用量页在独立模式下复用未变化的日志，绑定模式下先增量同步本机已启用的数据源。在额度和接入设置页面刷新会查询 Harness 当前登录账号和读取本机快照。其他平台的 API 仅在主动查询或验证时调用。
- 「同步日志」在独立模式下重新扫描当前会话目录并显示导入结果。原始输入、缓存读、缓存写各合计一次，推理 Token 已包含在输出中。派生会话不重复计算创建前重放的历史响应。

## 每个环境自动更新模型价格

插件加载 15 秒后在后台检查一次，运行期间每半小时检查是否到期。按本机自然日去重，成功的来源当天跳过。退出 Harness 后下次启动补查，无需 Codex 定时任务。价格检查独立于每分钟用量刷新和 npm 版本更新，查询不会等待价目下载。

- **独立模式**从 [DeepSeek 官方美元价目表](https://api-docs.deepseek.com/quick_start/pricing/)读取 Flash 和 V4 Pro 的高峰、空闲单价，缓存到当前 Harness 数据目录下的 `dsh-agent-usage-panel-prices.json`。按请求所在的本地日期匹配变价记录，首次成功前使用 2026-12-30 的内置快照。仅估算已匹配的 DeepSeek 直连模型，其他渠道及未知模型单列未定价 Token。峰时按 UTC 周一到周五 01:00–04:00 和 06:00–10:00 计算，未校正中国法定节假日、渠道折扣和订阅权益。
- **绑定模式**由当前环境的 Agent Usage 执行 `prices`，与工作台共用账本、历史报价和手动单价。按来源分别检查 [LiteLLM](https://github.com/BerriAI/litellm/blob/main/model_prices_and_context_window.json)、[models.dev](https://models.dev/api.json) 和 [OpenRouter](https://openrouter.ai/api/v1/models)。
- **离线或更新失败**时保留已有价格，失败来源至少间隔一小时再试。可在「统计说明」中查看更新情况，在请求详情查看实际采用的报价日期。价格更新只下载公开数据，不发送本机模型列表、会话或密钥。设置 `AGENT_USAGE_OFFLINE=1` 可关闭后台价格请求。实际扣款以平台账单为准。

![价格更新 · 在统计说明里查看最近一次获取 DeepSeek 官方价目的日期（演示数据）](https://raw.githubusercontent.com/nihaomengi/dsh-agent-usage-panel/v1.0.13/assets/prices.png)

## 数据范围与可选接入

独立模式从 `DSH_HOME/sessions` 或默认的 `~/.dsh/sessions` 读取 `session*.jsonl`、`.zst`、`.zstd`。解析过程在本地进行，仅将计量记录保留在内存中。面板不输出对话正文、完整项目路径或会话原始 ID。项目名称只取工作区名或目录末段。列表还会从本机 Harness 的工作区和会话元数据中匹配标题、子任务标签，不截取对话正文作标题。仅本机、经 Harness 验证的所有者浏览器会话可读取面板接口。插件不上传日志，不请求在线模型，不增加监听端口。

为保护宿主资源，单次读取最多 4096 个文件、25 万条记录。超大、损坏或未完成的记录会提示数据可能不完整。
### 额度与接入设置

- 两种模式都显示「用量」「额度」「接入设置」。账号服务可用时，面板通过 Harness 官方账号扩展读取登录状态、充值和赠送钱包。未登录时请在 Harness 的「设置 → 账号」登录。插件不读取宿主凭据文件，不复制登录令牌。API 账号可能与登录账号相同，金额分开展示。
- 独立模式在「接入设置」支持通过 [DeepSeek 官方余额接口](https://api-docs.deepseek.com/api/get-user-balance/) 单次查询。API Key 只用于本次请求，不持久化。接口失败时保留未知状态。
- 绑定支持账号接入的 Windows 账本后，「接入设置」会列出预设平台。可在此单次查询，或验证后用 Windows 当前用户加密保存，后续查询不必重新输入。凭据由本机所有者通过 Harness 同源接口提交，再经独立进程标准输入送入账号中心，不写入命令行和额度快照。单次查询会在账本中更新额度快照。更换失败保留原绑定。解除绑定会删除该平台的加密凭据及受管快照，保留历史用量。
- 依赖官方客户端登录、日志或手动录入的平台在各自的接入卡里标明。平台未提供的上限和重置时间不做推算。


**Windows 绑定**

下载 [Agent Usage 1.4.1](https://github.com/nihaomengi/Agent-Usage/releases/tag/v1.4.1) 的 Windows x64 包并完整解压。菜单里的币种换算、当前 Harness 登录钱包、DeepSeek API 单次查询和本地会话统计可独立使用。多平台账号接入需要绑定账本。已有绑定时，保留原来的数据目录和配置即可。

新用户在 Harness 数据目录（默认 `~/.dsh`，自定义时为 `DSH_HOME`）中创建 `dsh-agent-usage.json`。只填写自己信任的本机程序的绝对路径，示例中的路径请换成实际解压位置。请勿把任何密钥写入此文件。

```json
{"executable":"D:/Apps/Agent-Usage/agent-usage.exe"}
```

如果 Windows 上已通过 [Agent Usage](https://github.com/nihaomengi/Agent-Usage) 安装器绑定了 `DSH_HOME/dsh-agent-usage.json`，本插件会复用绑定的 `agent-usage.exe`。此模式下选用「全部 Agent」查看已接入的账本，「额度」查看最近保存的余额与重置时间。点「同步日志」会调用本地程序增量导入已启用的数据源。请只使用本人信任的安装器及程序路径。原有侧栏版用户可停用旧面板，避免同时出现两个入口。

## 开发与使用许可

支持 Harness 0.2.1 至 0.3.0 之前的兼容版本，使用 Node.js 22.15+ 的 Zstandard 支持。测试环境为 Windows x64、Harness 0.2.2-rc.5 和 Node.js 22.22.3。无需安装第三方依赖。

```sh
node --test tests/*.mjs
npm pack --ignore-scripts
```

[免费使用许可](LICENSE)允许他人免费安装使用，并允许插件市场提供未修改的官方安装包。保留其他权利。

## 引用与致谢

- 汇率数据来自 [Frankfurter](https://frankfurter.dev/)。当前登录钱包使用 Harness 的 `@deepseek-ai/dsh-client-ui-settings-account` 与 `@deepseek-ai/dsh-deepseek-account` 接口，独立 API 查询依据 [DeepSeek 余额文档](https://api-docs.deepseek.com/api/get-user-balance/)。

- 插件热更新使用 Harness 提供的 [宿主热重载](https://www.npmjs.com/package/@deepseek-ai/dsh-hmr) 和 [客户端模块](https://www.npmjs.com/package/@deepseek-ai/dsh-client-modules) 接口。
- 项目列表、用量总览和图表排版参考了作者在 CC Switch 中使用的个人版 Codex Usage 面板。
- 本插件的侧栏面板和本机连接沿用了 [nihaomengi 的 Agent Usage 绑定版](https://github.com/nihaomengi/Agent-Usage/tree/4bc8e4c765298e6b15ec7567403de4ee9624a5c2/plugins/deepseek-harness)的实现。感谢 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 团队提供的[侧栏入口](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/client/ui-sidebar/README.zh.md)、[主面板接口](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/client/ui-layout/README.zh.md)和[插件索引规范](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/guide/plugin-market.zh.md)。界面使用宿主提供的 [React](https://react.dev/)。
- 独立模式按 [DeepSeek API 官方价目表](https://api-docs.deepseek.com/quick_start/pricing/)估算费用。多帧 Zstandard 日志按 [Y. Collet 和 M. Kucherawy 编写的 RFC 8878 第 3.1 节](https://www.rfc-editor.org/rfc/rfc8878.html#section-3.1)划分帧，使用 [Node.js 的 Zstandard 接口](https://nodejs.org/api/zlib.html#zlibzstddecompresssyncbuffer-options)解压。
- 绑定模式使用 [Agent Usage 账本](https://github.com/nihaomengi/Agent-Usage#引用与致谢)中的金额。工作台的内置价目表沿用了 [zJay26 / Codex Usage v3.0.0](https://github.com/zJay26/codex-usage/blob/v3.0.0/internal/pricing/catalog.json) 的数据，原作者为 Codex Usage contributors，保留其 [MIT 许可](https://github.com/zJay26/codex-usage/blob/v3.0.0/LICENSE)。工作台还收录了 [BerriAI / LiteLLM](https://github.com/BerriAI/litellm/blob/main/model_prices_and_context_window.json) 的部分报价，详见[上游许可](https://github.com/BerriAI/litellm/blob/main/LICENSE)。

项目署名仅适用于本项目制作的内容。第三方组件和资料保留各自的署名与许可。
