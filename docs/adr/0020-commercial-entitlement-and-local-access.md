# ADR-0020：商业授权、本地访问与运营配置

状态：Accepted

## 权威与授权

GoodDealer 将商业事实、服务器运行授权和本地数据访问视为三种不同权威。

- Cloud Licensing 拥有计划、循环订阅或固定期限预付授权、付款状态、退款、Entitlement 修订和商业期限。
- Cloud Devices 根据有效账号、Entitlement、设备绑定和安全 Epoch 签发短期、目的限定的运行授权。
- `gooddealer-local-storage` 的 Desktop Local Host 拥有本地数据库身份、SQLCipher key 和有效本地能力
  裁决；`secure-host-core` 持有 OAuth/device/Provider 等非存储能力；Renderer 不能扩大任何能力。

License Key 只能作为一次性兑换材料，不能成为 Desktop 的长期执行权威。所有能够扩大权限的
服务器字段必须被目的限定的服务器签名覆盖，并按授权类型绑定账号、个人默认工作区、设备、安全 Epoch、
能力和期限。Active 执行授权绑定 Lease Epoch；不含 Lease 的 Standby 授权按 ADR-0032 绑定单调 epoch 地板。

付款 webhook 是商业事实的触发器而不是直接权威。已启用的 provider adapter 必须先验证原始消息，
再通过对应官方服务端 SDK 回查当前 Subscription、Checkout 或 Order，并用显式
product/plan allowlist 生成 provider-neutral 快照。固定期限付款与退款必须关联可信 Checkout/Order
创建命令在 Provider 调用前保存的服务器端 `ProviderBinding`；不得
依赖自由文本、客户端提交的账号或 webhook 中未经回查的字段推断权益。

商业授权到期、暂停或退款后，已经在该 Host 上验证并绑定的本地工作区仍允许查看和受控导出，
但该商业只读能力不允许本地业务修改、同步或 Provider 外部操作。独立取得的 Standby 会话
可按 ADR-0032 的封闭允许表读取同步副本，不要求有效商业权益。设备撤销、账号安全恢复或本地完整性失败属于
安全锁定，不继承该商业只读能力；数据保持加密且不被删除，只能通过重新认证或受控恢复重新开放。

## 能力裁决

Host 计算的有效能力是服务器签名授权、设备与 Lease 状态、商业状态、本地完整性、可信时间和
本地安全策略的交集。当前能力集合为：

- `local:read`
- `local:export`
- `workspace:mutate`
- `sync:replicate`
- `provider:execute`

商业只读只包含前两项。有效离线 Lease 可继续授权本地业务修改，但不能由客户端延长；同步需要
Cloud transport，Provider 外部操作还必须满足操作自身的最小能力和副作用协议。

### 具名 Provider 权限

Active Grant v4 使用 `gd.desktop-authorization-grant.v4` 和
`GOODDEALER-DESKTOP-AUTHORIZATION-GRANT-V4` 签名域。`commercialAuthority` v2 的
`capabilities` 是当前发布封闭能力集 `DESKTOP_COMMERCIAL_CAPABILITIES` 的严格升序无重复子集；允许空集合，空集合保留有效本地商业 scopes，但没有 Provider 权限。任何写能力（例如 `afternic:marketplace:write`、`atom:marketplace:write`、`cloudflare:dns:write`、`sedo:marketplace:write`、`spaceship:marketplace:write`）必须同时具备其对应的 observe 能力，否则受控配置、策略构建与签发均拒绝，不自动补权。

Licensing 快照只冻结商业档位与组合权益（如 `plan` 与 `bundle:pro-providers` 等历史账单事实），不再强迫历史订单快照写死每项细分平台权限字符串。当 Cloud 组合注入受控、启动期严格校验的 `CommercialCapabilityPolicy`（按 `plan -> 平台能力清单` 映射，并扣除运维紧急关停 `disabledCapabilities`）时，Grant 签发与 Cloud 观测入口按当前有效策略为 `snapshot.plan` 解析具名能力，未配置的未知计划失败关闭返回空集合；若未注入策略（或未启用策略），则退回 `DESKTOP_COMMERCIAL_CAPABILITIES ∩ snapshot.featureEntitlements` 的精确交集，绝不从裸计划名称无配置自动赋权。

当新版本为既有套餐上线新平台能力或运维通过 `disabledCapabilities` 紧急关闭单项能力时，Cloud 的 Grant 修订账本（`device_grant_commercial_revisions`，仅 owner 可读写）会对比每个账户最近一次签发所用的 Licensing revision、快照 digest 与解析后的有效能力集合；三者任一变化时 Grant revision 严格递增，账本首次建立时从 Licensing revision + 1 开始，以越过旧版本可能已签发的同号 Grant。Grant 的 digest 取对应 Grant revision 的快照，因此新 revision 必然带新 digest，现有活跃订阅用户无需等待支付回调或改写历史订单，在下次 Grant 刷新即可按 Native 防回滚地板规则自动获得或撤销对应能力。Licensing revision 低于账本记录时视为过期并拒绝签发。

