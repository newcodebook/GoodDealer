# ADR-0037：独立便携备份 v3（`GDBK\0V3\0`）与可选加密平台凭据保险库

状态：Accepted，2026-12-25。

## 背景

在 [ADR-0023](0023-business-backup-and-recovery.md) 中，独立便携备份（`GDBK\0V2\0`）曾与云端恢复（Cloud Sync）及安装绑定备份（`GDBK\0V1\0`）一并排除所有平台 API 密钥。该设计虽然保护了服务端零秘密边界，但也导致用户在换机、重装系统或清库重建工作区时，即使持有自己的离线加密备份与恢复密钥，仍必须逐家重新查找并录入 6~12 家注册商 / DNS / 交易市场的 API 密钥，并且恢复后的连接中心没有任何历史连接清单。

用户明确区分了**云端备份/同步**与**用户自持离线本地备份**这两条完全不同的信任边界：

1. **云端同步 / 换机云恢复（Cloud）**：GoodDealer 服务端与 Cloud Postgres **永远不存储、不传输**任何平台 API 密钥或凭据证明。
2. **安装绑定本地备份（`GDBK\0V1\0` / `local_backup_*`）**：保持现有契约不变，继续排除平台凭据。
3. **用户自持离线便携备份（`GDBK\0V3\0` / `local_portable_backup`）**：`.gdbk` 与独立 256-bit CSPRNG `.gdkey` 均由用户自己离线保管，不经 GoodDealer Cloud。在此边界内，允许用户显式选择（界面默认勾选）将平台连接清单与加密凭据保险库一并写入离线备份，并在新设备/新工作区恢复时经原生层逐家探活重连。

## 核心决策

### 1. 信任域严格分离

- **Cloud 零秘密不变**：`.gdbk`、`.gdkey`、凭据保险库明文以及 `ProviderSecret` 绝不进入 Cloud Sync Outbox、Postgres、日志、错误消息或任何网络请求（恢复阶段仅向各官方平台发起正常探活校验请求）。
- **Renderer 零秘密不变**：明文凭据仅在 `local-storage` / `secure-host-core` / Native Tauri 的 `Zeroizing` 缓冲与临时随机密钥加密的隔离 SQLCipher `OfflineDataset` 中存活；`Opened`、`ImportPreview`、`ImportApplied` 仅返回非秘密连接摘要与统计。
- **JSON 明文导出继续排除凭据**：离线页面提供的“导出为 JSON”继续仅导出可读域名数据，绝不输出任何平台 API 密钥。
- **既有边界不放松**：`GDBK\0V1\0`（`local_backup_*`）、`backup-evidence-policy.test.mjs`、`tauri-command-policy.mjs` 命令清单以及 `secure-host-core` 的公共边界保持不变；`local_portable_backup` 命令签名与包装体保持原样。

### 2. `GDBK\0V3\0` 二进制容器与域隔离密钥

在保持 `GDBK\0V2\0` / `GDBK2-` 100% 向后兼容读取的前提下，新增 `GDBK\0V3\0` 与 `GDBK3-` 恢复材料：

- **Header（70 字节，大端序）**：`magic[8]`（`GDBK\0V3\0`）| `suite[2]`（`1`）| `projection_len[8]` | `vault_len[4]`（上限 `512 KiB`）| `salt[32]` | `nonce_prefix[16]`。
- **Manifest（74 字节，sequence `0`）**：`created_at[8]` | `allowlist_version[2]` | `projection_digest[32]` | `vault_digest[32]`（当 `vault_len == 0` 时必须全零；当 `vault_len > 0` 时为保险库明文 SHA-256）。
- **HKDF-SHA256 独立分域子密钥**：
  - 业务投影密钥：`info = GOODDEALER/GDBK-V3/BUSINESS-PROJECTION`
  - 凭据保险库密钥：`info = GOODDEALER/GDBK-V3/CREDENTIAL-VAULT`
- **Vault AEAD Frame（仅 `vault_len > 0` 时存在）**：使用 `XChaCha20-Poly1305` 与独立保险库密钥加密，nonce 为 `nonce_prefix[16] || u64::MAX.to_be_bytes()`，AAD 为 `header_v3[70] || b"VAULT\0\0\0"`。
- **跨版本隔离**：`GDBK2-` 密钥仅能打开 `GDBK\0V2\0`，`GDBK3-` 密钥仅能打开 `GDBK\0V3\0`；错配、截断、尾随字节、篡改长度或摘要全部失败关闭。
- **Vault Canonical JSON（`schemaVersion = 1`）**：最多 `64` 条记录，每条严格包含 `platform`（白名单）、`displayLabel`（去空白非空，`<= 128` 字节）、`roles`（去重白名单，`<= 8` 项）与可选 `credentialB64`（Base64URL 无填充，解码后 `<= 12 KiB`；未勾选加密凭据时仅写入 `credentialB64: null` 的非秘密连接清单）。

