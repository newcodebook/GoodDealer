# GoodDealer 共享 Cloud 开发环境运行手册

## 适用范围

本文件是共享 GoodDealer Cloud 开发部署的事实源，供开发者和开发 agent 查询环境拓扑、运行边界、
安全检查、发布约束和故障定位。它描述的是授权集成开发环境，不是生产、预发布、客户发行或 Gate
资格。OpenBao 的密钥、seal/unseal、AppRole 和恢复操作由[开发 OpenBao 运行手册](DEVELOPMENT_OPENBAO.md)
拥有；本机 PostgreSQL 与 `.env.local` 由[本地开发环境](LOCAL_ENVIRONMENT.md)拥有。

任何 agent 在操作 VPS 前都必须获得当前用户对该次远程变更的明确授权。只读状态检查不能被解释为
修改、发布、重建数据库、轮换凭据或变更 Cloudflare 的授权。

## 当前共享拓扑

```text
Desktop / developer
  -> https://api.gooddealer.com or https://account.gooddealer.com
  -> Cloudflare orange-cloud proxy
  -> per-host Nginx + Let's Encrypt sites on 207.180.208.139
  -> GoodDealer Cloud on 127.0.0.1:3100
       -> PostgreSQL 18 on 127.0.0.1:55433
       -> OpenBao v2 TLS on 127.0.0.1:8220
       -> Mailpit SMTP/API on 127.0.0.1:1025/8025
  -> self-hosted Provider worker (systemd, 5-second bounded drain)
```

| 资源 | 当前事实 |
| --- | --- |
| 公网 origin | `https://api.gooddealer.com`；Cloudflare 橙云开启。 |
| VPS | `207.180.208.139`；同机还运行其他业务，禁止覆盖全局 Nginx、Docker 或防火墙配置。 |
| Cloud 服务 | `gooddealer-cloud-development.service`；专用 `gooddealer` 用户；只监听 `127.0.0.1:3100`。 |
| Account Web | `https://account.gooddealer.com`；静态文件位于 `/var/www/account.gooddealer.com`，同源 `/v1/*` 与 `/billing/approval/*` 代理到 Cloud，其余路径（含 `/billing/success`、`/billing/cancel`）回退到 `index.html`。当前发布于 `20261207T123907Z-p1-review-bb221954`（React + Vite 构建，`GOODDEALER_ACCOUNT_WEB_ENVIRONMENT=staging`，只组合 access 与 License）；上一份静态构件保留为 `/var/www/account.gooddealer.com.previous-20261207T123907Z-p1-review-bb221954` 以便回滚。注册、Resend 验证邮件、密码登录、session discovery、恢复和服务端退出此前已由真实无数据库权限测试用户走通；新界面的真实账户旅程待复验。 |
| Provider worker | `gooddealer-provider-worker-development.service`；专用 Unix/数据库身份；每 5 秒有界 drain provider operation、receipt、reconciliation、due-authority 与 release 作业。 |
| 开发邮件 | `gooddealer-mailpit-development.service`；无持久数据库，SMTP/API 分别只监听 `127.0.0.1:1025` 与 `127.0.0.1:8025`，不经 Nginx 或 Cloudflare 暴露。 |
| Migration 服务 | `gooddealer-cloud-development-migrate.service`；专用 `gooddealer-migrator` 用户；按发布运行的 oneshot，常态为 `inactive`。 |
| Cloud 发布目录 | `/opt/gooddealer-development/releases/<release-id>`；`/opt/gooddealer-development/current` 当前指向 `20261207T123907Z-p1-review-bb221954`，完整源码提交 `bb221954508a4f5cc74898c4a2305f90e400733f`（基于已验证冻结候选 `4936efcfcbcb7ddc767536772522cdcfd65daff5`，92 条迁移；本次新增纯云恢复 `202612060001` 与 Sedo 写入/同步拒绝证据 `202612060002`–`202612070001`）。受控备份位于 `/root/gooddealer-cutover-backups/20261207T123907Z-p1-review-bb221954`。上一 release `20261126T030916Z-grant-revision-c8d91f4` 保留用于回滚。 |
| Node/pnpm | Node `26.12.1`、pnpm `12.16.1`，必须与仓库 `package.json` 的 `packageManager` 和 `engines` 一致；当前 release 已使用这组精确工具链安装依赖并构建。systemd unit 固定调用 `/opt/gooddealer-development/runtime/node/bin/node`，该路径是指向 `runtime/node-26.12.1`（官方 tarball，按 `SHASUMS256.txt` 校验）的链接；Node 26 不再附带 corepack，pnpm 以 npm 安装在同一 runtime 内。上一版 `runtime/node-24.18.1` 保留，代码回滚到旧 release 时须同时把链接指回它。 |
| PostgreSQL | `gooddealer-postgres-development` 容器；PostgreSQL `18.4`；只映射 `127.0.0.1:55433`。该版本低于仓库锁定的 18.6 资格版本，只是开发运行事实。 |
| 数据库 | `gooddealer_development`；migrator `gooddealer_cloud_owner` 与普通 App、Account API、Identity capability issuer、Provider ingress、Provider worker 五个 runtime 登录角色相互隔离。2026-11-20 只读复核时为 `f872727` 的 71 条；随后于 `a1fd98a` 前进至 85 条、`c8d91f4` 前进至 88 条（含 Grant 商业 revision `202611260001`），并于 2026-12-07 随当前 release `20261207T123907Z-p1-review-bb221954`（`bb221954`）前向迁移至完整 92 条迁移（新增 `202612060001`–`202612070001`）。部署审查中五个 runtime 登录隔离，12 个相关角色均为 `NOSUPERUSER NOBYPASSRLS NOCREATEROLE`。 |
| PostgreSQL 持久卷 | `gooddealer-postgres-development-data`；禁止因测试、发布或排障重建。 |
| Nginx 站点 | `/etc/nginx/conf.d/api.gooddealer.com.conf`；只拥有该域名，不得修改其他站点。 |
| Account Nginx 站点 | `/etc/nginx/conf.d/account.gooddealer.com.conf`；Cloudflare origin lock、HSTS、CSP 与 `no-store` 已启用。 |
| TLS | `/etc/letsencrypt/live/api.gooddealer.com/`；Certbot 自动续期。 |
| OpenBao | 当前 `openbao-dev-v2.service`，API `127.0.0.1:8220`、cluster `8221`；旧 `openbao.service` 与 `8200/8201` 独立保留。均为 loopback，不经过 Nginx。 |

