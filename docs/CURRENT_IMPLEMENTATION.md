# 当前实现与源码入口

恢复持续实施任务时，先读 [完整任务目标与约束](IMPLEMENTATION_GOAL.md)，再核对本页、Git 与执行台账；本页的局部实现不能缩减总任务。

本文件记录开发状态，不重新定义产品范围。功能目标来自产品需求、用户决策和适用 ADR；
营销和设计材料不构成技术指令。未实现、未组合、未取得真实环境证据是不同的交付工作，
不能互相替代，也不能自动成为永久限制。最新需求对谈见 [产品对谈](PRODUCT_DISCOVERY.md)。

## ADR-0036 终态正交架构（Milestones 0–6 已落地，待 Milestone 7 实盘切替验收）

仓库已完成从旧版 8 套按平台竖井隔离的命令/状态机向 [ADR-0036](adr/0036-domain-capability-adapters-and-unified-execution.md) 正交终态架构的整体重构：

- **Secure Host 核心能力正交层（`crates/secure-host-core/src/adapters/` 与 `credentials.rs`）**：
  - 定义 `RegistrarInventoryAdapter`、`RegistrarNameserverAdapter`、`DnsZoneInventoryAdapter`、`DnsRecordReadAdapter`、`DnsVerificationTxtAdapter`、`DnsZoneProvisionAdapter`、`MarketplaceInventoryAdapter`、`MarketplaceListingWriteAdapter`、`MarketplaceOwnershipChallengeAdapter` 与 `PublicDelegationProbe` 10 个正交 trait，通过单一 `AdapterRegistry` 按 `(ProviderPlatform, capability)` 解析具体适配器，不再保留按平台割裂的多套命令与状态机。
  - 凭据管理统一收敛至 `credentials.rs`（`load/publish/rotate/purge_provider_credential_guarded`），支持同账号 **原地轮换与能力升级（in-place rotation）**：递增 `credential_generation`，数据库触发器保证 `account_fingerprint` 与 `connection_incarnation_id` 终身不可跨账号切换。
- **Local Storage 领域调度与持久工作流（`crates/local-storage/src/active_workspace/business/`）**：
  - `DomainCapabilityResolver`（`capability_resolver.rs`）依据域名在绑定表的实时属性（所属注册商、DNS 服务商与 Zone 观察）及 `@gooddealer/protocol/domain-providers` 共享能力描述符，按业务意图推导单步或多平台因果 DAG 执行图；包含**一键切换 DNS 服务商（`SwitchDnsProvider`）**——自动推导目标建区（支持 Cloudflare 与阿里云 `Alidns` Zone Provision）、安全导入已观测 DNS 记录（跳过 SOA/NS）、注册局改 NS（或当 Cloudflare Registrar 等无官方改 NS API 时生成受导人工步骤）及基于 DoH 与 Zone 激活轮询的 ADR-0033 Zone 接替与解绑。
  - `DurableWorkflowEngine`（`workflow_engine.rs`）以统一的 `operation_plan_steps`、`workflow_step_reconciliations`、`workflow_effective_attempts` 视图、`manual_tasks` 与 `ProviderExecutionEvidenceV2` 签名证据流（3 个封闭签名用途：V2 操作批准、设备审计、执行事实）驱动执行，支持 `0ms` 立即锚点投影（`marketplace_immediate_anchors`）、双进程冷启动对账恢复以及人工任务在线状态重查自动解锁下游节点。
- **Desktop V2 Tauri 桥与意图驱动 UI**：
  - Tauri 命令面已从旧版 101 条垂直命令收敛至 54 条窄命令，其中 12 条统一 V2 命令（`provider_connection_{connect,rotate,refresh,revoke,status}`、`provider_domain_observe`、`workflow_{capabilities_read,plan_preview,plan_approve,plan_status,plan_cancel}`、`manual_task_recheck`）承担全部多平台接入与工作流执行，并已移除历史按平台命名的命令与兼容层。
  - Desktop 生产入口已组合：`ConnectionsHub`（含连接与原地凭据轮换/升权）、`WorkflowWorkbench` + `WorkflowProgressDrawer`（多平台发布/改价/条款编辑/下架/复核/批量 DNS 切换，由能力描述符动态驱动货币交集与平台扩展字段）、`ListingRepriceDialog`（兼容 USD/EUR/GBP/CNY 改价与实时 `onWorkspaceUpdated` 合并对账）、`SwitchDnsModal`（可从域名详情、DNS 健康页行操作及资产库多选发起）、`DomainDetail` 单域实时观测与 `ManualTaskInbox` 在线重查推动工作流继续推进。
  - Milestone 7 洁净重建（导出旧数据、洁净库重建、六平台重连、非秘密数据回导及 `--live-investor-suite` `stage1`–`stage4` 实盘与线上 VPS 部署验收）**等待明确人工批准后执行**，严禁在未获批前触碰本机实盘 SQLCipher 库、OS Keychain 或共享开发 Cloud。

## 平台客户进度（V2 正交适配器覆盖与历史实盘基线）

