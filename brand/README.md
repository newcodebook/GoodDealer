# GoodDealer Design System

GoodDealer 是一款「本地执行、云端同步」的域名资产管理桌面客户端（Tauri）：域名投资人在一个界面统一管理分散在多个平台上的资产——注册信息、DNS、价格、销售状态、所有权验证、竞价与购买、批量操作。首发范围涵盖 12 个平台：Cloudflare、Spaceship（含 SellerHub）、Atom（含 AtomRegistrar）、Afternic、Namecheap、Dynadot、GoDaddy、Porkbun、Sedo、阿里云（Alibaba Cloud）、易名（eName）与 22.cn；一个平台可同时是注册商、DNS、交易市场和获取渠道（`docs/adr/0027-multi-platform-domain-providers-and-marketplaces.md`）。最多两台绑定设备，单活动设备持有执行权（Active 金实心点 / Standby 蓝空心点）；平台凭据永不上云。

**视觉气质**：私人银行终端 / 硬件钱包，而非通用 SaaS。资产感（金）、掌控感（黑）、安全感（蓝）。桌面客户端默认中文优先（zh-CN 默认 locale，en-US 其次）；公开官网（`apps/marketing-web`）为兼顾全球域名投资人检索，根路径 `/` 为英文（`x-default`），简体中文位于 `/zh/`。

## Sources

- Codebase: `GoodDealer/` monorepo（本地挂载，只读）。`apps/desktop`、`apps/account-web` 与 `packages/ui` 已按本目录重建，`apps/admin-web` 生产入口为 fail-closed 边界探针、全部 12 个运营台界面位于 `visual-fixtures` 设计宿主。**本目录是设计参考，生产以 `packages/ui` 为准**：token 取值以 `packages/ui/src/tokens/` 为准，两边同名的 token 必须同值（由 `scripts/brand-adherence-policy.mjs` 检查），只在本目录出现的名字仅供规范页面使用；组件行为以 `@gooddealer/ui` 为准。新界面的设计依据：
  - `brand/README.md` 品牌视觉规范（色彩 70/20/10、金色分层、红线）
  - `brand/logo/SPEC.md` 主标制图规范（本项目已重设计为「圩印 Coin Seal」：外圆内方 + 骑缝；完整规范见 `guidelines/coin-seal-spec.html`）
  - `brand/tokens/*.css` 参考 token（`--gd-*` 与语义别名）
  - `brand/references.md` 风格对标（Linear 工艺 / Carbon 密度 / Kraken 表格 / Mercury 文案 / Amex 金色纪律）
  - `docs/UX_FLOWS.md`、`docs/PRODUCT_REQUIREMENTS.md`、`docs/GLOSSARY.md`、`docs/USER_JOURNEYS.md` 界面流程与术语
- 无 Figma、无成品 UI 截图。UI kit 屏幕是按上述文档首次实例化，非对既有界面的复刻。

## CONTENT FUNDAMENTALS

- **语气**：Mercury 式克制——安静、精确、不营销。陈述事实与数量，不感叹（全库无"！"）。"金越少越贵"同样适用于文案：短句、名词化标题（"批量差异预览""冲突中心""人工任务收件箱"）。
- **精确数字是尊重**：确认按钮永远带实际数量（"将提交 823 项修改"），禁止只写"确定"的模糊按钮。数量、时间、Revision 常驻可见（"未同步修改 3 · 最后同步 14:02"）。
- **中英混排**：产品术语保留英文原词并首字母大写或全大写：`Active` / `Standby` / `Revision` / `Outbox` / `Epoch` / `License` / `BIN`；状态徽章用全大写等宽（`SYNCED`）。中文与英文/数字之间留一个空格宽的呼吸（排版由字体处理，文案不强制加空格）。
- **人称**：对用户用"您"不常见——直接祈使或描述（"选择域名后生成计划""旧设备排空后……"）。系统自述用产品名（"数据来自 GoodDealer Cloud"）。
- **安全与风险文案**：说明为什么与后果，不吓唬。危险操作按三档视觉分级（常规蓝 / 需留意橙 / 高风险红）；高风险（Nameserver 变更[注册商处理]、Sold 覆盖）走确认仪式——陈述后果 + 精确数量入按钮 + 承认门解锁危险主操作 + 提供「仅提交常规·跳过危险子集」出口，并给出回滚路径。区分 NS 与 DNS 记录：Nameserver 变更由注册商处理（高风险），DNS 记录（A/CNAME/TXT/MX）由 DNS 提供商即时下发（需留意档，说明影响即可）。规范见 `guidelines/risk-confirmation.html`，实例见桌面 UI kit 批量执行确认。
- **无 emoji**。状态一律用色点、徽章、图标表达。
- **能力不可用要说明来源**：平台未授予 API 访问、能力尚未资格化、平台不支持三种情况文案各不相同，并指出门槛来自哪里（例如"Atom 要求 500 个以上 Listing 才开放 API"）。不渲染成可点击的禁用按钮假装可用。
- **出价逐次确认**：每次出价都是独立资金确认，按钮带金额与截止时间（"出价 USD 1,200 · 截止 14:30"）；不出现"自动加价""最高出到"之类控件。
- **不提供 CSV 导入**；资产来自平台观察导入或手动添加。没有 API 的操作呈现为"在平台页面完成后回来对账"的人工任务，不出现内嵌浏览器状态。
- 示例（来自 docs）："只读视图始终显示'数据来自 GoodDealer Cloud'、云端数据截至时间"；"'重试失败项'只选择 failed_retryable，不会重提成功项"。

