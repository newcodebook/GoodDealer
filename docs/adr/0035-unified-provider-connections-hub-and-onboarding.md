# ADR-0035：统一平台连接中心、四步接入流与多平台首次引导

状态：Accepted，2026-11-26。

## 背景

随着 12 首发平台（ADR-0027）的 Native Service 陆续落地，设置页与首次引导中的 Provider 接入体验出现了结构性割裂：

1. **双层冗余与平台拆分**：设置页上半部分只读展示按角色拆分的连接清单，下半部分另行瀑布式堆叠 11 张各自轮询、各自映射错误码的维护面板；Spaceship 已在 Host 合并为单连接单凭据槽，但 UI 仍拆为 Registrar 与 SellerHub 两张卡片；Cloudflare 被拆散在引导页、衍生 Registrar、独立 Registrar 账户与被拒清理四个入口。
2. **非连接职责混入设置连接页**：便携加密备份按钮放在连接维护区；Porkbun 单域名 DNS 记录读取与注册局委派读取放在设置连接行内，而不是「DNS 与验证」页。
3. **凭据录入脱离准备上下文且超时过短**：点击连接即直接打开无权限提示的原生窗口（120 秒超时），Sedo 四字段需连续弹出多轮窗口，不利于用户在官方后台核对最小 scope 或过 2FA。
4. **首次引导与已接能力脱节**：首次接入引导只渲染 Cloudflare DNS 单张卡片，导致具备完整库存归集能力的已实现平台无法在首次引导中直接导入资产。

## 决策

1. **独立顶层「平台管理（Platforms）」页面与单层多账号通道视图（Connections Hub）**：
   - 将平台接入管理从桌面设置页抽离，提升为工作区顶层导航路由 `platforms`（中文「平台管理」、英文「Platforms」，与资产库、销售、DNS 并列）；设置页在生产组合中隐藏平台连接分区并默认进入「设备与运行态」（`ConnectionsSection` 类型契约与视觉夹具保持向后兼容）。
   - 页面采用社交媒体管理工具式的**单层统一通道视图**（不再上下拆分为“已连接卡片区”与“12 平台目录区”）：由协议 `capability-manifest` 与 Host 准入共同驱动的 12 首发平台各自占一个通道卡片（支持按 `全部`、`注册商`、`DNS`、`交易市场`、`获取` 筛选），每个平台已连接的 0 / 1 / N 个账号直接内聚在该平台卡片内部的账号列表行，紧邻同位置的 `+ 添加账号` 按钮；卡片同时诚实展示可连接、受资格/授权门禁限制与规划中状态。
   - Spaceship 按 `connectionId` 合并为单账号行，同时承载 `Registrar` 与 `SellerHub` 角色；Cloudflare 统一收口到同一 Cloudflare 通道卡片下（聚合 Zone DNS、衍生 Registrar、独立 Registrar 账户以及被拒凭据清理与异常提示）。
   - 断开任意非已撤销连接前必须经风险确认弹窗，写明将清除本机凭据槽、影响的全部角色以及“本地既有域名资产保留”原则。

2. **边界内移，职责归位**：
   - 便携加密备份（GDBK v2）从「平台连接」迁入设置「关于与本地数据」分区，成为独立的本地数据保护卡片。
   - Porkbun 单域名 `observe-dns` 与 `observe-delegation` 操作从设置连接行迁入「DNS 与验证」页面，按 ADR-0034 原则让用户在排查 DNS 与委派问题的位置就地触发。

3. **标准化的四步连接流与 Native 录入改善**：
   - 保持“零秘密跨出 Native 边界”的安全契约（[ADR-0006](0006-runtime-and-security-boundaries.md)、[ADR-0025](0025-linux-secret-service-custody.md)）与既有窄 Tauri 命令面不变。
   - **第一步（连接准备，WebView 非秘密域）**：在打开原生录入窗口前展示准备弹窗，支持为全部可连接平台填写用户自定义的**账户名称**（`displayLabel`，Afternic 必填，其余平台选填并默认回退至平台名称；经 `@gooddealer/client-core` Zod schema、`local-storage` 内部标签校验（`valid_connection_label`）与 `src-tauri` IPC 边界校验后持久化至 `local_provider_connections.display_label`，并直接用于通道行与批量/DNS 账号选择器展示，不再依赖 UUID 截断或固定平台名），同时列出推荐最小 scope（支持一键复制）、平台接入前置说明（如 Cloudflare 在 DNS Zone 与 Registrar 账户间切换、Atom Beta 准入门槛、Porkbun 单域名 API 开关），以及“仅加密存本机、不上传云端”说明。
   - **第二步（安全录入，Native OS 窗口）**：将 Linux GTK 与 Windows Win32 原生录入窗口的超时从 120 秒放宽至 300 秒（5 分钟），内嵌静态本机托管提示，并将 Sedo 的四项凭据（Partner ID、Username、Sign key、Password）在 Linux/Windows 上合并为单窗四字段一次录入。
   - **第三步（预检对账进度）**与 **第四步（结果回执）**：准备弹窗跟随 Host 通道状态展示进行中进度与最终回执（包括已确认结果、导入统计或 Host 返回的拒绝/权限原因），失败或取消不落盘半成品连接。

4. **多平台首次引导（Onboarding）**：
   - 首次引导的「连接账户」步骤不再硬编码只展示 Cloudflare，而是动态读取 Host 提供的全部已组合平台端口，在严格遵循 Host `writable`、`qualified`、`entitled`、`capturable` 门禁的前提下按角色分组展示。
   - 在引导中连接支持库存归集的平台后，重新读取工作区权威发布快照，使「首次归集」与「完成」步骤如实反映已导入的域名数量，同时保留手动添加域名与跳过入口。

5. **向后兼容的读模型修正**：
   - `packages/client-core` 中 `settings-read` 的连接角色数组上限修正为 4（对应 ADR-0027 四种角色），`providerMethod` 对所有 8 个已实现官方 API 平台统一报告 `"api"`，其余未实现平台保持 `null`。

## 影响

- 新增/重构桌面端 `ConnectionsHub`、12 平台目录元数据及 `PorkbunDnsTools`，全部界面文本经 `@gooddealer/i18n` 双语校验、全部样式遵守 `@gooddealer/ui` 品牌 Token，不引入任何新的 Tauri IPC 命令或绕过 Host 资格登记。
- `crates/secure-host-core` 的公开导出面和文件清单保持不变，满足最终表面策略测试。
- 当前未取得 ADR-0027 生产资格的能力在非 `development-qualification` 调试构建下仍保持拒绝执行，UI 如实展示 Host 返回的不可用原因。
