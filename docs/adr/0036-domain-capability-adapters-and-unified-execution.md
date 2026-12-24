# ADR-0036：领域能力适配器、统一工作流引擎、执行证据 v2 与一键切换 DNS 服务商

状态：Accepted，2026-12-12。

## 背景

在完成首批 6 家真实平台实盘验证后（参见 [ADR-0027](0027-multi-platform-domain-providers-and-marketplaces.md)、[ADR-0033](0033-multi-provider-dns-evidence.md)、[ADR-0034](0034-unified-domain-read-model-and-host-listing-actions.md)、[ADR-0035](0035-unified-provider-connections-hub-and-onboarding.md)），代码库的查询侧已具备统一的域名/销售/续费/DNS 健康读模型，但写入、跨平台协同与证据链路仍存在结构性烟囱耦合：

1. **`secure-host-core` 缺少运行时多态能力 Trait**：`PlatformService` 仅携带静态 manifest；8 家平台各自维护一套互不兼容的凭据计划 Trait 与具名调用面。
2. **跨平台验证点对点硬编码**：SellerHub 上架门禁、DNS 验证计划、编排器与审批证据将 `Spaceship SellerHub` 与 `Cloudflare` 静态绑定；后续若增加市场 $M$ × DNS 服务商 $D$ 的组合将产生 $M \times N$ 爆炸。
3. **持久化状态机、表结构与证据协议九重复制**：本地积压了 9 套高度相似的状态机、8 套连接/扫描/区域表家族（累计 74 条碎片迁移、107 张表）以及复用了 8 次的遗留表 `afternic_listing_approvals`；`packages/protocol` 与 `apps/cloud` 审计存储过程亦硬编码了 11 套平台专属证据分支。
4. **前端与 Tauri IPC 按平台平铺**：98 个 Tauri 命令中近 60 个为 `{platform}_{action}_{preview|approve|status}`；批量工作台与详情改价手工按平台分发，无法由域名属性与意图动态驱动。
5. **缺少“一键切换 DNS 服务商”与“连接凭据原位升级”能力**：新增权限或切换权威 DNS 服务商缺少统一适配器编排与高影响对账流。

本 ADR 修订 `ADR-0027` 中“按平台各自垂直落地实现表、证据分支与连接只读不可升级”的实现约束，在**不放松任何安全边界**（零秘密出 Host、无通用 HTTP 代理、每次 I/O 强验证 `ProviderAdmission`、先只读对账再决断、资金动作逐笔确认）的前提下，确立全栈终态重构架构。

## 核心决策

### 1. Native 能力 Trait 体系与 `AdapterRegistry`（`secure-host-core`）

`PlatformService` 静态 manifest 继续作为 `@gooddealer/protocol` 与 `secure-host-core` 的对齐契约（`domain.capabilities` 新增 `dns.zone.provision`）。真实业务执行改为按**正交领域能力**拆分的狭义 Trait，每个网络调用均须接收并校验 `local-storage` 签发且不可克隆的 `ProviderAdmission`（通过 `admit_provider_execution`）：

- `RegistrarInventoryAdapter`：账户注册资产全量观测。
- `RegistrarDelegationAdapter`：注册局实时 NS 委派观测。
- `RegistrarNameserverAdapter`：读取并修改域名在注册局的权威 Nameserver。
- `DnsZoneObserveAdapter`：托管 Zone 与解析记录观测。
- `DnsVerificationTxtAdapter`：公网 DoH NS 预检（兼容无末尾点的规范 FQDN）、精确 TXT 读取、按需写入验证 TXT 与通用验证摘要脱敏过滤。
- `DnsZoneProvisionAdapter`：幂等创建/查重目标 Zone、读取系统分配 NS、可选导入既有已观测解析记录（自动排除验证 TXT 摘要）、检查 Zone 激活状态，以及受控删除/回退。
- `MarketplaceInventoryAdapter`：市场挂牌库存与条款观测。
- `MarketplaceListingAdapter`：返回强类型 `MarketplaceCapabilityDescriptor`（币种、价格最小步长 `100` 整美元 / `1` 美分、批上限、支持字段、强制条款披露及 `0ms` 立即锚点支持），统一承载 `create_listing` / `reprice_listing` / `update_terms` / `delist_listing` 与可选 `reactivate_ownership_review`。
- `OwnershipChallengeAdapter`：从市场读取待验证域名的标准 TXT/NS 挑战要求。

连接生命周期（录入预检、原位凭据轮换、角色探测、撤销清理）收敛为统一的 `ProviderCredentialPlan` 与具名 OS Keychain 槽位（遵守 [ADR-0025](0025-linux-secret-service-custody.md) 固定服务名）。