## VISUAL FOUNDATIONS

- **色彩 70/20/10**：黑是舞台（`#0A0B0F` 墨黑带蓝偏，禁纯黑）、金是主角（≤20%，越少越贵）、蓝是工作人员（系统语言）。面板 `#10131A`，描线 `#1E2230`。
- **金色分层（核心决策）**：品牌层 = 105° 流沙金渐变（`#F2D488→#D4A437→#8A671D`），只用于 Logo ≥48px、开屏、徽章、营销；功能层 = 纯色 `#D4A437`，界面内一切估值数字、图标、描边。红线：禁高饱和纯金 `#FFD700`；金蓝不混渐变（唯一例外：数据可视化"投入→增值"序列）；蓝永远哑光（蓝一上渐变/辉光即塌成 Web3）；金不做大面积填充与正文。
- **文本**：雾白 `#EAE8E1`（非纯白）、次级 `#9CA2B2`。估值/金额 = 本色金 + `tabular-nums` 等宽。
- **字体**：正文与中文用各平台系统界面字体——原生桌面感来自系统字形本身（macOS SF Pro + 苹方 PingFang SC；Windows Segoe UI Variable / Segoe UI + 微软雅黑 Microsoft YaHei UI；Linux Noto Sans + Noto Sans CJK SC / 思源黑体）。数字/代码/域名/估值一律 JetBrains Mono，且是唯一随应用打包的字体，保证金色等宽数字在各平台完全一致。品牌辨识度由金色等宽数字、Coin Seal、色彩与版式承担，不靠专有西文字体；不引入 Inter / Space Grotesk 等 webfont。UI 基准 13px；表头 11px 大写 +0.08em 字距。
- **层次**：Linear 式——用描线色阶（`--gd-line` → `--gd-line-strong`）与面板色阶构建层次，不用透明度叠层。阴影安静（overlay 才有大阴影）。数据表面（表格/表单/diff）完全不透明；半透明 + 低强度 blur 仅限壳层（侧边栏、命令面板、模态遮罩）。
- **圆角**：小而克制——按钮/输入 5px、卡片 7px、对话框 10px、药丸 999px。原生桌面感，非 Web 圆润。
- **动效**：克制。120–160ms ease-out 淡入/2px 位移；无弹跳、无弹簧。悬停 = 面板提亮一档（`--gd-panel-raised`）或描线变亮；按下 = 颜色加深（蓝 `#2F62D8`），不缩放。系统级时长/缓动用 `--dur-fast/-base/-slow` 与 `--ease-out`（`tokens/spacing.css`）；`tokens/motion.css` 仅承载品牌层（`--gd-motion-*` 时长、`--gd-ease-*` 缓动）。**品牌动效**（开屏/成交/绑定/解锁/交权，从 Coin Seal 长出）另属「可表现」层：绑定类 `.gd-strike/.gd-seam/.gd-ripple/.gd-spin/.gd-gilt/.gd-draw/.gd-unlock/.gd-failover` + `--gd-motion-*` token，规范见 `guidelines/brand-motion.html`；`prefers-reduced-motion` 自动关闭品牌层、保留系统 transition。品牌华彩绝不泄进密集数据界面。
- **焦点态**：清晰的 2px 蓝色 ring（键盘优先，Raycast/Linear 心智）。
- **卡片**：`--gd-panel` 底 + 1px `--gd-line` 描边 + 7px 圆角 + 微阴影；禁"彩色左边框卡片"模式。
- **数据可视化**：蓝 = 投入/过程，金 = 增值/结果，灰 `#6E7482` = 回撤/中性；辅助线/基线用描线色；数据标签等宽字体。
- **语义扩展色**（本系统新增，见 Intentional additions）：成功 `#5CAE7D`、危险 `#E5735F`、警告 `#E08A48`——哑光、深底可读、与金保持距离。
- **界面语义**：同步状态 = 蓝色药丸（`SYNCED`）；执行权 = 金实心点，Standby = 蓝空心点；估值 = 金色等宽数字。