Cloud 当前使用 [`apps/cloud/src/entrypoints/development-server.ts`](../apps/cloud/src/entrypoints/development-server.ts)
作为现有 API 组合根。它把 Identity、Desktop OAuth 与公共 Cloud route 放在同一端口，并要求普通 App、Account
API、Identity capability issuer、Provider ingress、Provider worker 五个相互隔离的 runtime pool。独立的
[`development-migrate.ts`](../apps/cloud/src/entrypoints/development-migrate.ts) 由 oneshot 服务以
`gooddealer-migrator` 身份和 Owner URL 应用迁移；Owner 凭据不进入常驻 Cloud 进程。源码迁移的完整有序目录以
[`apps/cloud/src/db/migrations.ts`](../apps/cloud/src/db/migrations.ts) 为准，不能用本文的历史部署数量代替。
M015 已是规范化商业 baseline，不存在 M018 compatibility migration；M019 前必须由角色管理员运行
受控 role provisioning。当前已实际部署 `20261207T123907Z-p1-review-bb221954`（`bb221954`，基于冻结验证候选 `4936efcf`，含设备授权、交接、引导、强制接管、纯云恢复及受控 `rebootstrap/reopen`、Afternic/SellerHub/Atom/Sedo 写入与拒绝证据、Grant 商业 revision 在内的 92 条迁移与源码）；
这不代表真实设备旅程、真实 Afternic/Spaceship/Atom/Sedo 写入或外部 Gate 已经完成验收；不得
通过修改 ledger 或 checksum alias 绕过漂移检查。