### 2. `DomainCapabilityResolver` 与组合父计划 DAG（`local-storage`）

Renderer 与 `client-core` 只表达有限集合的强类型**域名业务意图**（`PublishListings`、`RepriceListings`、`UpdateListingTerms`、`DelistListings`、`ReactivateOwnershipReview`、`SwitchDnsProvider`）。`DomainCapabilityResolver` 只依据域名当前本地绑定事实与连接授予能力自动规划异构依赖图（`operation_plans` + `operation_plan_steps`，经 `depends_on_step_id` 表达先后依赖）：

- **市场发布 × 自动所有权验证**：若市场步骤声明需要所有权 DNS 验证，Resolver 依据该域名的当前 `zone` 绑定（`domain_asset_provider_bindings` + `provider_dns_zones`）与该 DNS 连接的 `granted_capabilities_json` 自动决定：
  - 若具备可执行 `DnsVerificationTxtAdapter` 能力：自动挂载关联的依赖子步骤 `DnsVerificationTxtStep(platform = bound_dns_provider)`，一次预览、一次批准后全链路自动衔接完成（彻底消除 Cloudflare 硬编码）。
  - 若无可用自动 DNS 写适配器或缺少写权限：在总预览中明确标出原因（如外部 DNS、未授权写权限），批准后直接生成 `ManualTask` 展示验证要求，不阻断同批其他具备自动能力的域名。
- **跨市场改价/上架/下架**：按 `MarketplaceCapabilityDescriptor` 统一校验与分发；当目标中包含仅支持整美元的市场（如 Afternic）时拒绝含小数美分价格而不静默取整；当包含需强制披露的市场（如 Sedo `DomainInsert`）时要求显式披露确认。
- **统一工作流引擎（`DurableWorkflowEngine`）**：一套事务状态机接管所有平台与动作的预览冻结、签名批准、单次 `dispatch_claimed` 认领、电源 epoch 栅栏、只读精确对账、指数退避、终端 `failed_final` 收敛、`marketplace_immediate_anchors`（0ms 即时投影）与冷启动只读恢复。

### 3. 新增核心能力：一键切换 DNS 服务商

抽象为 **`DnsZoneProvisionAdapter`（目标 DNS 服务商）× `RegistrarNameserverAdapter`（源注册商）× `ManualTask` 兜底 × [ADR-0033](0033-multi-provider-dns-evidence.md) 自动接替**：

1. **三段式依赖计划**：
   - Step 1（Target DNS）：目标 `DnsZoneProvisionAdapter`（首批 Cloudflare，预留 DNSPod 等）幂等建区并获取分配的权威 Nameserver；若用户勾选迁移已观测记录，按白名单迁移既有解析记录并自动过滤验证 TXT。
   - Step 2（Source Registrar）：依据域名当前 `registrar` 绑定定位注册商连接与能力：
     - 支持 `RegistrarNameserverAdapter` 且已授权：自动调用官方写端点改 NS。
     - Cloudflare Registrar：因官方明确无改 NS API（`official_api_absent`），标记为不可自动改 NS 并如实说明（需在支持门户人工提交）。
     - 其他只读/外部未托管注册商：平稳降级为携带精确目标 NS 列表与操作指引的 `ManualTask`，后台保持对账待命。
   - Step 3（Reconcile & Succession）：优先经无代理公网 DoH 查询权威 NS 一致性，确认目标 Zone 进入 `active` 后，原子执行 ADR-0033 Zone 绑定接替（旧 `zone` 绑定置 `detached`，新 `zone` 绑定落 `verified`）。
