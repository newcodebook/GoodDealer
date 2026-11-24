import {
  canonicalizeDomainName, sellerHubDelistPreviewRequestSchema, type SellerHubDelistPlan,
  type SellerHubDelistPort, type SellerHubDelistStatus, type SellerHubPort,
} from "@gooddealer/client-core";
import { Button, Panel } from "@gooddealer/ui";
import { useEffect, useState } from "react";

export function SellerHubDelistPanel({ port, connectionsPort, readOnly, onChanged }: {
  readonly port: SellerHubDelistPort;
  readonly connectionsPort: SellerHubPort;
  readonly readOnly: boolean;
  readonly onChanged: () => void;
}) {
  const [status, setStatus] = useState<SellerHubDelistStatus | null>(null);
  const [connections, setConnections] = useState<Awaited<ReturnType<SellerHubPort["status"]>>["connections"]>([]);
  const [connectionId, setConnectionId] = useState("");
  const [domains, setDomains] = useState("");
  const [plan, setPlan] = useState<SellerHubDelistPlan | null>(null);
  const [busy, setBusy] = useState(false);
  const load = () => void Promise.all([
    port.status({ schemaVersion: 1, planId: plan?.planId ?? null }), connectionsPort.status(),
  ]).then(([next, provider]) => { setStatus(next); setConnections(provider.connections); }).catch(() => { setStatus(null); setConnections([]); });
  useEffect(() => { load(); const timer = setInterval(load, 2500); return () => clearInterval(timer); }, [plan?.planId]);
  const preview = async () => {
    setBusy(true);
    try {
      const input = sellerHubDelistPreviewRequestSchema.parse({ schemaVersion: 1, connectionId,
        domains: domains.split(/\r?\n/u).map(value => value.trim()).filter(Boolean).map(value => canonicalizeDomainName(value)) });
      const result = await port.preview(input);
      setPlan({ ...result, state: "awaiting_approval", items: result.domains.map(domain => ({ domain, state: "awaiting_approval", reason: null, retryAt: null })) });
    } finally { setBusy(false); }
  };
  const approve = async () => {
    if (!plan) return;
    setBusy(true);
    try { await port.approve({ schemaVersion: 1, planId: plan.planId, planHash: plan.planHash }); setPlan(null); onChanged(); await load(); }
    finally { setBusy(false); }
  };
  return <Panel><section aria-labelledby="sellerhub-delist-title">
    <h2 id="sellerhub-delist-title">SellerHub 批量下架</h2>
    <p role="status">{status?.executionAvailable === false ? "SellerHub 当前不可执行" : null}</p>
    {!readOnly && !plan && <form onSubmit={event => { event.preventDefault(); void preview(); }}>
      <label htmlFor="sellerhub-delist-connection">SellerHub 连接 ID</label>
      <select id="sellerhub-delist-connection" value={connectionId} onChange={event => setConnectionId(event.target.value)} required>
        <option value="">选择 SellerHub 连接</option>
        {connections.filter(connection => connection.state === "active").map(connection => <option key={connection.connectionId} value={connection.connectionId}>{connection.connectionId}</option>)}
      </select>
      <label htmlFor="sellerhub-delist-domains">域名，每行一个</label>
      <textarea id="sellerhub-delist-domains" value={domains} onChange={event => setDomains(event.target.value)} required />
      <Button type="submit" disabled={busy || status?.executionAvailable === false}>预览下架</Button>
    </form>}
    {plan && <div><p>将从 SellerHub 下架 {plan.items.length} 个域名。请确认最新预览。</p>
      <ul>{plan.items.map(item => <li key={item.domain}>{item.domain}</li>)}</ul>
      <Button type="button" onClick={() => void approve()} disabled={busy}>批准并执行</Button>
      <Button type="button" onClick={() => setPlan(null)} disabled={busy}>取消</Button>
    </div>}
    {status?.plan && !plan && <p>最近计划状态：{status.plan.state}</p>}
  </section></Panel>;
}