### 3. 六边形端口与无死锁生命周期

- `gooddealer-local-storage` 定义并导出窄端口 `PortableCredentialVaultPort`（`snapshot_credentials` / `restore_credentials`），以及 `PortableVaultCredentialEntry`（手动实现脱敏 `Debug`）、`PortableConnectionSummary`、`PortableCredentialRestoreFailure`、`PortableCredentialRestoreSummary`。
- `DesktopLocalHost` 通过 `OnceLock` 一次性挂载 `attach_portable_credential_vault`，避免循环依赖（`local-storage` 不依赖 `secure-host-core`）。
- **锁顺序不变量**：在调用 `PortableCredentialVaultPort` 前必须先释放 `authority_publication` 与 `runtime_state` 锁，防止回调 `host.begin_native_cloud_run()` 时发生重入死锁；写入 `.gdkey`/`.gdbk` 前重新获取锁并复核 `epoch`。

### 4. `ProviderSecret` 便携载荷编解码（`secure-host-core`）

- 新增 `ProviderSecret::encode_portable_bytes` 与 `ProviderSecret::decode_portable_bytes`，复用既有 `decode_capture` 逐平台格式校验（全部 8 家平台：`Cloudflare`、`Spaceship`、`Porkbun`、`GoDaddy`、`Aliyun`、`Afternic`、`Sedo`、`Atom`），输出始终使用 `Zeroizing<Vec<u8>>` 且受 `MAX_CAPTURE_BYTES` 上界约束。

### 5. 备份与恢复语义

- **创建备份（`action: "create"`）**：可选布尔字段 `includeProviderCredentials`（UI 在可创建模式下默认勾选）。
  - 勾选时：对当前所有 `active` 连接通过 `PortableCredentialVaultPort::snapshot_credentials` 读取并校验凭据（若存在活动连接但未挂载端口或任意槽位不可读，失败关闭，不静默丢弃凭据）；若无活动连接则正常导出不含凭据条目的 V3 备份。
  - 取消勾选时：仍以 V3 写入非秘密连接清单（`hasCredential: false`），便于恢复后了解曾经连过哪些平台并引导补填。
- **离线打开（`action: "open"`）**：解密后的业务投影与 Vault Blob 写入临时随机密钥加密的隔离 SQLCipher `OfflineDataset`；返回 `connections: PortableConnectionSummary[]`（零秘密）。未登录/无授权仍可离线查看连接清单与域名，也可导出不含凭据的域名 JSON。
- **预览与确认恢复（`preview_import` / `apply_import`）**：
  - 新增可选 `restoreProviderCredentials`（当备份含 `hasCredential == true` 的连接且可写工作区时 UI 默认勾选）。
  - 预览返回 `restorableCredentials` 计数；当 `additions + filled == 0 && restorableCredentials > 0` 时同样允许仅恢复平台连接。
  - 恢复过程对每家平台**独立容错且幂等**：
    - 已有同平台活动连接且外部账号指纹（Cloudflare/Atom/Sedo）或现有槽位明文一致 → 计入 `alreadyConnected` 并跳过；
    - 其余条目调用统一的 `connect_with_secret`：发起真实只读探活 → 重新签发本机新的 `connection_id`/`incarnation`/`public_proof` 与 OS Keyring 槽位 → 提交本地扫描结果（不进入 Cloud Outbox）；
    - 若遭遇 `AuthorityStale` 立即中止；其他单平台失败（例如密钥已在平台侧吊销或网络暂时不可达）仅记录非秘密原因码至 `failed`，不阻断其余平台恢复。

## 影响

- 用户换机、重装系统或清库升级时，只需保留自己的 `.gdbk` 与 `.gdkey` 两份离线文件，即可一键恢复域名业务数据与已授权的平台连接。
- Cloud 服务端始终不接触任何用户平台 API 密钥，满足最小信任面要求。
- 已有 `GDBK\0V2\0` 备份与 `GDBK2-` 恢复密钥继续可直接打开和导入。