不得从旧 Cloudflare 权限、平台名录或 Active 角色推导 Afternic 等其余平台权限；运营变更只能通过受控配置与策略上线产生新的 Grant revision/digest。Host 在每次网络边界和最终提交同时核对当前具名权限、连接代次和对应能力的独立资格。`provider:execute` 是分类概念，不能仅由 Active 角色向 Renderer 宣告可执行。

Native 授权地板保存已验签的能力集合。相同商业 revision 或相同投影 digest 的权限与期限必须一致；新 revision 与新 digest 可以增加或撤销权限。旧地板记录只保留其当时明确授予的 Cloudflare singleton，不能推断新增权限；所有 epoch、签发时间和最后本机 Active epoch 的未知语义保持不变。

## 商业计划、退款与 Provider

首发提供同一功能权益的一档产品：USD 9.80 月付订阅、USD 98 年付订阅，以及 USD 498 的 10 年
固定期限预付授权。10 年授权从首次付款成功时起计算，不自动续费；它不是永久买断。月付和年付
可随时取消续费，权益保留至已付周期结束。

同一 GoodDealer 账号任何时候最多有一个正在创建、待批准或有效的商业购买。首发只在 catalog 和
客户界面中开放 Stripe；PayPal adapter 是可选扩展能力，不参与首发或生产资格判定，只有在未来完成
独立配置和资格后才可发布。切换 Provider 时先取消旧订阅续费，待已付周期结束后再通过另一已启用
Provider 购买。GoodDealer 统一校验优惠活动的资格、期限和次数，再映射到已启用 Provider 的受控
价格、计划或优惠对象，未知或不可映射的优惠失败关闭且不可叠加。

不提供免费试用。每个 GoodDealer 账号终身唯一的首次 settled acquisition 从 Provider 结算时间起
享有 336 小时全额退款窗口；续费不会移动截止时间或产生新窗口。退款请求一经接受就原子撤销
商业写入、同步和 Provider 执行能力并进入商业只读；订阅必须先确认 termination 才能规划退款，
unknown/manual 状态不表示完成，固定期限必须由 exact binding、同币种完整剩余金额的成功退款事实完成。公开
价格不含适用税费，结账只向已经完成支付和税务合规准备的国家或地区开放。

所有商业计划继续采用最多两台绑定设备、一台活动设备，以及最长 24 小时的外部执行授权窗口。将来若延长
纯本地编辑窗口，必须使用独立期限，不能同时扩大 Provider 外部副作用窗口。

`credentialRefreshDueAt` 表达服务器 Entitlement 投影下一次应刷新 Provider 事实的调度时间，不是
商业授权硬截止。没有实际组合刷新任务时，设备资格不得据此提前中断已付周期：active 截止于
`commercialExpiresAt`，grace 截止于 `offlineGraceUntil`，已回查为 pending、suspended 或 revoked
仍立即失败关闭。上述商业期限不扩大单次 Lease 最长 24 小时的外部执行窗口。

## 后果

- Desktop 不能再以单一 `ready` 布尔值同时控制读取和修改。
- Host 必须保存一个仅用于定位既有数据库和授予本地只读的已验证工作区绑定；该绑定不能签发、
  延长或替代服务器运行授权。
- 商业到期、设备撤销和完整性失败必须显示为不同状态。
- 远程撤销在在线刷新时立即生效；离线设备最迟在已签授权到期时失效，产品不得承诺无法实现的
  即时离线撤销。
- 授权失效、恢复和设备切换不得清空本地数据库，也不得用 Cloud 副本覆盖本地权威。
- Grant 与 Lease 的生产签名私钥不得进入普通 Cloud 应用进程；按
  [ADR-0021](0021-self-hosted-openbao-transit-signing.md) 使用自托管 OpenBao Transit，按 purpose
  分钥、固定版本、审计和轮换，并由 Cloud 使用独立受信公钥复验返回签名。

## 独立恢复与运营空间

离线独立备份在隔离数据集中查看与导出，不依赖旧安装绑定、登录或商业授权；不开放当前工作区写入、同步
或 Provider 执行，按 [ADR-0023](0023-business-backup-and-recovery.md) 实施。

当前价格不作为长期成本结论，也不成为 Native 或数据库的硬编码限制。Cloud Licensing 集中拥有
计划、优惠、支付 Provider 映射和权益版本；运营变更需校验、授权、审计与回滚，历史订单及已购
期限仍保留其购买时事实。先使用具体配置和既有端口，不新增推测性的通用规则引擎。