| 平台 | V2 能力适配器实现 | 当前客户流程 | 真实账号验收 |
| --- | --- | --- | --- |
| Cloudflare | Registrar Inventory + DNS Zone/Record Read + DNS Verification TXT + DNS Zone Provision/Import/Delete | 统一多角色账户连接（自动探测 `dns`/`registrar`）、原地轮换、多 Zone 扫描与 TXT 摘要脱敏过滤、一键切换 DNS 目标建区与安全导记录、SellerHub TXT 自动验证；Cloudflare Registrar 无官方改 NS API 时自动转为受导人工任务 | 历史 V1 Linux 受控实盘已验；V2 架构单测/契约全过，Milestone 7 待实盘复验 |
| Afternic | Marketplace Inventory + Listing Write（`Create`/`Update`/`Reprice`/`Delist`/`OwnershipReview`） | 整美元规则描述符校验、BuyNow/Floor/MinOffer/HidePrice/LeaseToOwn 条款编排、统一工作流预览与对账 | 历史 V1 Linux 受控实盘已验；V2 单测/契约全过，Milestone 7 待实盘复验 |
| Spaceship | Registrar Inventory + Registrar Nameserver R/W + DNS Record Read + DNS Verification TXT（`force: false`）+ SellerHub Inventory/Write/Ownership Challenge | Registrar + DNS + SellerHub 单凭证多角色接入、改价（含分位美元）与 `0ms` 锚点、上架前 DNS 门禁与自动 TXT 验证（支持 Spaceship/Cloudflare/阿里云/Porkbun/GoDaddy/Namecheap）、`>=65s` 间隔 NS 轮询与 DoH 对账 | 历史 V1 Linux 受控实盘已验；V2 DNS 读写与单测/契约全过，待实盘复验 |
| Atom | Marketplace Inventory + Listing Write（Standard 上下架） | 连接接入与统一工作流发布/下架执行图 | 匿名认证错误已取证；实盘接入待最终账号授权与 Milestone 7 验收 |
| Namecheap | Registrar Inventory + Registrar Nameserver R/W + DNS Record Read + DNS Verification TXT（POST 表单体鉴权 + 无损 `setHosts` 守卫） | 统一连接（API 用户名 / Key / 白名单公网 IPv4）、多级后缀 `SLD`/`TLD` 拆分、自动探测 `registrar` + `dns`、改 NS（含 `SwitchDnsProvider` 源端）与 TXT 验证写入 | 官方 XML 契约已核对，mock-TLS 与单测全过，待真实账号与资格验收 |
| Dynadot | 未实现实际 Adapter | 未实现（仅能力清单声明） | 未取得 |
| GoDaddy | Registrar Inventory + Registrar Nameserver R/W + DNS Record Read + DNS Verification TXT | 统一连接、资产/续费读取、通用改 NS、DNS 记录观察与 Domains v3 自动 TXT 验证写入 | 历史 V1 Linux 实盘读取已验；V2 TXT 写入单测已过，待实盘复验 |
| Porkbun | Registrar Inventory + Registrar Nameserver R/W + DNS Record Read + DNS Verification TXT | 统一连接、域名/DNS/委派读取与 TXT 验证写入 | 历史 V1 Linux 实盘读取已验；Milestone 7 待复验 |
| Sedo | Marketplace Inventory + Listing Write（`DomainInsert`/`DomainEdit`/`DomainDelete`） | 描述符驱动 EUR/USD/GBP 多币种、`requiresExplicitDisclosure`、`fixedPrice`/`forSale`/`domainLanguage` 与渐进退避对账 | 匿名 XML 认证错误已取证；实盘联调待最终账号授权 |
| 易名 | 私有协议：Registrar Inventory + Registrar Nameserver R/W + Cloud DNS Zone Inventory + DNS Record Read + DNS Verification TXT + Marketplace Inventory/Reprice/Delist（CNY 整元） | 桌面端独立无 IPC 登录 WebView（`incognito`）依次完成 `www.ename.net` 与 `auction.ename.com` 官方页登录并自动采集会话 Cookie（无头环境回退系统弹窗），配合 `ring` SHA-1 请求签名；兼容 JSON-in-`text/html` 响应；`OperateProtection`（`code: 1111`）失败关闭返回 `Forbidden`，不持久化登录密码或 `opPassword`（发布返回 `OfficialApiAbsent`） | 只读实盘取证已核对，mock-TLS 与单测全过，待真实会话与资格验收 |
| 阿里云 | Registrar Inventory + Registrar Nameserver R/W（含 `QueryTaskDetailList`）+ `Alidns 2015-01-09` Zone Inventory/Provision/Import/Delete + DNS Record Read + DNS Verification TXT | 统一中国站 AccessKey 自动探测 `registrar` + `dns` 双角色、成为第二个支持双向 `SwitchDnsProvider` 的目标 DNS 服务商、TXT 验证写入与异步任务对账 | 历史 V1 Linux 实盘读取已验；V2 `Alidns` 全能力单测已过，待实盘复验 |
| 22.cn | 私有协议：Registrar Inventory + Registrar Nameserver R/W + DNS Record Read + DNS Verification TXT + Marketplace Inventory（在售+待审去重）/Reprice（CNY 整元） | 桌面端独立无 IPC 登录 WebView（`incognito`）完成 `i.22.cn` 官方页登录并自动采集会话 Cookie（无头环境回退系统弹窗）；`302 /SSO` 跳转拦截映射为 `AuthenticationRequired`；安全码（`anquanma`）及短信/邮箱二次验证失败关闭返回 `Forbidden`，不持久化登录密码或交易密码 | 只读实盘取证已核对，mock-TLS 与单测全过，待真实会话与资格验收 |