最新部署记录显示 Cloud、worker 均 active，migrator 为 inactive、最近结果为 success；`/etc/gooddealer/commercial/development.json` 已于 2026-12-07 补齐 `"cloudflare:dns:write"` 与 `"sedo:marketplace:write"`，现包含全部 18 项 `featureEntitlements`（覆盖 `DESKTOP_COMMERCIAL_CAPABILITIES` 全部 16 项能力及 `feature:portfolio`/`feature:provider-read` 共 18 项；修改前备份位于同目录 `development.json.bak-before-20261207T123907Z-p1-review-bb221954`）。需要注意的是：
- **发布边界**：在线 release `20261207T123907Z-p1-review-bb221954`（`bb221954`）早于本机仓库随后按修订后 [ADR-0020](adr/0020-commercial-entitlement-and-local-access.md) 新增的 `CommercialCapabilityPolicy` / `bundle:pro-providers` 运行时能力解析；因此当前共享开发 VPS 仍按 `DESKTOP_COMMERCIAL_CAPABILITIES ∩ snapshot.featureEntitlements` 精确交集解析权限（且不含本地未上线的策略配置），直至后续获得用户授权再执行新的 Cloud release 切换。
- **已有 Stripe test 订阅的商业快照不会仅因配置更新自动刷新**，仍需该订阅触发下一次 `customer.subscription.*` webhook 事件（例如在 Stripe Test Dashboard / CLI 更新一条无关 metadata）后再由 Desktop 刷新 Grant。
开发组合根已装配独立 Identity ingress、Argon2id 账号访问服务、loopback Mailpit outbox worker，以及
Stripe 官方 SDK 的 test-mode catalog、Checkout、webhook 和退款 adapter；PayPal 保持失败关闭。
同一 API 组合根只有在 `GOODDEALER_DEPLOYMENT_ENV=staging`、
`GOODDEALER_EMAIL_PROVIDER=resend`、`GOODDEALER_RESEND_API_KEY` 由 secret custody 注入、
`GOODDEALER_IDENTITY_FROM_EMAIL` 为已验证 Resend 发件地址且 `GOODDEALER_ACCOUNT_ORIGIN` 为精确 HTTPS
origin 时才允许 Resend；任何缺失都会在启动时失败关闭。API key 不进入仓库、普通环境示例、日志或数据库。
独立的 self-hosted Provider worker 执行持久化作业，不依赖第三方 scheduler 服务。

Nginx 443 只接受 Cloudflare 官方代理网段的连接，且以连接对端地址判定来源；直接访问源站或伪造
`CF-Connecting-IP` 均返回 `403`。通过可信 Cloudflare 对端后，Nginx 重建真实客户端地址、覆盖
`X-Forwarded-For`，并执行每客户端边缘限流；Fastify 只信任同机 loopback Nginx 这一跳。

## 配置和秘密边界

VPS 上的配置位置只用于定位和权限审查，不能把内容输出到终端、对话、日志或工单：

| 文件 | 允许内容 | 权限 |
| --- | --- | --- |
| `/etc/gooddealer/cloud-runtime.env` | App、Account API、Identity issuer、Provider ingress、Provider worker 五个独立 PostgreSQL URL；Identity verification pepper、outbox key、独立 browser namespace HMAC key 和独立 Workspace sync cursor/confirmation HMAC key；以及非秘密文件定位和 loopback host/port。禁止 Owner URL，禁止五个 runtime 身份共用凭据；四个 key 必须分别为独立 32-byte base64url 值。 | `root:gooddealer 0640` |
| `/etc/gooddealer/cloud-migration.env` | 仅 Owner PostgreSQL URL；禁止 App URL 和运行时配置。 | `root:gooddealer-migrator 0640` |
| `/etc/gooddealer/provider-worker/development.env` | 仅 Provider worker 所需 PostgreSQL URL、Provider 配置定位和有界 drain 设置。 | `root:gooddealer-provider 0640` |
| `/etc/gooddealer/commercial/development.json` | Stripe test-mode API/webhook secrets 与 catalog ID；PayPal 未配置。`policy.featureEntitlements` 必须严格升序并符合当前协议能力目录；Grant 只包含已配置授权能力的精确交集。Afternic 观察、写入分别需要对应授权，不由启用路由推导。 | `root:gooddealer-provider 0640` |
| `/etc/gooddealer/postgres.env` | PostgreSQL 容器管理凭据。 | `root:root 0600` |
| `/etc/gooddealer/openbao-dev-v2/authority-approle.json` | 开发 AppRole RoleID/SecretID。 | `root:gooddealer 0640` |
| `/etc/gooddealer/openbao-dev-v2/public-keys.json` | 当前源码要求 OpenBao 地址及 grant/lease/standby/context/bootstrap 五个独立 purpose，各有 active key/version 与 1–8 把重叠 verifier key。五种用途已通过真实生产 signer/AppRole 冒烟，旧 Grant/Lease verifier 保留；详见 OpenBao 运行手册。 | `root:gooddealer 0640` |
| `/etc/gooddealer/openbao-dev-v2/ca.crt` | 开发 CA。 | `root:gooddealer 0640` |

