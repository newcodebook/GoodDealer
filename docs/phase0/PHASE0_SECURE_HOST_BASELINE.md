# GoodDealer Phase 0 Secure Host 基线

状态：Active foundation; production construction is denying.

## 当前公开面

`secure-host-core` 当前不公开任何 SQLCipher key 或备份类型、操作、依赖、桥接 API。它只拥有 OAuth、
授权验签、设备身份和 Cloudflare 只读等非存储 Host 能力。SQLCipher key 与完整备份边界都由
`gooddealer-local-storage` 的 `DesktopLocalHost` 独占。

完整备份边界由 `gooddealer-local-storage` 的 `DesktopLocalHost` 独占：GDBK v2 的用户恢复材料、
独立工件与隔离离线数据集，以及 GDBK v1 的 authority continuity protocol、strict 容器、安装级
`backup-wrap-v1` KEK、rollback-anchor capability、native handle/journal、projection、ephemeral candidate
与 current-DB restore 均为 crate-private。Desktop 只做有界 raw IPC、单次 `spawn_blocking` 和脱敏映射；
client-core 只做严格一次性/CAS 合同。

## 当前关联边界

| 范围 | 当前状态 | 结论 |
| --- | --- | --- |
| Local backup | GDBK v2 已实现独立工件、用户恢复材料、隔离 SQLCipher 离线查看/导出及授权差异导入，并取得 Linux GTK 与源库移除后的离线证据。安装绑定 GDBK v1 的 strict 容器、allowlisted candidate/诚实恢复和仅在 `cfg(test)` 编译的 continuity/rebootstrap 协议仍是私有开发状态。 | v2 的 Windows/macOS 互恢复和目标平台发布故障资格尚未取得；v1 生产不保留 recovery shell，只保留 fixed-resource residue absence gate，且缺少 native picker、稳定 handle、真实 KEK custody、独立 non-rollbackable anchor、true create-only slot key、safe `SQLITE_FCNTL_HAS_MOVED`/custody VFS 与目标平台资格，因此 v1 活动库备份、continuity、rebootstrap 均为 `unavailable`。 |
| Browser | 自动化宿主报告 `Unavailable`。 | 没有浏览器执行、页面桥接或 Desktop 组合。 |
| Desktop | Tauri 精确注册当前具名本地业务、备份、认证与 Cloudflare 命令；未授权时锁定。 | 不能增加路径、密钥、SQL、Provider 账号或 Cloud Repository 参数。 |
| Cloud | 公共账号/授权/billing route 与五类 Licensing provider 周期作业已经组合；共享开发环境部署了 self-hosted worker 和 Stripe test mode。 | Host 基础与开发部署不证明生产 worker、live provider 或客户发行。 |

## 已接受的受保护操作约束

任何本地受保护操作必须：

- 由拥有模块定义具体、最小且不可泛化的 Host API；
- 将秘密和支撑权威保持在 Host 私有状态中；
- 对调用方输入做严格验证，并在身份、作用域或资源不确定时拒绝；
- 不将备份操作扩展为通用密钥、存储、网络或浏览器控制面；
- GDBK v1 只支持同一安装/账号/工作区；`active` 与 `verified_local_continuation` 可导出/检查，恢复只允许 `active`，且 Provider/OAuth/session/authority/sync-control 数据全部排除；GDBK v2 使用独立用户恢复材料，不继承该安装绑定；
- 最终备份恢复只在当前数据库创建新 mutation/field/tombstone/history/outbox，不使用旧数据库 pointer swap 或伪造 revision/cursor/epoch floor；
- 使用真实的原生环境、最终构件和独立审查作为资格证据。

## 未完成的外部前提

ADR-0023 已定义 SQLite 源身份为 Host-owned 的已打开连接，而非路径或可选 VFS；
[ADR-0023](../adr/0023-business-backup-and-recovery.md) 固定 strict GDBK v1、
安装级 KEK、handle-based 两阶段 journal 与诚实业务恢复，并为 GDBK v2 独立备份定义隔离离线读出与
授权导入边界。GDBK v1 的生产 Backup KEK、独立 non-rollbackable anchor、create-only rebootstrap slot
custody、safe active-database move detection/原生 handle/crash 资格，以及 GDBK v2 的 Windows/macOS
互恢复与目标平台发布故障资格仍未完成。Portable 或本地测试不能替代这些证据；v1 对应能力在完成前
保持不可用，v2 只能声明已取得的 Linux 局部证据。签名应用、持久归档、独立审查和 Gate closure
也仍需要各自的外部资格。