- 以下综述 ADR-0036 正交终态下的本地存储、原生宿主与 Provider 执行证据边界（旧版 V1 按平台拆分的表、命令与兼容状态机已移除，对应历史环境切替须经 Milestone 7 洁净重建完成）：
  - **本地迁移与统一模型**：本地工作区通过 `provider_platform_v2.sql` 与 `workflow_and_evidence_v2.sql` 收敛至单一 `local_provider_connections`、`provider_role_scans`、`provider_dns_zones`、`registrar_delegation_observations`、`marketplace_immediate_anchors`、`dns_verification_txt_digests`、`operation_plan_steps`、`workflow_step_reconciliations`、`workflow_effective_attempts`（视图）与 `manual_tasks`。
  - **统一凭据托管与原地轮换**：`crates/secure-host-core/src/credentials.rs` 与 `apps/desktop/src-tauri/src/provider_runtime/connections.rs` 统一接管 11 个已实现平台（仅 `Dynadot` 待沙盒验收）的多角色预检、单凭据 OS Keychain 托管、`account_fingerprint` 同账号约束（易名与 22.cn 按 `connection_id` 绑定以支持过期会话 Cookie 原地轮换）、原地 `credential_generation` 递增轮换/升权以及撤销清理（易名与 22.cn 在 Desktop GUI 中走独立无 IPC 的 `incognito` 官方页登录 WebView 自动采集与清理关闭流程，见 `apps/desktop/src-tauri/src/provider_runtime/webview_session_capture.rs`；无 `AppHandle` 的无头测试/CLI 及其他平台继续使用 Linux GTK、Windows Win32 与 macOS 原生掩码窗口）。
  - **统一执行证据 V2（`ProviderExecutionEvidenceV2`）**：[provider_action_evidence.rs](../crates/local-storage/src/active_workspace/business/provider_action_evidence.rs) 与 [execution_evidence.rs](../crates/secure-host-core/src/desktop_device_identity/execution_evidence.rs) 将全部外部写操作批准签名收敛为单一定长用途（`sign_provider_action_approval_transcript` / `sign_device_audit_event_transcript` / `sign_execution_fact_transcript`），经 Cloud `202612120001`（`audit-provider-execution-evidence-v2`）与 `202612120002`（`execution-provider-action-evidence-v2`）迁移与本机 3 流封链/drain 对账对接，不构造无真实执行证据的空证明。
  - **工作流与实盘验证脚本**：[live_investor_suite](../apps/desktop/src-tauri/src/live_investor_suite/mod.rs) 已接入 V2 API（含 `stage1` 6 平台刷新/委派/Outbox、`stage2` 双市场并发与双进程冷启动恢复、`stage3` SellerHub+Cloudflare DNS 因果联动、`stage4` 一键切换 DNS 并干净回滚、`export-backup` 与 `import-backup`），仅在 `--features development-qualification` 且明确人工批准触发 Milestone 7 后于受控实体域名（`aie.cc` / `biteyou.com`）运行。
  - **共享开发 Cloud 与平台范围**：Active Grant 的 `commercialAuthority v2` 包含 43 项商业能力：Afternic、Atom、Sedo、Spaceship、易名、22.cn 市场 observe/write，Cloudflare 与阿里云 `Alidns` DNS observe/write（含 Zone Provision/Record Import/Zone Delete/TXT Write），GoDaddy/Namecheap/Porkbun/Spaceship/易名/22.cn DNS observe/write（TXT 验证写入），以及 Cloudflare/GoDaddy/Namecheap/Porkbun/Spaceship/阿里云/易名/22.cn Registrar（含 Registrar NS 更新）。按修订后的 [ADR-0020](adr/0020-commercial-entitlement-and-local-access.md)，本机 Cloud 支持基于 `CommercialCapabilityPolicy`（`bundle:pro-providers` / `disabledCapabilities` kill-switch）与 `202611260001` Grant 修订账本派发能力；共享开发 Cloud VPS 现行基线 `20261226T041403Z-wave2-providers` 已部署并保持 active（43 项商业能力；`gooddealer-cloud-development.service` 与 `gooddealer-provider-worker-development.service` 均为 `active`；`https://api.gooddealer.com/healthz` 返回失败关闭 HTTP 401 `UNAUTHENTICATED`）。
  - **休眠/取消与电源围栏**：[ProviderLane](../apps/desktop/src-tauri/src/provider_lane.rs) 与工作流调度共享 Linux/Windows/macOS `NativePowerGate` 与 `NativeCloudCancelFence`；休眠/退出立即撤销当前 epoch 并由启动恢复逻辑重新接续未完成步骤。

## 丢机强制接管与首次云恢复

[强制接管工作包](phase0/FORCED_TAKEOVER_TASK_FRAME.md)已组合设置与无副本 Standby 入口：专用浏览器重新认证 → 当前来源 epoch 或无持有来源 Lease（`sourceDeviceId = null`、`sourceLeaseEpoch = null`）的纯云恢复预览 → 一次确认 → 持久等待及取消 → 合法期限后自动安装和激活最后成功同步的非空资产。新登录本身不创建接管。五分钟窗口来自原密码/Passkey 会话，Cloud 原子单次消费，刷新不延长。Cloud 追加迁移 `202612060001`（`recovery-activation-workflow`）在已有服务器同步代次或可用 checkpoint 时保持新装/无活动租约设备处于 Standby 而不误签 Active Lease，并放开无持有来源 Lease 的纯云 `recovery` 工作流与全新 Standby 安装激活链路；Native 支持可信 Fresh 与精确终止未写库安装。`/v1/workspace-sync/rebootstrap/reopen` 的单事务 Cloud 检查点/游标重开端口及测试已实现，但 Native 生产 `apply_rebootstrap_plan` 仍保持失败关闭（仅含测试受控执行路径），已有副本强制覆盖替换与双端/生产签名实机仍待完成与验收。