禁止执行会回显环境或秘密的命令，包括无过滤的 `systemctl show`、`docker inspect`、`env`、`printenv`、
`cat /etc/gooddealer/*`、`set -x` 或携带连接串/Token 的命令参数。诊断日志必须在输出前对
`postgresql://`、`token`、`secret`、`password`、`role_id` 和 `secret_id` 做脱敏。VPS 不保存 OpenBao
root token、unseal key 或 `init.json`。

仓库根 `.env.local` 只属于当前 checkout 的本机 PostgreSQL profile，不能复制到 VPS，也不能用 VPS
连接串覆盖它。共享 VPS 凭据同样不能下载到 `.env.local`、仓库或普通 agent 临时文件。

## 安全的只读状态检查

以下检查不读取秘密内容，可用于开始工作前确认环境仍与本手册一致：

```sh
systemctl is-active gooddealer-cloud-development gooddealer-provider-worker-development \
  gooddealer-mailpit-development openbao openbao-dev-v2 nginx docker
systemctl show gooddealer-cloud-development-migrate.service --property=ActiveState,Result
systemctl is-enabled gooddealer-cloud-development
docker ps --filter name=^/gooddealer-postgres-development$ \
  --format '{{.Names}} {{.Status}} {{.Ports}}'
ss -lnt | grep -E '127\.0\.0\.1:(1025|8025|3100|55433|8200|8201|8220|8221)'
nginx -t
openssl x509 \
  -in /etc/letsencrypt/live/api.gooddealer.com/fullchain.pem \
  -noout -subject -issuer -dates
```

预期结果是所列常驻服务均为 `active`，migrator 为 `inactive` 且最近 `Result=success`，Cloud 服务为
`enabled`，PostgreSQL 为 `healthy`，Cloud、PostgreSQL、OpenBao 和 Mailpit 的相关端口都只绑定
loopback，Nginx 配置测试成功，证书 SAN/有效期覆盖
`api.gooddealer.com` 与 `account.gooddealer.com`。Nginx 现有其他站点
可能产生 `_` default server 冲突警告；只要 `nginx -t` 成功且 `api.gooddealer.com` 精确 server block
存在，该遗留警告不是修改其他站点的授权。

数据库结构检查必须从容器内以管理身份执行，只输出非秘密事实：

```sh
docker exec gooddealer-postgres-development \
  psql -X -At -U postgres -d gooddealer_development \
  -c 'SELECT count(*) FROM gooddealer_cloud_migrations'
```

历史空库证据覆盖当时的 25 条；2026-11-19 从精确匹配的 27 条前缀前向迁移至 clean `f872727`
的 71 条，逐项核验 id、owner_module 与 checksum，未改写已有 ledger。已核验五个 runtime URL
保持原值、Cloud 进程有 App URL 且无 Owner URL，以及 12 个相关角色不具超级用户或 bypass RLS。仓库当前 M015 SQL 的预期 checksum 是
`dc59e2bf2d2b83e1f91fe3aa5ae88caf47533727a600ab8e4f879a89338ae11e`，M019 的预期 checksum 是
`5d623459d97102796a8798de744191028a91bd12e2bcea5dc2fc8eb066b6e4b9`，其 closed purpose allowlist 包含
`refund_request`。完整待应用差集必须以当前源码目录与共享数据库有序 ledger 逐项比较，不能仅比较数量。每次部署必须先只读核验完整有序 ledger；缺失项只能通过受限 migrator 正常应用，不能直接改 ledger。应用后还需对商业表/约束/index/policy/function/grant、M019
roles/memberships、同步 v2 ledger/checkpoint/Cloudflare observation schema 与五个 runtime 登录身份
取得不含业务行和秘密的结构快照。

当前 M015 不提供 legacy purchase-ledger 到规范化聚合的 compatibility migration；M018 也不存在。
因此任何共享数据库若已应用不同 checksum 的旧 M015，都必须停止普通 migration/deployment，并由
具名数据处置决议选择受控重建或显式迁移方案。不得添加 checksum alias、`IF NOT EXISTS` 绕过、
改写 ledger、猜测表存在即兼容，或直接在共享数据上运行 greenfield M015/M019。M019 前还必须由
PostgreSQL 角色管理员审查并运行
`apps/cloud/scripts/provision-identity-capability-roles.sql`；migration 自身不会创建或弱化角色。