2. **明确高风险边界**：`SwitchDnsProvider` 固定为 `risk_level = 'high'`，预览明确展示旧 NS → 新 NS 差异、待迁移记录条数摘要及网站/邮件中断风险警告，必须由用户显式确认后才可入库执行。
3. **首批已核实官方协议合同（依据 `docs/PROVIDER_API_REVIEW.md` 与官方 OpenAPI）**：
   - **Cloudflare**：`POST /client/v4/zones`（`name`, `account.id`, `jump_start: false`, `type: "full"`；需 `Zone:Edit`）、`GET /client/v4/zones`、`POST /client/v4/zones/{id}/dns_records`、`DELETE /client/v4/zones/{id}`。
   - **Spaceship**：`PUT https://spaceship.dev/api/v1/domains/{domain}/nameservers`（`domains:write`、`{"provider":"custom","hosts":[...]}`）；读回 `GET https://spaceship.dev/api/v1/domains/{domain}`（`domains:read`），遵循官方单域 `5 次 / 300 秒` 限流（对账轮询间隔 `>= 65s`，优先使用公网 DoH）。
   - **Porkbun**：`POST https://api.porkbun.com/api/json/v3/domain/updateNs/{domain}`（密钥继续仅走请求头 `X-API-Key`/`X-Secret-API-Key`，不进 JSON Body；需 `domains` 权限与域名 API Access）；读回 `GET /api/json/v3/domain/getNs/{domain}`。
   - **GoDaddy Domains v3**：`PUT https://api.godaddy.com/v3/domains/domain-names/{domain-name}/nameservers`（Bearer PAT、scope `domains.nameserver:update`、请求体为 `2..=13` 主机名 JSON 数组，返回 `202 Accepted` 异步 `DomainOperation`）；读回 `GET /v3/domains/domain-names/{domain-name}`。
   - **阿里云 Domain `2018-01-29`**：ACS3 签名 `POST SaveBatchTaskForModifyingDomainDns`（`AliyunDns=false`、`DomainName`、`DomainNameServer`）返回 `TaskNo`，经 `QueryTaskDetailList`（`0/1/2/3` 状态）与域名查询完成异步对账。

### 4. 连接凭据原位轮换与规范化基线 Schema

- **原位轮换（In-Place Rotation）**：支持在不撤销原有连接 ID 与域名绑定的前提下，于平台管理卡重新经 Native 安全窗口录入新凭据、全量预检角色与可用权限，并原子递增 `credential_generation` 与 `incarnation`。
- **本地 SQLCipher 清洁基线 Schema**：
  - 连接与扫描收敛为 3 张规范化表：`local_provider_connections`、`provider_role_scans`、`provider_dns_zones`。
  - 工作流与审批收敛为：`operation_plans`、`operation_plan_steps`、`provider_action_approvals`（彻底取代历史 `afternic_listing_approvals`）、`operations`、`operation_attempts`、`operation_results`、`dns_verification_txt_digests`、`manual_tasks`、`marketplace_immediate_anchors`。
- **Cloud 与 Protocol 执行证据 v2**：
  - 保留 OpenBao v2 全部五个独立签名用途不变（[ADR-0021](0021-self-hosted-openbao-transit-signing.md)）。
  - 将 11 套平台专属审批/认领/审计模型与 Cloud Postgres `CASE WHEN` 分支收敛为唯一规范契约 `ProviderExecutionEvidenceV2`（域名分隔前缀 `GOODDEALER-PROVIDER-ACTION-APPROVAL-V2` / `ENVELOPE-V2`），在设备签名原文中强制绑定 `(platform, capabilityId, actionKind, planHash, targetDigest, termsDigest, connectionId, workspaceId, leaseEpoch)`；Cloud `202612120001/0002` 迁移延续严格的 `gd_account_api` 最小权限与全表强制 RLS。

### 5. 窄领域 IPC 与意图驱动桌面界面

- **Tauri IPC 收缩**：以 ~12 条按领域划分的强校验命令（`provider_connection_{connect,rotate,refresh,revoke,status}`、`provider_domain_observe`、`workflow_capabilities_read`、`workflow_plan_{preview,approve,status,cancel}`、`manual_task_recheck`）替代近 60 条平台平铺命令，并同步更新 `build.rs`、`capabilities/local-app.json` 与 `gen/schemas/macos-schema.json`。
- **意图驱动 UI**：批量工作台重构为 `批量上架 / 批量调价 / 批量下架 / 批量切换 DNS / 任务历史`；域名详情基于 `MarketplaceCapabilityDescriptor` 统一驱动全市场改价并内嵌 `切换 DNS 服务商`；DNS 验证与资产库多选栏支持直接发起 DNS 切换；平台中心支持原位更新凭据与重探权限。

## 影响

- 本轮架构重构遵循清洁重建原则：在保留完整安全与审计不变量的同时，归并本地碎片迁移与 Cloud 平台专属证据迁移，切换实机运行库前须在人工确认门禁后重建开发 Postgres 审计基线及本机工作区（切换前导出只读业务备份并经用户恢复导入、重新连接凭据）。
- 新增或未来接入第 9~12 家平台（Namecheap、Dynadot、易名、22.cn）或第 N 家 DNS 服务商（如 DNSPod）时，仅需在 `secure-host-core` 实现对应能力 Trait 适配器并注册至 `AdapterRegistry` 与协议清单，不再改动 Cloud 审计 SQL、通用工作流引擎或前端手工路由分支。