Cloud 追加 025–029 及 `202612060001`，记录原认证期限、Lease 已签发离线历史上限、forced/recovery 工作流和未知请求取消墓碑；迟到 POST 不能越过原取消。迁移包含 released 历史，只有完整普通交接证据可免保守 block；部署可能增加最多 24 小时等待，不能撤销已发离线签名。等待内合法续租会延后最早时间，期限到达后冻结领取窗口；领取、释放来源、pending epoch 和原能力回执同事务提交。

Native 在发领取前通过原 publication 锁持久化安装资格与 journal v3 forced origin；重启必须读取当前 Cloud 状态，不能靠缓存 claimable 或本地时钟领取。未知请求/领取/激活先查询原身份；取消与领取竞争转现有 bootstrap 取消 lane。forced-control 先保存精确终态，再复制安装证据，未知或可能写入的库仍保留并阻止新安装。目标 mutex、调度退避、电源和最终授权栅栏继续复用。Renderer 仅传预览/意图引用，资格变化撤去迟到预览，轮询不批准。

源码与本机 PostgreSQL/SQLCipher 测试已覆盖这些路径；最终根检查、独立审查和具体证据记录在执行台账。实际双设备、部署的签名服务及 Windows/macOS 实机仍未验收，不能宣称完整设备恢复或发行资格。

## 目标设备首次安装

[当前工作包](phase0/TARGET_INSTALLATION_TASK_FRAME.md)接续 `a95dcdb` 的来源交接与目标终止。Cloud 已接 claim/step/checkpoint/activate/receipt 五条固定路由、独立第五签名用途、原请求及精确回执、真实 checkpoint 构建与完整 generation/墓碑摘要；目标历史 status/cancel/receipt 使用窄 bound_device 准入。追加迁移 022–024，未改旧 SQL。

设置与无副本 Standby 页面已接“在本机接收”的一次确认、同步字段限制说明、Provider 重连说明和 Native 状态轮询。开始回复丢失后仅读原进度；工作流或 port 变化使旧确认失效。local-storage 使用本机固定加密库、持久加密 journal 和不可变安装回执完成首次安装；追加迁移 `202611190005`。每个未知 mutation 先查询精确回执，取消意图先落盘，不能盲目重发激活。

激活成功但回复丢失后，重开先收到 Active Grant 也只能进入 `target_installation_pending`：专用准入仅允许 receipt/status/cancel；原激活回执、匹配 Active Grant 与新鲜 execution context 全部通过后才开放资产库和正常后台。Host/SQLCipher 覆盖非空资产、代次及墓碑、网络回复丢失和关闭重开；最终整合检查与独立复审记录在 [执行台账](phase0/PHASE0_EXECUTION_PLAN.md) 和 [审查记录](reviews/2026-11-19-target-installation-review.md)。上述强制接管与 `202612060001` 全新 Standby 纯云恢复链路已入库并获本机测试覆盖（Cloud `rebootstrap/reopen` 单事务端口已实现，Native 生产 `apply_rebootstrap_plan` 仍失败关闭），GDBK v3 独立便携备份（兼容 v2 离线读取）已实现下文所述创建、离线查看/导出及授权导入；已有副本强制替换与真实双设备/发行资格仍待完成。

取消或过期后，Cloud 精确确认原工作流 cancelled/failed、Native 证明从未打开安装数据库且授权仍匹配时，现可对新工作流重新预览确认。首次 SQL open 前先持久化 started；可能写入、旧版未知证据、文件截断或授权变化都不能重标 Fresh。custody Head v2 原子保存新 journal 与最多 8 个原始加密终态文件引用，保留原请求字节；历史满明确拒绝，不删除证据。后台先按原 requestId 对账，轮询不会自动批准新交接。界面保留旧工作流的恢复/等待终态/授权变化/历史满原因，开始丢回复只读原状态。范围及验收见 [重新接收工作包](phase0/TARGET_INSTALLATION_RETRY_TASK_FRAME.md)；最终根检查和独立复审已通过，证据见 [重新接收审查](reviews/2026-11-19-target-installation-retry-review.md)。

## Desktop 与 Native Host

- [生产根组件](../apps/desktop/src/app.tsx)组合启动、登录、锁定、首次接入引导和工作区：启动恢复阶段由 Native 等待系统电源监视器初始化（解决 Linux D-Bus `logind` 异步就绪竞态，使有效执行上下文可免联网秒进工作区），并在后台初次轮换刷新凭据期间向前端报告显式 `"restoring"` 状态以保持启动画面，不再在跳入工作区前闪现未登录页；后台 sync/projection/provider 推进本地 `read_generation` 时推送无业务载荷的 `"desktop-workspace-updated"` 通知，前端 `DomainDetailRoute` 与 `AssetLibraryRoute` 均统一在代际陈旧时触发 `onStale` 刷新而非静默丢弃加载状态。
  [工作区入口](../apps/desktop/src/app/workspace-view.tsx)组合资产分组（域名管理、详情、续费、销售管理、平台管理）与执行分组（DNS 验证、批量任务、冲突中心、人工任务、操作历史）及设置，并向壳层工具栏提供页面快速跳转命令；各页面的 Host 读取与操作分别位于 [workspace-routes](../apps/desktop/src/app/workspace-routes/)；存在页面不意味着它展示的每项 Provider 操作已经可执行。