### PostgreSQL 18.6 非破坏升级门禁

共享 PostgreSQL 18.4 不属于仓库的 PostgreSQL 18.6 资格证据。升级必须由 Platform Operations
Owner 明确授权，并满足以下门禁；普通代码发布不得隐式执行版本升级：

1. 记录当前容器 image digest、`server_version`、extension 版本、完整 migration ledger 和无业务值的
   schema fingerprint；任何无法解释的漂移都先停止。
2. 对现有 volume 建立可恢复、受限且有保留期的快照/备份，并在隔离副本上完成恢复演练；不得以
   空库、重建共享 volume 或只记录“备份成功”代替恢复观察。
3. 在隔离副本上使用固定 digest 的 PostgreSQL 18.6，先验证启动和 schema/ledger 不变，再运行完整
   `pnpm test:postgres`、迁移前缀/幂等检查和授权负向测试。测试不得连接共享数据库。
4. 维护窗口内停止 Cloud 与 migrator 写入，确认无活动客户端并再次取得备份和 ledger 摘要；随后
   仅替换获批容器版本并复用原 volume。不得删除 volume、ledger、表或 RLS policy。
5. 重新开放流量前确认 18.6、容器健康、完整 ledger/checksum、schema fingerprint、角色
   `NOSUPERUSER NOBYPASSRLS`、loopback 监听、失败关闭冒烟和 OpenBao 冒烟。任一项失败即保持服务
   关闭，并从升级前快照执行已演练的恢复方案；不能用降级二进制直接打开已升级数据目录冒险回滚。

## 公网失败关闭冒烟

这些请求不需要账号或秘密，验证 Cloudflare、TLS、Nginx 和 Cloud 路由已经连通：

```sh
curl --silent --show-error --output /dev/null --write-out '%{http_code}\n' \
  https://api.gooddealer.com/

curl --silent --show-error --output /dev/null --write-out '%{http_code}\n' \
  --header 'Content-Type: application/x-www-form-urlencoded' \
  --data 'bad=body' \
  https://api.gooddealer.com/v1/desktop-oauth/token

curl --silent --show-error --output /dev/null --write-out '%{http_code}\n' \
  --header 'Content-Type: application/json' \
  --data '{}' \
  https://api.gooddealer.com/v1/devices/authorization-grant
```

当前预期依次为 `401`、`400`、`401`。这些状态是失败关闭证据，不是故障。不能在共享环境中创建
伪造 session、device binding、Entitlement 或 refresh token 来制造 `200`。共享开发环境另以一次性
staging 测试账号完成注册 `202`、Resend 实际投递、验证 `200`、host-only Secure/HttpOnly/SameSite=Lax
Cookie、session `200`、刷新后的 session discovery `200` 和退出后的旧 session `401`；这组 staging 冒烟不授权
生产邮件、公开客户注册或 live 商业声明。完整 Desktop OAuth/Grant 正向验收仍需受控身份和真实设备流程。

源站封闭必须另外验证，强制把域名解析到源站 IP 后预期 `403`；带伪造
`CF-Connecting-IP` 的同类请求也必须是 `403`。Cloudflare 官方 CIDR 变化时必须从官方端点更新
`geo` 与 `set_real_ip_from` 两份完全一致的清单，经 `nginx -t` 和上述负向探针验证后才能 reload。

OpenBao 正向冒烟必须验证 AppRole 登录、Lease/Active Grant/Standby Grant/Execution Context/Bootstrap Capability 五把 Transit key、固定版本和 Cloud 本地
Ed25519 复验，同时只输出布尔结果。不得直接输出短期 token、签名、SecretID 或完整 OpenBao wire。
探针实现和轮换要求见[开发 OpenBao 运行手册](DEVELOPMENT_OPENBAO.md)。

## 发布和回滚约束

共享 VPS 目前是人工发布，没有仓库内可重复部署脚本。Agent 不得把下列规则自行解释为发布授权：