## INFORMATION HIERARCHY（信息层级规范 · 系统性）

一套封闭、可执行的层级系统，横跨**文字 / 颜色 / 组件 / 页面**四个尺度。规则：任何元素通过下述「角色」表达层级——不手动定字号、不用临时灰值。规范源：`tokens/hierarchy.css`；specimen：`guidelines/hierarchy.html`（文本角色）、`emphasis.html`（注意力阶梯）、`layering.html`（高度阶梯）、`page-zoning.html`（页面分区）。

### 1) 文字 — 封闭文本角色集（9 个，全局 class）
| 角色 | class | 规格 | 用途 |
| --- | --- | --- | --- |
| display | `.gd-t-display` | 40/600 -0.01em · text-1 | 仅营销/开屏 |
| title | `.gd-t-title` | 20/600 · text-1 | 页/视图标题 |
| section | `.gd-t-section` | 16/600 · text-1 | 区块标题 |
| panel | `.gd-t-panel` | 14/600 · text-1 | 面板标题 |
| label | `.gd-t-label` | 11/500 +0.08em UPPER · text-2 | 表头/字段名/KPI 标签 |
| body / body-2 | `.gd-t-body(-2)` | 13/400 · text-1 / text-2 | 正文 / 次要正文 |
| meta | `.gd-t-meta` | 11/400 · text-3 | 时间戳/ID/提示/占位 |
| metric / metric-sm | `.gd-t-metric(-sm)` | 28 / 16 · mono tabular | KPI 数字 / 行内值 |
| code / code-sm | `.gd-t-code(-sm)` | 12 / 11 · mono tabular · 颜色、字重、行高随所在文字 | 记录/域名/ID/时间 |

### 2) 颜色 — 中性明度阶 + 单义强调
- **中性明度阶（结构，无语义）**：ink `#0A0B0F` → panel `#10131A` → raised `#14171F` → line `#1E2230` → line-strong `#2A3040` → text-3 `#80879B` → text-2 `#9CA2B2` → text-1 `#EAE8E1`。层次靠此阶推进。
- **文本 3 级**：`--text-1/2/3`（主/次/三）。禁用/更弱 = text-3 + opacity。
- **单义强调（一色一义）**：`--emphasis-value`(金)=金额/所有权/品牌时刻；`--emphasis-system`(蓝)=交互/同步/链接。状态另属：success/warning/danger（语义，非装饰）。金占比 ≤20%。

### 3) 组件 — 每个原语映射到角色 + 注意力档（E1 响→E4 静）
- **注意力阶梯**：`Button` primary=E1（实心蓝，每视图一个）· secondary=E2（描边/提亮）· ghost=E3 · 链接/文本=E4。`IconButton`=E3。危险动作走 danger 语义色。
- **高度阶梯（L0–L4）**：`--surface-app` app → `--surface-card` region/card（`Panel`/`Toolbar region`）→ `--surface-raised` 悬停/当前行 → `--surface-chrome` 标题/状态栏 → `--surface-raised` 浮层（唯一大阴影）。区块间 1px `--gd-line` 缝合，不用投影堆叠。
- **文本角色映射**：`Table` 表头=label、单元=body/code、估值=metric-sm(金)；`KpiStat`=label+metric+meta；`Panel` 标题=panel；`Badge`=mono label 尺度；`StatusBar`=meta(mono)。
- **密度 3 档**：compact 32 / regular 40 / spacious 48（表格与控件同源）。

### 4) 页面 — 信息分区 + 焦点法则
- **6 固定带**（自上而下，注意力递减）：① 标题栏(标识/环境) → ② 工具栏(导航+⌘K, E2) → ③ 指标 Ribbon(概览/次焦点) → ④ 工作面/数据表(**主焦点 E1，最大视觉权重**) → ⑤ 动作层(BatchBar，按需浮现) → ⑥ 状态栏(环境)。
- **焦点法则**：每页恰好一个主焦点（工作面）；概览为次，壳层为环境。
- **深度轴**：面对万行不直接展开——摘要层 → 分组层 → 明细层（虚拟滚动），见 UX_FLOWS。

