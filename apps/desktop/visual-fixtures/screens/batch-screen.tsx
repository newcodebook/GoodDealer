import type {
  AfternicConnectionPort,
  AfternicDelistPort,
  AfternicListingWritePort,
  AtomMarketplacePort,
  AtomStandardDelistPort,
  AtomStandardListingPort,
  SedoListingWritePort,
  SedoMarketplacePort,
  SellerHubBinPricePort,
  SellerHubCreatePort,
  SellerHubDelistPort,
  SellerHubPort,
} from "@gooddealer/client-core";
import { defaultLocale, getPresentationCopy } from "@gooddealer/i18n";
import { useEffect, useMemo, useState } from "react";

import {
  AfternicDelistPanel,
  AfternicListingWritePanel,
  AtomStandardDelistPanel,
  AtomStandardListingPanel,
  BatchDetail,
  BatchList,
  BatchWorkbench,
  SedoListingWritePanel,
  SellerHubBinPricePanel,
  SellerHubCreatePanel,
  SellerHubDelistPanel,
  type BatchPhase,
} from "../../src/features/operations/batch-operations";
import { mockBatchDetail, mockBatchJobs, mockToday, mockBatchProgress } from "../mock/batch-fixtures";
import { MockShell, mockShellStatus } from "../mock/mock-shell";
import type { DesignWindowPlatform } from "../screen-registry";

export type BatchVariant = "list" | "workbench" | "b-draft" | "b-run" | "b-done" | "b-part" | "b-rb";

export const batchVariants: readonly { readonly id: BatchVariant; readonly label: string }[] = [
  { id: "list", label: "列表" },
  { id: "workbench", label: "操作工作台" },
  { id: "b-draft", label: "计划 · 含高风险" },
  { id: "b-run", label: "执行中" },
  { id: "b-done", label: "已完成" },
  { id: "b-part", label: "部分失败" },
  { id: "b-rb", label: "已回滚" },
];

const mockConnId = "11111111-1111-4111-8111-111111111111";
const mockCreatedAt = "2026-11-26T08:00:00Z";
const neverCalled = async (): Promise<never> => { throw new Error("mock only"); };

const mockAfternicConnPort: AfternicConnectionPort = {
  status: async () => ({
    schemaVersion: 1,
    observeQualified: true,
    observeEntitled: true,
    controlledAcceptance: null,
    capturable: true,
    laneState: "ready",
    lastOperation: null,
    connections: [{
      connectionId: mockConnId,
      displayLabel: "主卖场 Afternic",
      state: "active",
      purgePending: false,
      lastScan: { observed: 18, imported: 18, skippedDeleted: 0, completedAt: mockCreatedAt },
    }],
  }),
  connect: async () => undefined,
  refresh: async () => undefined,
  revoke: async () => undefined,
};

const mockSellerHubConnPort: SellerHubPort = {
  status: async () => ({
    schemaVersion: 1,
    observeQualified: true,
    observeEntitled: true,
    capturable: true,
    laneState: "ready",
    lastOperation: null,
    connections: [{
      connectionId: mockConnId,
      displayLabel: "主力 Spaceship",
      state: "active",
      scanPending: false,
      lastScan: { observed: 5, imported: 5, skipped: 0, completedAt: mockCreatedAt },
    }],
  }),
  submit: async () => undefined,
};

const mockAtomConnPort: AtomMarketplacePort = {
  status: async () => ({
    schemaVersion: 1,
    observeQualified: true,
    observeEntitled: true,
    capturable: true,
    laneState: "ready",
    lastOperation: null,
    connections: [{
      connectionId: mockConnId,
      displayLabel: "Atom 卖家号",
      state: "active",
      scanPending: false,
      lastScan: { observed: 4, imported: 4, skipped: 0, completedAt: mockCreatedAt, standardReview: null },
    }],
  }),
  submit: async () => undefined,
};

const mockAfternicWritePort: AfternicListingWritePort = {
  status: async () => ({ schemaVersion: 1, controlledAcceptance: null, writeQualified: true, writeEntitled: true, executionAvailable: true, plans: [], detail: null }),
  preview: neverCalled,
  approve: neverCalled,
};

const mockAfternicDelistPort: AfternicDelistPort = {
  status: async () => ({ schemaVersion: 1, controlledAcceptance: null, writeQualified: true, writeEntitled: true, executionAvailable: true, plans: [], detail: null }),
  preview: neverCalled,
  approve: neverCalled,
};

const mockSellerHubCreatePort: SellerHubCreatePort = {
  status: async () => ({ schemaVersion: 1, writeQualified: true, writeEntitled: true, executionAvailable: true, recent: [], plan: null }),
  preview: neverCalled,
  approve: neverCalled,
};

const mockSellerHubPricePort: SellerHubBinPricePort = {
  status: async () => ({ schemaVersion: 1, writeQualified: true, writeEntitled: true, executionAvailable: true, recent: [], plan: null }),
  preview: neverCalled,
  approve: neverCalled,
};

const mockSellerHubDelistPort: SellerHubDelistPort = {
  status: async () => ({ schemaVersion: 1, executionAvailable: true, recent: [], plan: null }),
  preview: neverCalled,
  approve: neverCalled,
};

const mockAtomDelistPort: AtomStandardDelistPort = {
  status: async () => ({ schemaVersion: 1, executionAvailable: true, recent: [], plan: null }),
  preview: neverCalled,
  approve: neverCalled,
};