- [ADR-0036](adr/0036-domain-capability-adapters-and-unified-execution.md) 与 [ADR-0035](adr/0035-unified-provider-connections-hub-and-onboarding.md) 落地状态：平台接入已由顶层**平台管理（Platforms）**页面的 [ConnectionsHub](../apps/desktop/src/features/connections/connections-hub.tsx) 与多平台引导（[onboarding.tsx](../apps/desktop/src/app/onboarding.tsx)）统一承载；批量操作升级为属性与能力描述符驱动的意图工作台（[WorkflowWorkbench](../apps/desktop/src/features/operations/batch-operations/workflow-workbench.tsx) 与 [WorkflowProgressDrawer](../apps/desktop/src/features/operations/batch-operations/workflow-progress-drawer.tsx)），并通过统一的 `provider_connection_*` / `workflow_*` / `provider_domain_observe` / `manual_task_recheck` 共 12 条 V2 Tauri 命令取代旧版按平台割裂的 IPC 与面板：
  - 全已实现平台支持自定义显示标签与同账号原地凭据轮换/升权（`provider_connection_rotate`），多角色（Registrar / DNS / Marketplace）按权限自动探测并聚合展示状态；
  - 一键切换 DNS 服务商（`SwitchDnsProvider` / [SwitchDnsModal](../apps/desktop/src/features/portfolio/domain-detail/switch-dns-modal.tsx)）：在域名详情、DNS 验证页行操作、资产库批量工具栏及工作流工作台均可触发，支持安全导入已观测记录、高风险二次确认与工作流实时进度追踪；
  - 人工任务（[ManualTaskInbox](../apps/desktop/src/features/operations/manual-tasks/manual-task-inbox.tsx)）除本地投影外，支持通过 `manual_task_recheck` 触发在线外部状态校验并在确认后自动推进下游工作流节点；
  - 单域实时观测（`provider_domain_observe`）与工作区版本变更事件（`desktop-workspace-updated`）联动 [DomainDetail](../apps/desktop/src/features/portfolio/domain-detail/domain-detail.tsx) 及 [ListingRepriceDialog](../apps/desktop/src/features/portfolio/domain-detail/listing-reprice-dialog.tsx)（支持 USD/EUR/GBP/CNY 与多平台合并预览/对账）。
- [ADR-0034](adr/0034-unified-domain-read-model-and-host-listing-actions.md)：资产库、域名详情与销售台
  读取同一份 Host 事实。追加迁移 `202611250005` 重建 `registrar_inventory_read_facts`，带出所有当前
  注册观察一致的注册日；资产行与详情的挂牌摘要取自销售台同一合并结果（`MergedDesk`）。销售行携带
  Host 判定的操作（运行限制、资格、Grant 与平台支持均满足，且仅 `active` 合并状态）：Spaceship 改价/下架、
  Afternic 改价/下架、Atom 下架。下架进入批量操作页对应面板并预填域名；改价打开该域名详情的改价窗口。
  域名详情另读每个市场自己的挂牌（`marketListings`：市场、观察连接、状态、价格、Host 判定的操作），
  市场价格不一致时仍逐行显示；改价可"所有平台同价"或只改某一平台，按各平台已有计划流程预览、一次确认、
  本机执行并回读核实（Afternic 只收整数美元），不新增写入路径。资产库 `listing_count` 与行摘要直接复用 `MergedDesk` 快照，全工作区扫描在既有索引 `marketplace_listing_observations_latest` 上按实体分组流式归并、对 bound / SellerHub / Sedo 资产回落精确单域视图，以保持 10k / 100k（含 8 市场）SQLCipher 预算读耗时。
- [ADR-0033](adr/0033-multi-provider-dns-evidence.md)：追加本地 SQLCipher 迁移 `202612060001`（`zone_provider_binding_succession.sql`），将 `domain_asset_provider_bindings` 的单例限制收敛至 `registration`，并对 `zone` 建立 `validation_status != 'detached'` 的在用行唯一索引与单调 `binding_generation` 触发器；由注册商委派观察对账驱动 `verified` / `conflicted` 状态更新而不自动改绑；Porkbun DNS 读取在资产已有其他 Zone 绑定或 Cloudflare 投影时仅落盘本地候选证据，不覆盖现有在用绑定；桌面端[DNS 验证](../apps/desktop/src/features/dns/dns-verification/dns-verification.tsx)展示 Zone 绑定状态徽标，并通过 `bind` / `confirm` / `succeed` 候选模型在显式确认或接替弹窗勾选确认后经既有的 `local_domain_asset_provider_bind` 命令提交接替（原绑定原子置 `detached` 保留历史，依赖原绑定的待执行任务继续安全暂停）。
- Cloud 迁移 `202611260001` 增加 Grant 修订账本（[ADR-0020](adr/0020-commercial-entitlement-and-local-access.md)）：
  能力目录随发布扩大时，同一 Licensing revision 签发的 Grant 也会换到新的 revision 与 digest，
  Native 授权地板因此不会把它当作同号篡改而锁定客户端。
- 资产手动创建、编辑、删除和按同步代次约束的重新添加走本地 SQLCipher；业务状态与 Outbox
  在同一事务提交。设置已组合存储行修复及 Cloudflare 被拒凭据的撤销/清除维护入口，均由 Host
  重新验证授权、代次和请求，不由 UI 自行裁决。
- [Native 注册表](../apps/desktop/src-tauri/src/main.rs)、[command manifest](../apps/desktop/src-tauri/build.rs)
  与 [WebView capability](../apps/desktop/src-tauri/capabilities/local-app.json)定义命令面。
  设备切换 request/advance/status/cancel 已组合 Native 协调器。设置“设备”已组合真实目录读取与本机命名：
  Native 固定 list/self 路由、按本机构建目标报告平台、校验当前设备并移除签名元数据；名称持久化于 Cloud。
  保存结果未知时先刷新对账，普通业务同步不清空未保存输入。Standby 现在可读目录；本机命名仍只允许 Active，
  角色降级立即移除改名入口，不依赖旧设置投影。设置已组合来源交接：列出其他绑定 Standby，名称与编号尾号一起预览，确认一次后由 Native 后台推进；Renderer 只轮询状态，不驱动 drain。无已初始化副本的目标已接一次确认后的安装、重开对账和激活入口；无持有来源 Lease 的纯云全新 Standby 恢复已按 `202612060001` 组合接入（Cloud `rebootstrap/reopen` 单事务端点已就绪，Native 生产 `apply_rebootstrap_plan` 仍为 `unavailable`），已有副本强制覆盖替换仍未完成。
