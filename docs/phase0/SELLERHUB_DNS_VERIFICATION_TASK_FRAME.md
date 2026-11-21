# SellerHub 已挂牌域名的 Cloudflare TXT 验证

## 客户路径与范围

从「批量操作」里已持久认领且显示等待所有权验证的 SellerHub 上架项开始。原上架预览未包含 DNS 写入时，保存追加预览，列出目标域名、Cloudflare DNS 绑定和所选完整 TXT 选项的所有 owner。用户确认一次后，本机按项新增缺少的记录，对账后继续读取原 SellerHub 挂牌。原父计划仍对应原 POST。新上架预览同时包含可提前取得的 DNS 要求属于后续组合。范围规则按 [ADR-0027](../adr/0027-multi-platform-domain-providers-and-marketplaces.md)。

只支持资产已正式绑定、Cloudflare API 确认为 active 且公网递归解析器所见 NS 与 Zone 匹配的域名。TXT 选项按完整组选择，组内所有记录必需。已存在的匹配记录记为满足。同名其他 TXT 与其他类型记录保持原样。需要改变域名、Cloudflare Zone、记录名或验证选项时保存差异预览。SellerHub 的精确账户读回仍须符合原批准价格及全部挂牌条款，且明确为 `onSale`。

## 归属与实施边界

- SellerHub Native Service 读取官方 `GET /v1/sellerhub/verification-records`，保留完整 TXT 组，排除混合 A/AAAA 组。连接 incarnation 与原创建尝试保持一致。官方要求与验证值只在 Native 处理。 [Spaceship SellerHub API](https://docs.spaceship.dev/#tag/SellerHub)
- Cloudflare Native Service 从精确的已托管槽加载当前凭据。读取当前 Zone 与 TXT 配置来比较规范 FQDN 和 DNS 字符串，固定 `POST /client/v4/zones/{zone_id}/dns_records` 只新增批准的 TXT。公共递归 NS 必须与 Cloudflare Zone 的 nameserver 一致；认领前再次取得 NS 观察。每次调用前后复核 Native guard。写响应只作回执，GET 匹配表示配置存在。 [Cloudflare 新增记录](https://developers.cloudflare.com/api/resources/dns/subresources/records/methods/create/) [Cloudflare 读取记录](https://developers.cloudflare.com/api/resources/dns/subresources/records/methods/list/)
- local-storage 复用 `operation_plans`、`operation_plan_items`、`operation_attempts` 和 `operation_results`，追加 SQL 守卫。绑定原 SellerHub 已认领项、资产代次、正式 Zone 绑定及代次、两条连接和凭据代次、批准 TXT owner 与内容摘要。预检、认领、结果和父项续作仍由唯一 writer 与最终栅栏提交。发送前每条记录独立持久认领。退出、休眠或未知回执后只读对账。
- Cloudflare 写入需要当前签名 `cloudflare:dns:write` 权益和具名技术资格。写权益依赖观察权益；撤回写权益后的旧认领只用当前合格观察权读取。Cloud 接收独立用途及闭合结果的签名事实，不接收验证值、账户身份或凭据。
- Renderer 传递原已保存计划、规范域名和批准引用。展示验证 owner、TXT 数量、连接的脱敏名称及状态。Native 仅向持久化或 Renderer 输出有界状态、owner 和摘要。常规 DNS 观察也须通过已知验证摘要过滤内容，避免回流到业务库、同步、日志或备份。

## 验收与当前进度

桌面批准和 Native ProviderLane 已接通。仅 Native 读取完整验证选项及公共递归 NS，先核对精确 TXT 配置，再对缺少项保存逐条签名认领。重开以保存摘要继续查同一 Cloudflare Zone，保留同名其他 TXT。后续普通 DNS 观察过滤本机已预览的验证值。父挂牌确认为在售，或持久绑定发生变化时，撤销对应的未发送 TXT。选项变化也会结束未认领项，严格更新后的授权可经新批准取代旧未发送项。已认领未知项继续只读对账，SellerHub 连接撤销后仍可凭当前合格 Cloudflare 观察权核对原 Zone。Cloud 接收签名批准、发送认领和读回的有界事实。

自动化使用本机 SQLCipher/PostgreSQL 和固定 HTTP 响应验证重开、未知结果、多记录 AND、同名记录保留、绑定/授权变化和最终栅栏。真实验收需具名开发资格、受控 SellerHub 账户及 Cloudflare active Zone，并核对实际父区委派和 SellerHub 在售结果。当前 Linux 直连公共 DoH 未成功。Windows/macOS 实机及发行分别取证。