## NATIVE DESKTOP FORM（原生桌面形态，非 SaaS）

对标私人银行终端 / 硬件钱包 / 原生桌面软件（Ledger Live、Linear、Warp、Kraken Pro），刻意避开通用 SaaS 网页观感。规范见 `guidelines/native-chrome.html`。

- **窗口壳层**：`WindowChrome` 提供标题栏（品牌标 + 居中上下文 + 窗口控制键）；应用坐落于深色「桌面」之上、带窗口圆角与外阴影——像原生窗口，不像网页。
- **命令工具栏**：`Toolbar` 主栏含 ⌘K 命令域（Raycast/Linear 心智）；次栏（`region`）承载筛选与主动作，而非页面顶部漂浮的 CTA 行。
- **终端式状态栏**：`StatusBar` 常驻底部，等宽、hairline 分段，显示同步态 / 未同步数 / 最后同步 / Revision / Active 设备 / Epoch / License——原生软件最强信号。
- **缝合式区块**：内容区用 1px 描线彼此缝合、边到边（KPI 用分隔条 ribbon 而非漂浮卡片网格），结构面无投影；圆角只留给交互控件（按钮/输入/药丸），结构区块方角。
- **金色克制**：chrome 中金色仅作 hairline（激活导航条、Active 设备点、金额数字），绝不大面积。

## LAYOUT ROBUSTNESS（布局稳健 · 可执行）

从 BatchBar 竖排事故沉淀的红线——浮层与紧凑横条的宽度约束：

- **自动宽度浮层的居中**：绝不用 `left:50% + translateX(-50%)` 给「内容定宽」的浮层居中。绝对定位盒的收缩宽度被「50% 锚点→容器右缘」的距离夹死，内容一旦超出就竖排/挤压而非横向溢出。**统一做法**：整宽 flex 容器承载——`position:absolute;left:0;right:0;display:flex;justify-content:center;pointer-events:none`，浮层自身 `pointer-events:auto`；或给浮层 `width:max-content`。BatchBar 浮层即用前者。
- **例外仅限单行短文**：`left:50%/translateX(-50%)` 只允许用于**必然单行**的浮层，且必须 `white-space:nowrap` + 内容短到不撞右缘（`WindowChrome` 居中上下文、`Tooltip` 气泡即此类，已合规）。
- **紧凑横条**（BatchBar / Toolbar / StatusBar）：文字块一律 `white-space:nowrap`；分组用 flex `gap` 与显式分隔符（`.gd-batchbar-sep`），不靠空白符或 auto 宽度承载多元素；计数/标签做成定宽 chip 锚点，避免被压缩。
- **审查通过**：全库 `left:50%/translateX(-50%)` 两处——WindowChrome context、Tooltip bubble（均为 nowrap 短文，安全）；BatchBar 已改整宽 flex，不再使用。新增浮层须过此三条。

## ICONOGRAPHY

- **品牌场景图标**（随库提供，`assets/icons/`）：`keyhole.svg`（安全能力：外圆内方金库 + 核心锁孔；本地密钥、设备门禁）、`active-lease.svg`（骑缝双持：金实心 = 执行设备，蓝空心 = Standby）。徽章体系 `assets/graphics/seal.svg`（铸缘金印：铣边铸币 + 外圆内方 + 骑缝；认证/会员/成交凭证）；辅助图形 `sand-flow.svg`（圩纹：同心钱波 + 内方节点，开屏/底纹）、`ascent.svg`（涨值：投入蓝→增值金的递增钱，营销/空状态）。
- **功能图标**：代码库无图标集。**替代：Lucide（CDN）**，1.5px 描边与几何无衬线气质匹配；尺寸 14/16px，颜色随文本层级（`--text-muted` 默认，激活为 `--gd-text` 或语义色）。金色图标仅用于价值时刻。需要品牌定制图标集时替换。
- **无 emoji、无 Unicode 字符图标**。状态用色点（StatusDot）与徽章（Badge）。
- Logo 使用规矩（见 `guidelines/coin-seal-spec.html`）：≥48px 用渐变 `mark.svg`；24–48px 强制单色 `mark-flat.svg`；≤20px 用无缝版 `mark-16.svg`；金/浅底用 `mark-ink.svg`；Tauri 的 ICO/ICNS/平台 PNG 直接由生产资产 `packages/ui/src/assets/logo/mark.svg` 生成，`app-icon-tile.svg` 只承载带底展示稿；禁旋转/拉伸/改色/辉光/描边/圆角方孔/填实方孔；内方永远直角正交、骑缝永远垂直居中；安全区 = 内方 □（Ø⅓，30U）。