- Desktop 登录/刷新现已在同一事务终结默认工作区的过期引导：烧毁 pending epoch、消费能力与 nonce、释放 checkpoint pin，
  再按原授权规则分配更高 epoch。未到期、孤立或不一致记录继续阻断；同事务内 Lease 签发失败时整体回滚。
  引导步骤与激活在外部 I/O 后以数据库当前时钟复核期限。目标专用 status/cancel 已组合严格协议和生产终结事务；同一事务烧毁待用 epoch、消费能力/nonce 并释放 pin，保留来源交接回执。首次目标安装/激活已组合，严格限定可信 custody 证明尚未初始化的本机库。
- 设置与无副本 Standby 页面已组合目标引导终止入口：预览本机当前工作流后确认停止；local-storage 固定用途 custody 先保存精确意图，后台和重开先按原 id 对账，未知响应不取消新工作流。无业务库也能工作，不创建空库；终止不触发授权刷新或授予 Active。新的 security epoch 只退回原工作流的重新确认，不复用旧批准。来源释放 Lease 后撤去来源取消按钮。
- Desktop OAuth/刷新支持第二台已绑定设备以 Standby 登录；Cloud/Host 使用严格 v5 角色交换，Active 内层为 v4 Grant 与 v1 Lease 双签名，
  Standby 使用独立用途签名 v1。Cloud 在锁定服务器状态派生角色，签名后重查会话/撤销/期限；精确当前引导目标的 floor 为 pending−1，其余设备为 highest allocated。
- Native custody 独立保存安装与身份绑定的 security/issuedAt/Lease/商业地板，建立标记和记录缺项均拒绝；持久读回后再发布角色，
  Active→Standby 保留本地库并原子停写。新机无副本显示 `standby_awaiting_replica`、设备目录及刷新授权，不伪造空资产库。
  有副本只读，Provider、Outbox 和业务写入均拒绝；普通交接的 Cloud 回执、持久 attempt、原 barrier 与 Native 最后本机 Active epoch 全部匹配后，专用 Inbox gate 允许只读同步。
  Cloud 响应丢失后重开先查状态；未消费且当前仍为 Active 时只恢复 Native 保存的同一签名请求。强制接管、证据缺失、旧 epoch 与 retired cursor 均保持冻结。
  同步状态与该 gate 共用同一项核验：冻结副本固定报告 `blocked / standby`（授权或安全阻断仍优先显示），状态栏以中性样式写明已停止同步；允许只读同步的副本照常报告真实传输状态。
  Windows 已组合加密工作区启动/重开、身份/授权地板与 Provider custody：使用本机 Credential Manager 和原子私有 ACL 文件；Core、真实 SQLCipher Storage、Tauri 均通过 Windows GNU 全目标严格 Clippy。尚缺恢复 reservation 和实际 OS 验收，不宣称双系统完整可用。
- 已组合 [Host 执行上下文](../crates/local-storage/src/desktop_local_host/execution_context.rs)：
  Native 随机 nonce、包含休眠的连续时钟和 boot 身份绑定独立签名的 Cloud 时间；授权地板与原始 t0/t1 锚合并为
  一条 v4 custody 记录，发布仍经过原提交栅栏。同 boot 重开保留原 t0，boot 变化、晚到降级响应和超过 RTT 均拒绝。
  新批准、claim 和最终发送要求当前上下文；角色交换失败不伪造可执行权威。context 的验签、custody 与数据库准备在电源锁外完成，返回仅能消费一次的阶段结果；最终电源/会话/Host 栅栏只发布内存权威，期间旧执行权威关闭。Windows/macOS 时钟模块已分别取得
  原样源码目标编译证据；Windows 完整应用也已完成目标编译，macOS 完整应用与两个系统实机仍待验收。Cloud 保存签发时不可变的 Lease/Grant/context 公钥快照，历史核验不借用当前 keyring。
- 普通交接 switch view 使用严格 v2 回执；Cloud 从唯一已消费 proof、释放原因为 normal_handoff 的来源 Lease 及匹配目标能力派生，不从工作流 status 推断成功。
  本地追加迁移 `202611180002` 保存不可变 attempt/receipt/refusal；已签完整请求只进 Native custody。Native 授权地板 v3 保存具名 capabilities，并单独记最后本机 Active epoch，旧地板升级保留所有拒绝重放信息：v1 缺失的历史 Active epoch 保持未知，v2 已记录的值保持不变；旧商业记录仅映射历史 Cloudflare observe 权限。
  初始普通请求也已由 `202611190004` 保存精确字节与幂等键，Cloud request v2 比较 Native 派生的来源 Lease epoch；未知响应先走固定 resolve，再决定只重发原请求或消解更早代次。回答和本地屏障/冻结同事务提交。
  来源后台在原同步 lane 推进，交接与证据上传各有独立退避；已签 proof 使用当前已验签上下文中的真实密钥版本。首次目标引导、强制接管及纯云全新 Standby 恢复（`202612060001`）已组合；Cloud `rebootstrap/reopen` 已实现单事务持久化而 Native 生产 `apply_rebootstrap_plan` 保持 `unavailable`，已有副本强制替换仍未完成；独立跨机备份由 GDBK v3 单独交付（兼容 v2 离线读取），不改变这些 Cloud 恢复边界。