1. 发布前使用仓库锁定的 Node `26.12.1` 运行根 `pnpm check`，并确认 `git diff --check` 通过。
2. 先只读检查目标 release id、Cloud 端口、systemd unit 和 `current` 链接；目标必须不存在。
3. 复制到新的 `/opt/gooddealer-development/releases/<release-id>`，明确排除 `.git`、`.env*`、
   `.specability`、`node_modules`、`target`、本机恢复材料和所有秘密。
4. 在新目录按 `pnpm-lock.yaml` 安装依赖，使用锁定 Node/pnpm 运行 Cloud typecheck、Desktop registry
   生成检查和 Account Web build；不得在线升级依赖版本。
5. 新版本验证通过后，停止 Cloud 与 Provider worker，取得受控数据库 archive、schema-only 快照及
   摘要，并验证完整 migration 前缀。原子切换 `current`，通过
   `gooddealer-cloud-development-migrate.service` 正常应用迁移；任何失败保持 writers 停止。
   不因失败自动回退旧代码或改写 ledger，先核验当前 schema 与恢复代码的兼容性。
6. Migration 目录精确核验后发布必要运行配置，以同文件系统原子目录交换发布 Account Web，
   保留旧构件，再启动 `gooddealer-cloud-development.service` 与
   `gooddealer-provider-worker-development.service`。确认服务 active、端口仍为
   loopback、migration catalog 一致，并以 `/proc/<pid>/environ` 的布尔检查证明存在 App URL 且
   不存在 Owner URL，再执行
   公网失败关闭与 OpenBao 正向冒烟。
7. 不得就地修改当前 release、覆盖 `/etc/nginx/nginx.conf`、删除其他 Nginx 站点、复用其他容器端口、
   清理未知 Docker 资源或把 OpenBao 任一 API/cluster 端口暴露公网。

代码回滚只能把 `current` 原子指回已验证的前一 release 并重启服务。数据库 migration 是前向且带
checksum 的；只有确认旧代码与当前 schema 兼容时才能回滚代码。禁止通过删除表、migration ledger
或 PostgreSQL volume 回滚。若 schema 不兼容，停止并制定具名恢复方案。

## 2026-12-07 实际发布证据

本次发布使用 clean `bb221954508a4f5cc74898c4a2305f90e400733f`（基于完整通过双 `umask` `pnpm check:candidate` 的候选快照 `4936efcfcbcb7ddc767536772522cdcfd65daff5`），发布 ID 为 `20261207T123907Z-p1-review-bb221954`；VPS 使用锁定 Node `26.12.1` / `pnpm 12.16.1` 执行 `pnpm install --frozen-lockfile`、`@gooddealer/cloud typecheck`、`desktop-registry` SHA-256 核对（`1eabbd28707953d3d36f3f183e8602aa6c41f47c94bae430a07680918e027223`）与 `@gooddealer/account-web` staging 构建。源码 `git archive` tar.gz SHA-256 为 `e5b991c3328e0b613666742b120d98c3351ee91ff4c7c9f9c839afe0a423f535`。

受控备份目录 `/root/gooddealer-cutover-backups/20261207T123907Z-p1-review-bb221954`（`0700`，内部文件 `0600`）保存 `database.dump`（经 `pg_restore --list` 验证可读）、`schema-before.sql`、`expected-catalog.json`、`preflight.json`、`schema-snapshot.json`、`migration-result.json`、`cutover-result.json` 与 `commercial-development.json.bak`（商业配置文件同目录另有 `development.json.bak-before-20261207T123907Z-p1-review-bb221954`，`0640`）。本次切换另按用户明确授权轮换了已过期的 OpenBao AppRole 7 天 SecretID（`secret_id_ttl: 604800`，详见 [OpenBao 运行手册](DEVELOPMENT_OPENBAO.md)）。

停写期间精确核对既有 88 条迁移前缀后，原子切换 `current` 并通过 `gooddealer-cloud-development-migrate.service` 前向应用 `202612060001`–`202612070001` 至完整 92 条；商业配置原子补齐至 18 项权益并通过新 release 的 `parseStripeTestProviderConfiguration` 校验；Account Web 通过 `renameat2(RENAME_EXCHANGE)` 原子切换，旧目录保留为 `/var/www/account.gooddealer.com.previous-20261207T123907Z-p1-review-bb221954`。未更改 Nginx、防火墙、数据库 volume、PostgreSQL 18.4 版本或旧 OpenBao。