## Intentional additions

品牌只定义三色体系；以下为界面必需的最小扩展，均已按"哑光、深底、远离金"的红线调校：

- 语义状态色 success/danger/warning（操作结果、风险分级——UX_FLOWS 要求成功/失败/高风险的视觉分级）
- `--gd-line-strong`、`--gd-text-faint`、tint 色（选中行、徽章底）
- Lucide 功能图标集（CDN 替代，见 ICONOGRAPHY）
- 组件库为标准集；生产组件与完整清单见 `packages/ui/src/index.ts`
- 原生桌面壳层 `WindowChrome` / `Toolbar` / `StatusBar`（references.md 指向 Warp 状态栏、Linear/Raycast 壳层工艺——去 SaaS 化的界面语言）

## FONTS — 系统字体 + 打包等宽

- **决策**：放弃专有西文 webfont（General Sans 的 ITF FFL 禁止经公开仓库分发；中文 webfont 体积以 MB 计），改用平台系统字体。这与绝大多数中文桌面软件一致，也最贴合「原生桌面形态」。
- **字体栈顺序**：西文字体在前、中文在后，使西文与数字落在 SF Pro / Segoe UI，汉字回落到苹方 / 雅黑 / Noto Sans CJK SC。逐个写出字体名，不用 `system-ui`（中文 Windows 上可能把西文也解析为雅黑）。
- **跨平台差异**：字形与字宽随平台变化——表格列宽、按钮宽度须留余量，界面需在 macOS / Windows / Linux 各自检查。
- **打包**：生产只打包 JetBrains Mono（OFL-1.1，`@fontsource-variable/jetbrains-mono`，见 `packages/ui/src/tokens/fonts.css`）。本目录的 specimen 页面经 CDN 加载 JetBrains Mono，仅供参考预览。
- **Wordmark**：若需要品牌化的「GoodDealer」字标，应使用转曲后的 SVG 图形资产，而不是运行时字体。

## Index

- `styles.css` — 全局入口（@import tokens/*）
- `tokens/` — colors / typography / spacing / fonts / base
- `assets/` — logo（5 版本）、graphics（3）、icons（2）
- `guidelines/` — 规范 specimen 卡片
- `components/` — 23 个组件：
  - buttons/: Button, IconButton
  - inputs/: Input, Select, Checkbox, Switch
  - table/（核心）: Table, BatchBar, Pagination
  - status/: Badge, StatusDot, Money, DiffValue, Tag, ProgressBar
  - overlay/: Dialog, Tooltip
  - navigation/: Tabs, StatusBar
  - surfaces/: Panel, KpiStat, Toolbar, WindowChrome
- `ui_kits/desktop/` — 桌面客户端 UI kit（接入 Onboarding / 资产库 / 域名详情 / 批量差异预览 / 续费 / 同步中心·Outbox / 销售管理·议价交割 / DNS 与验证 / 冲突中心 / 人工任务 / 操作历史·回滚 / 设置·设备门禁）
- `ui_kits/account-web/` — 用户后台 UI kit（`apps/account-web`，云端/账户侧 Web）：概览 / 订阅与许可 / 设备 / 账单发票 / 安全 / 云端数据只读 / 账户设置 / 下载客户端。Web-native 全屏壳层，运营密度
- `ui_kits/admin-web/` — 管理员后台 UI kit（`apps/admin-web`，运营方内部控制台）：运营概览 / 客户 / 许可与订阅 / 设备舰队 / 计费营收 / 同步与基础设施 / 支持工单 / 审计日志 / 系统配置 / 公告。分组侧栏 + Production 环境标 + 系统健康状态栏
- `_ds_bundle.js` — 由 `_ds_manifest.json` 中的组件与三套 `ui_kits/` 的 `.jsx` / `data.js` 权威源确定性生成；页面在本地源之前加载它。修改源后运行 `pnpm brand:bundle`，用 `pnpm brand:bundle --check` 验证一致性；不要直接编辑生成物
- `SKILL.md` — agent 使用指南