- `local-storage` 的 [desktop_local_host](../crates/local-storage/src/desktop_local_host/mod.rs)
  是唯一数据库与事务聚合所有者，内部按授权、业务、同步、Provider 协调和恢复拆分。
  私有实现与数据库、密钥、文件 handle 不成为跨 crate API。
- `active_workspace/business/` 已按资产、`capability_resolver`、`workflow_engine`、`provider_connections`、Provider 观察、`provider_action_evidence`、`execution_evidence_delivery`、读投影、同步收发、冲突、checkpoint、wire 和修复
  拆分私有实现及测试；仍共享一个数据库 owner。Host 工作区授权与备份工件状态已明确分离，保持同一锁和 epoch。
- Native Provider facade 已全面收敛至 `secure-host-core/src/adapters/`（10 个正交 trait + `AdapterRegistry`）与 `credentials.rs`；Unix/macOS/Windows OS 密钥库与受限 Native 掩码录入已组合；输入在独立 Native 窗口线程中完成并清理，不经 Renderer 或子进程输出。私有目录/文件在创建时即设置 ACL，SQLCipher 临时 sidecar 只接受精确继承权限；真实 Windows/macOS 启动、关闭重开、撤销、恢复与凭据输入仍待分别验收。

## Provider

- 十二个首发平台在 `secure-host-core` 的 `provider_services` 各有一个私有 Service 骨架（ADR-0027“平台 Service 骨架”），镜像协议能力 manifest；统一通过 `admit_provider_execution` 检查角色与资格。Dynadot 目前仅保留骨架，尚未实现 Native adapter。
- 其余 11 个 Wave 2 平台（Cloudflare、Afternic、Spaceship、GoDaddy、Namecheap、Porkbun、阿里云、Atom、Sedo、易名、22.cn）均已实现对应能力 trait Adapter（其中易名与 22.cn 按 [ADR-0038](adr/0038-isolated-webview-session-capture-and-private-cn-adapters.md) 使用桌面端独立无 IPC 的 `incognito` 官方登录 WebView 自动采集会话，Dynadot 仅保留骨架），并在 [domain_provider_contracts](../packages/protocol/src/domain-providers/) 与 [capability_resolver](../crates/local-storage/src/active_workspace/business/capability_resolver.rs) 保持跨语言能力描述符镜像一致（Active Grant 现含 43 项商业能力）。
- 默认生产构建通过 [Host 生产资格登记](../crates/local-storage/src/active_workspace/capability_qualification.rs) 与 Grant 商业权限双门禁控制执行准入；开发与真机联调可通过 `--features development-qualification` 在独立资格测试路径验证受控域名工作流。
- [执行证据本地来源](../crates/local-storage/src/active_workspace/business/provider_action_evidence.rs)与 [设备证据签名器](../crates/secure-host-core/src/desktop_device_identity/execution_evidence.rs) 对所有 V2 批准、装置审计和执行事实签名并持久化三流封链。

## Cloud 与 Account Web

- [公共 HTTP 组合](../apps/cloud/src/entrypoints/http.ts)与
  [公共业务路由](../apps/cloud/src/entrypoints/routes/public/boundary.ts)包含账号激活、Desktop Grant、
  billing checkout/status/cancel/fixed-term confirm/首购退款，以及按应用端口条件组合的
  workspace sync、Cloudflare 观察副本、设备切换及原请求 resolve、设备列表/self-report、固定 Active-only execution-context，以及各自固定的 device-audit/execution-fact ingest/receipt。
  声明了 route 不代表任意环境都已配置其依赖；具体可达面由对应 composition 和运行配置决定。
- Identity、Desktop OAuth、支付 webhook 与 worker 由各自入口组合；身份、租户范围和商业权威
  由服务器派生。设备目录读/报告锁定当前会话、刷新族、绑定与有效签名密钥，撤销或 rotated 密钥拒绝。
  Cloudflare ingress 接收允许字段的业务观察副本，不接受 Provider 凭据或代为请求 Provider。
- [唯一迁移目录](../apps/cloud/src/db/migrations.ts)维护迁移顺序和校验和；本文件不复制数量。
  包括后续设备交接、mutation receipt、删除/重新添加代次和设备 self-report 的追加迁移。
  数据库是否实际应用这些迁移，必须依据相应环境的运行记录。
- execution-context 已组合独立第四签名用途、锁定事务、签后期限复核及不可变历史；普通应用角色不能通过伪造
  租户变量读取该历史。设备审计/执行事实 ingest 复用原 ledger/封链表，以当前 Active 会话派生来源；严格核验历史时间、用途、批准与配对审计，精确重复返回原回执，已封链不接受新事件。真实签名语义拒绝可阻断首次封链，伪造签名不能污染猜测的流。
  共享开发 OpenBao v2 已部署五个独立用途，经生产 signer/AppRole 完成 5 次签名和 20 次错用途拒绝；本机公开 registry 与部署生成物一致。共享开发 Cloud 随后已依次升级至 `a1fd98a`（2026-11-25，85 条迁移，含 030–033 与 SellerHub 商业测试权益）、`c8d91f4`（2026-11-26，88 条迁移，含 Grant revision）、`20261207T123907Z-p1-review-bb221954`（2026-12-07，92 条迁移）、`2026-12-10` 上线的 `20261210T150631Z-cf-obs-lock-order-fix` 与 `20261210T155723Z-oauth-lease-expiry-bound`，以及现行基线 `20261226T041403Z-wave2-providers`（43 项商业能力；`gooddealer-cloud-development.service` 与 `gooddealer-provider-worker-development.service` 均为 `active`；`https://api.gooddealer.com/healthz` 返回失败关闭 HTTP 401 `UNAUTHENTICATED`）。具体环境与授权边界见[开发 Cloud](DEVELOPMENT_CLOUD.md)。生产 custody 资格与真实双设备验收仍独立。
