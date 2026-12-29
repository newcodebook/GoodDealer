# ADR-0033：DNS Zone 绑定的接替与按委派归属

状态：Accepted，2026-12-05 接受（2026-11-24 提出）。

## 背景

GoDaddy 与 Porkbun 都已有 DNS 记录的 Native 只读客户端，提交分别为 9f9e124 和 5880f0f。

现有 Zone 绑定的规则有两条：

- `domain_asset_provider_bindings` 的 `domain_asset_provider_bindings_singleton` 索引保证每项资产最多一个 `zone` 绑定。
- 身份不可变与不可删除触发器覆盖全部绑定行。Listing 迁移只给 `listing` 改用"在用行唯一"索引，触发器没有放宽。

ADR-0027 允许旧 Listing 解除绑定后由新 Listing 接替，同时写明"Registrar/DNS 保持各自单资源唯一性"。台账阶段 2 另列一项：注册商委派观察接入后，与 Zone 分配的 nameserver 比对。

在现有规则内，下面的现行做法可以推进，不需要本 ADR：

- 追加迁移，让连接按官方最小权限事实扩展角色。ADR-0027 允许一个连接承担多种角色，且已记录 Porkbun 的 Read-only 密钥同时覆盖归集与 DNS 读取。
- 只为尚无 Zone 绑定的资产建立非 Cloudflare 的 Zone 绑定。绑定状态为 `unverified`，直到委派核对存在为止。
- DNS 健康按绑定连接选取 `dns_zone_observations`，Cloudflare 原有的投影头保持不变。
- 非 Cloudflare 的证据只留在本地。

这些做法覆盖不了用户把 DNS 从一家平台迁到另一家的情况：旧绑定会永远占位，后来的平台在 `admits_existing` 处失败关闭。

## 决策

1. **按委派决定归属。**
   - 只有当注册商观察到的 nameserver 属于某平台已核实的权威 nameserver 集合时，该平台的 Zone 绑定才能进入 `verified`。
   - 官方不提供该集合的平台，由用户在界面确认。
   - 委派与绑定不一致时，绑定标为 `conflicted`，不自动改绑。
2. **Zone 绑定可以接替。**
   - 追加迁移，把 `zone` 移出 `domain_asset_provider_bindings_singleton`，改为与 `live_listing` 相同的"在用行唯一"索引。
   - 不可变与不可删除触发器保持不变：旧绑定置为 `detached` 并保留，新绑定接替，两者不能同时在用。
   - 接替只能由决策 1 的委派事实或用户确认触发。

本 ADR 修订 ADR-0027"平台账户与资源模型"一节中"Registrar/DNS 保持各自单资源唯一性"一句的 DNS 部分。被接受时同步更新 ADR-0027 该句；已应用的 `listing_provider_binding.sql` 受迁移校验和保护，保持不变，由新的追加迁移在文件头说明它取代该迁移对 `zone` 的单例语义。

## 影响

已接受决策 1 与决策 2，实施顺序为委派观察 → 绑定接替迁移 → 界面确认，并已完成首阶段落地：

- 绑定接替迁移（`202612060001` [zone_provider_binding_succession.sql](../../crates/local-storage/src/active_workspace/zone_provider_binding_succession.sql)）、按委派归属对账、Porkbun DNS 候选观察不覆盖现有绑定，以及桌面端[DNS 验证](../../apps/desktop/src/features/dns/dns-verification/dns-verification.tsx)的 Zone 归属确认与接替弹窗均已在源码与本地测试中实现。
- GoDaddy DNS 读取在官方 PAT scope 核实后按同样方式组合。
- 注册商委派观察随各支持委派读取的平台持续扩展；在无正式权威 nameserver 集合的平台（如 Porkbun DNS）上仍由界面显式确认驱动。