发布后复核：7 个相关服务均 `active`、migrator 为 `inactive`/`Result=success`、相关端口均只监听 `127.0.0.1`、`nginx -t` 通过；`/proc/<MainPID>/environ` 证实不存在 Owner URL 且 5 个 runtime 数据库连接池互异；12 个 `gooddealer_*`/`gd_*` PostgreSQL 角色均为 `NOSUPERUSER NOBYPASSRLS NOCREATEROLE`；公网 `api.gooddealer.com` 返回 `401/400/401`、`account.gooddealer.com` 返回 `200`、直连源站与伪造 `CF-Connecting-IP` 均返回 `403`；以受限 `gooddealer` 用户和最新 release 代码执行 OpenBao 5 用途 Transit 冒烟通过（`signedPurposes: 5`、`wrongPurposeRejected: 20`、`probeClaimsOnly: true`）。此次发布不代表真实账号写入、PostgreSQL 18.6 资格或外部发行资格已完成验收。

## 2026-11-19 实际发布证据

本次发布使用 clean `f872727627ebdf4a619f5607796dae0e0d72a7b2`，根 `pnpm check` 已通过；
VPS 使用锁定 Node/pnpm 安装依赖，Cloud typecheck 与 Account Web staging build 通过。
源码 archive SHA256 为 `e7520e0b1b7972ccdced8703b9ba797dfca99e70afe4b217283899c699547e12`。

经独立审查的单次脚本保留于 VPS `/root/gooddealer-openbao-v2-ops/`；它不是仓库内通用部署工具。
受控备份目录 `/root/gooddealer-cutover-backups/20261119T095800Z-device-authority-v2-f872727`
为 `0700`，含旧 runtime env、数据库 `database.dump`、`schema-before.sql` 与 SHA256 metadata，
文件为 `0600`。`pg_restore --list` 证明 archive TOC 可读，没有执行数据库恢复演练。

Cloud 与 worker 在数据库快照/迁移前停止，71 条目录精确核验后仅替换四个非秘密 selector：
`GOODDEALER_OPENBAO_PUBLIC_KEYS_FILE`、`GOODDEALER_OPENBAO_APPROLE_FILE`、
`GOODDEALER_OPENBAO_REQUIRED_POLICY`、`NODE_EXTRA_CA_CERTS`。其余配置逐值保持，包括五个数据库
URL。Account Web 通过 `renameat2(RENAME_EXCHANGE)` 原子替换，旧目录保留在
`/var/www/account.gooddealer.com.previous-device-authority-v2`。未更改 Nginx、防火墙、数据库
volume、PostgreSQL 18.4 版本或旧 OpenBao。

发布后复核：Cloud/worker/新旧 OpenBao active；Cloud `3100`、数据库 `55433` 和两套 OpenBao
端口仅监听 loopback；API `401`、畸形 OAuth token `400`、无认证 Grant `401`、Account Web `200`；
直接源站与伪造 CF header 均 `403`。生产 signer/AppRole 以公开历史协议 fixture 完成五用途签名
与二十次错用途拒绝，没有伪造当前账户授权。此次证据不覆盖真实账号登录/交接、Afternic Provider
请求、030/031 Listing write evidence 迁移、PostgreSQL 18.6 升级、备份恢复演练或客户发行。

## Desktop 开发构建输入

共享环境的 Desktop 构建固定使用：

```text
https://api.gooddealer.com/（Desktop 固定 origin）
GOODDEALER_DESKTOP_AUTHORIZATION_KEYS_JSON=<由公开 OpenBao 材料生成的单行 registry JSON>
```

五种独立 Transit 用途与最小签名策略已部署到 v2。当前公开 registry 为本机
`/home/sean/.config/gooddealer/openbao-dev-v2/desktop-registry.json`，SHA256
`1eabbd28707953d3d36f3f183e8602aa6c41f47c94bae430a07680918e027223`。本机与实际 VPS runtime
配置生成摘要相同；旧两用途配置会失败关闭。恢复和轮换边界见[OpenBao 运行手册](DEVELOPMENT_OPENBAO.md)。

registry 必须通过以下命令从 `public-keys.json` 确定性生成，不能从运行时网络下载，也不能手写或
从 OpenBao 同一签名响应中取得：

```sh
pnpm --silent --filter @gooddealer/cloud desktop-registry
```