- **Web 应用生产面与预览面**：
  - `apps/account-web`：生产构建仅组合账户访问与 License（经 `@gooddealer/i18n/account` 隔离），其余 6 个未接通后端的界面（`devices` / `billing` / `security` / `cloud-data` / `settings` / `download`）仅在 `visual-fixtures` 中以纯受控组件与 mock 夹具预览；已有 staging 观察与其具体限制见 [开发 Cloud](DEVELOPMENT_CLOUD.md)。
  - `apps/admin-web`：生产构建仅为 fail-closed 边界探针（经 `@gooddealer/i18n/admin` 隔离），全部 12 个管理台界面位于 `visual-fixtures` 中以纯受控组件与 mock 夹具预览。
  - `apps/marketing-web`：静态 Astro 站点，产出英文根路径 `/` 与简体中文 `/zh/`，不接入生产认证、商业或平台凭据。
  以上记录均不能替代生产支付、邮件或发行证据。

## 恢复与发行工作

换机云恢复与独立业务备份均为明确需要交付的能力。现有 GDBK v1 是安装绑定格式；其私有
开发组合和 rebootstrap 故障协议已有测试，但生产 native 文件、密钥 custody 和恢复链路
尚未完成，已有副本强制覆盖替换入口仍拒绝执行。普通交接、持来源接管及纯云全新 Standby 恢复已接入可用组合链路，Cloud `rebootstrap/reopen` 与 Native `rebootstrap` 测试受控执行路径已有测试，但 Native 生产 `apply_rebootstrap_plan` 仍关闭，仍不能替代已有副本覆盖或独立灾难恢复。
GDBK 独立便携备份（现行 v3，兼容 v2 离线读取）已从桌面设置接入加密创建，登录页、锁定页及本地工作区不可用时可打开备份。用户分别选择加密工件和恢复密钥。两份文件可在隔离的 SQLCipher 数据集中恢复域名、备注、标签与目标价，再另存可读 JSON。创建沿当前工作区授权复核，打开和导出使用独立入口。按 [ADR-0037](adr/0037-portable-backup-encrypted-credential-vault.md)，新建便携备份升级为 `GDBK\0V3\0` / `GDBK3-`（继续兼容打开 v2 / `GDBK2-`），严格区分于零秘密的 Cloud 同步与安装绑定 `GDBK\0V1\0`：保存非秘密连接清单，并在用户显式选择（界面默认勾选）时以独立 HKDF 分域子密钥加密封装平台凭据保险库，恢复时由原生层逐家探活、幂等跳过已连接账号并重签本地 OS Keyring 槽位。Linux 已验证源库与源密钥移除后的离线恢复与 JSON 导出，并在隔离桌面会话中从未登录应用经真实 GTK 窗口完成文件选择、资产查看与 JSON 导出。[备份与离线验证记录](reviews/2026-11-20-portable-backup-review.md)

当前 Active 工作区可从同一备份查看页预览逐域名差异，一次确认后导入符合条件的缺失域名。用户可在预览前选择补齐同代次已有域名的空字段，预览列出即将写入的备注、标签、目标价格和有效的域名组合。已有非空字段保留，墓碑、待确认重新添加及其他代次受现有约束保护。新增和补齐分别使用常规创建与编辑，写入同一事务、Outbox 和回执。预览绑定当前工作区、授权代次和本地 revision。Windows/macOS 实机互恢复和其余换机云恢复场景继续验收和实施。

恢复场景和设计修订见 [ADR-0023](adr/0023-business-backup-and-recovery.md)，现有格式边界见
[数据生命周期](DATA_LIFECYCLE.md) 与 [ADR-0023](adr/0023-business-backup-and-recovery.md)。

生产 OpenBao、托管数据库、支付/销售地区、Provider 实际行为、最终原生构件和稳定发行仍需
各自的实现与验证。证据分类与验收见 [验证边界](VERIFICATION.md)；本文件不宣称关闭任何 Gate。


## Linux Afternic 原生录入增量（2026-11-19）

Afternic 的固定 Native GTK 掩码窗口已接入原 Service/custody；取消、超时、授权撤回和晚回调失败关闭，秘密不进入 Renderer/普通 TypeScript。真实 GTK canary 生命周期验收及独立审查通过，见[审查记录](reviews/2026-11-19-linux-afternic-capture-review.md)。这只解除 Linux 凭据录入的源码和组件阻塞，不代表 Afternic 真实账号/写能力已资格化；Windows/macOS 仍分别验收。


## Linux 原生电源监控增量（2026-11-19）

已接入固定 logind PrepareForSleep、真实 delay inhibitor 与原 power epoch/提交栅栏；注册、owner/总线失效及恢复重新取得 inhibitor 均失败关闭。Root/Cloud 独立评审与实际 logind 注册释放测试通过，见[审查记录](reviews/2026-11-19-linux-native-power-review.md)。未触发当前主机实际挂起，sleep/wake 实机及 Windows/macOS 原生资格仍单独验收；不以注册成功代替 Provider 真实业务结果。