const mockAtomListingPort: AtomStandardListingPort = {
  status: async () => ({ schemaVersion: 1, writeQualified: true, writeEntitled: true, executionAvailable: true, recent: [], plan: null }),
  preview: neverCalled,
  approve: neverCalled,
};

const mockSedoConnPort: SedoMarketplacePort = {
  status: async () => ({
    schemaVersion: 1,
    observeQualified: true,
    observeEntitled: true,
    capturable: true,
    laneState: "ready",
    lastOperation: null,
    connections: [{
      connectionId: mockConnId,
      displayLabel: "Sedo 卖家号",
      state: "active",
      scanPending: false,
      lastScan: { observed: 3, imported: 3, skipped: 0, completedAt: mockCreatedAt },
    }],
  }),
  submit: async () => undefined,
};

const mockSedoListingWritePort: SedoListingWritePort = {
  status: async () => ({ schemaVersion: 1, writeQualified: true, writeEntitled: true, executionAvailable: true, recent: [], plan: null }),
  preview: neverCalled,
  approve: neverCalled,
};

/** Batch list ↔ detail with a simulated approval → execution → result run for the draft batch. */
export function BatchScreen({ variant, platform, onNavigateScreen }: {
  readonly variant: BatchVariant;
  readonly platform: DesignWindowPlatform;
  readonly onNavigateScreen: (id: string) => void;
}) {
  const locale = defaultLocale;
  const copy = getPresentationCopy(locale, "batchOperation");
  const [openId, setOpenId] = useState<string | null>(variant === "list" || variant === "workbench" ? null : variant);
  const [excluded, setExcluded] = useState<readonly string[]>([]);
  const [phaseOverride, setPhaseOverride] = useState<BatchPhase | null>(null);
  const [percent, setPercent] = useState(0);
  const job = mockBatchJobs.find((candidate) => candidate.id === openId) ?? null;
  const phase = phaseOverride ?? job?.phase ?? null;

  // An approved draft runs to completion in a few seconds so the run and result views can be reviewed.
  useEffect(() => {
    if (phaseOverride !== "running") return undefined;
    const timer = setInterval(() => setPercent((value) => {
      if (value >= 100) { clearInterval(timer); setPhaseOverride("completed"); return 100; }
      return value + 4;
    }), 120);
    return () => clearInterval(timer);
  }, [phaseOverride]);

  const detail = useMemo(() => job === null || phase === null ? null : mockBatchDetail(job, excluded, phase), [job, excluded, phase]);
  const progress = job === null ? undefined : mockBatchProgress(job, phaseOverride === null ? job.progressPercent : percent);
  const approve = () => { setPercent(0); setPhaseOverride("running"); };
  const listNode = <BatchList locale={locale} jobs={mockBatchJobs} today={mockToday} onOpen={setOpenId} onCreateFromLibrary={() => onNavigateScreen("asset-library")} />;

  return (
    <MockShell
      locale={locale}
      platform={platform}
      activeNavigationId="batch"
      title={job === null ? copy.title : job.title}
      {...(job === null ? {} : { crumb: copy.title })}
      status={mockShellStatus(0, phase === "running")}
      onNavigateScreen={onNavigateScreen}
    >
      {job !== null && detail !== null ? (
        <BatchDetail
          locale={locale}
          batch={detail}
          {...(progress === undefined ? {} : { progress })}
          onBack={() => { setOpenId(null); setExcluded([]); setPhaseOverride(null); }}
          onApprove={approve}
          onApproveStandardOnly={approve}
          onExcludeItem={(itemId, exclude) => setExcluded((current) => exclude ? [...current, itemId] : current.filter((id) => id !== itemId))}
          onRetryFailed={() => undefined}
          onCheckUnknown={() => undefined}
          onOpenManualTasks={() => onNavigateScreen("task-inbox")}
          onOpenHistory={() => onNavigateScreen("history-log")}
        />
      ) : variant === "workbench" ? (
        <BatchWorkbench
          locale={locale}
          prefill={null}
          panels={{
            afternic_update: <AfternicListingWritePanel locale={locale} port={mockAfternicWritePort} connectionsPort={mockAfternicConnPort} readOnly={false} onChanged={() => undefined} />,
            afternic_delist: <AfternicDelistPanel locale={locale} port={mockAfternicDelistPort} connectionsPort={mockAfternicConnPort} readOnly={false} onChanged={() => undefined} />,
            sellerhub_create: <SellerHubCreatePanel locale={locale} port={mockSellerHubCreatePort} connectionsPort={mockSellerHubConnPort} readOnly={false} onChanged={() => undefined} />,
            sellerhub_price: <SellerHubBinPricePanel locale={locale} port={mockSellerHubPricePort} connectionsPort={mockSellerHubConnPort} readOnly={false} onChanged={() => undefined} />,
            sellerhub_delist: <SellerHubDelistPanel locale={locale} port={mockSellerHubDelistPort} connectionsPort={mockSellerHubConnPort} readOnly={false} onChanged={() => undefined} />,
            atom_create: <AtomStandardListingPanel locale={locale} port={mockAtomListingPort} connectionsPort={mockAtomConnPort} readOnly={false} />,
            atom_delist: <AtomStandardDelistPanel locale={locale} port={mockAtomDelistPort} connectionsPort={mockAtomConnPort} readOnly={false} />,
            sedo_write: <SedoListingWritePanel locale={locale} port={mockSedoListingWritePort} connectionsPort={mockSedoConnPort} readOnly={false} />,
          }}
          history={listNode}
          historyCount={mockBatchJobs.length}
        />
      ) : (
        listNode
      )}
    </MockShell>
  );
}