两项都是 Desktop 编译期信任输入。构建日志不得输出完整 registry；验证时只检查 schema version、
五个独立 purpose（`grant_v3`、`active_device_lease_v1`、`standby_grant_v1`、`execution_context_v1`、`bootstrap_capability_v1`）、每个 purpose 至少一把 key、全局唯一 `kid` 与 Ed25519 公钥。轮换构建必须先从
同时含旧/新 verifier key 的配置生成 registry 并发布 Desktop，再切换对应 purpose 的 `active` 引用；
旧 envelope 窗口结束后才从 Cloud verifier 和后续 Desktop registry 中撤旧。

## 常见故障定位

| 现象 | 检查顺序 | 禁止操作 |
| --- | --- | --- |
| Cloudflare `410` | 确认精确 Nginx server block、证书和 loopback Cloud；`410` 通常表示请求落入默认站点。 | 不覆盖全局 default server。 |
| `502` / 连接拒绝 | 检查 Cloud systemd 状态、journal 脱敏摘要、`127.0.0.1:3100` 和 PostgreSQL health。 | 不把 Cloud 改为 `0.0.0.0`。 |
| Cloud 重启循环 | 先检查锁定 Node 路径、release 中 `apps/cloud/node_modules/tsx`、独立 migrator 最近结果和 OpenBao seal 状态。 | 不打印 EnvironmentFile、把 Owner URL 放回 runtime unit 或跳过 migration。 |
| Transit 签名失败 | 检查 OpenBao active/unsealed、AppRole SecretID 是否过期、开发 CA 和固定 key version。 | 不使用 root token 运行 Cloud，不关闭 TLS 校验。 |
| Desktop token 换取成功但 Grant 被拒 | 核验当前角色、设备与账户 epoch、Active Lease、有效商业期限及五用途 signer；v4 的 Provider 能力是 entitlement 与目录的交集，空能力也可形成 local-only Active Grant，目录变化须经 Grant 修订账本换新 revision/digest，否则 Native 地板拒收并锁定，不能把缺少 Cloudflare 能力当作登录失败的通用原因。Standby 使用独立只读 Grant。 | 只读权益状态与能力投影；不手改 licensing 表、不伪造 Lease 或强行扩大能力。 |
| Desktop 登录第二段 authorize 返回 403、没有 Lease 行 | Lease 签名失败只表现为拒绝。先只读确认 OpenBao `sys/seal-status` 为 unsealed（VPS 重启后保持 sealed，须按 OpenBao 运行手册手动 unseal）、AppRole 用 `authority-approle.json` 能登录（SecretID 7 天到期）、授权所需各用途的 Transit key 能按固定版本签名。Active 还要求有效权益；合格的 Standby 登录不要求权益或新 Lease。 | 不打印 SecretID、token 或签名；不用 root token 运行 Cloud。 |
| TLS/Cloudflare 错误 | 检查源站证书有效期、`nginx -t`、Certbot renewal 和域名 server block。 | 不修改 Cloudflare SSL 模式或 DNS，除非用户另行授权。 |
| migration 数量/摘要漂移 | 对比 `apps/cloud/src/db/migrations.ts` 和数据库 ledger，停止发布。 | 不编辑 ledger、不强行标记 migration 已应用。 |

## 当前限制

- 单 VPS、单 PostgreSQL 容器、单节点 OpenBao；没有 HA、自动 unseal、HSM seal、异地恢复演练或
  生产监控/告警。
- AppRole SecretID 是七天有效的开发例外，需要受控人工轮换；生产必须改为 OpenBao Agent 或平台
  workload identity。
- 已用 Cloudflare 官方 IP allowlist 封闭 443 源站，但尚未启用 Authenticated Origin Pulls，且网段
  更新仍依赖人工维护；该开发源站不能被称为生产网络边界。
- staging 注册/验证/登录页面和已验证 Resend transactional-email Provider 已部署，但没有生产邮件、
  反滥用容量或公开客户注册资格；也没有任何 live-mode 商户、税务/销售地区资格、退款生产资格、
  完整客户管理网页或受控数据导出流程。Stripe test-mode Checkout、webhook 与由 Account Web 发起、
  Cloud worker 执行的首购退款仅是开发集成证据。
- macOS 签名、公证与官方渠道发行保持延期；该环境不能证明 Desktop 客户构件可发行。

这些限制不得通过 README 文案、测试夹具、手工数据库行或临时 Nginx/Cloudflare 规则绕过。
