import { getPresentationCopy, type Locale } from "@gooddealer/i18n";
import { SegmentedControl, Tabs, type SegmentedControlItem, type TabItem } from "@gooddealer/ui";
import { useEffect, useState, type ReactNode } from "react";

import type { ListingActionPrefill } from "./listing-action-prefill";
import "./batch-workbench.css";

export type BatchWorkbenchPanelKey =
  | "afternic_update"
  | "afternic_delist"
  | "sellerhub_create"
  | "sellerhub_price"
  | "sellerhub_delist"
  | "atom_create"
  | "atom_delist"
  | "sedo_write";

type WorkbenchTab = "afternic" | "sellerhub" | "atom" | "sedo" | "history";

export interface BatchWorkbenchProps {
  readonly locale: Locale;
  readonly prefill: ListingActionPrefill | null;
  readonly panels: Readonly<Record<BatchWorkbenchPanelKey, ReactNode | null>>;
  readonly history: ReactNode;
  readonly historyCount?: number;
}

function tabForPanel(panel: BatchWorkbenchPanelKey): Exclude<WorkbenchTab, "history"> {
  switch (panel) {
    case "afternic_update":
    case "afternic_delist":
      return "afternic";
    case "sellerhub_create":
    case "sellerhub_price":
    case "sellerhub_delist":
      return "sellerhub";
    case "atom_create":
    case "atom_delist":
      return "atom";
    case "sedo_write":
      return "sedo";
  }
}

function defaultActionSelection(
  panels: Readonly<Record<BatchWorkbenchPanelKey, ReactNode | null>>,
): Readonly<Record<Exclude<WorkbenchTab, "history">, BatchWorkbenchPanelKey>> {
  return {
    afternic: panels.afternic_update !== null ? "afternic_update" : "afternic_delist",
    sellerhub: panels.sellerhub_create !== null
      ? "sellerhub_create"
      : panels.sellerhub_price !== null
        ? "sellerhub_price"
        : "sellerhub_delist",
    atom: panels.atom_create !== null ? "atom_create" : "atom_delist",
    sedo: "sedo_write",
  };
}

/**
 * Single-focus batch operations workbench: switches cleanly across connected providers,
 * action types, and task history without stacking all full forms vertically.
 */
export function BatchWorkbench({ locale, prefill, panels, history, historyCount }: BatchWorkbenchProps) {
  const copy = getPresentationCopy(locale, "batchOperation");
  const tabs: TabItem[] = [];
  if (panels.afternic_update !== null || panels.afternic_delist !== null) {
    tabs.push({ key: "afternic", label: copy.workbenchTabAfternic });
  }
  if (panels.sellerhub_create !== null || panels.sellerhub_price !== null || panels.sellerhub_delist !== null) {
    tabs.push({ key: "sellerhub", label: copy.workbenchTabSellerHub });
  }
  if (panels.atom_create !== null || panels.atom_delist !== null) {
    tabs.push({ key: "atom", label: copy.workbenchTabAtom });
  }
  if (panels.sedo_write !== null) {
    tabs.push({ key: "sedo", label: copy.workbenchTabSedo });
  }
  tabs.push({
    key: "history",
    label: copy.workbenchTabHistory,
    ...(historyCount === undefined ? {} : { count: historyCount }),
  });

  const initialTab: WorkbenchTab = prefill !== null
    ? tabForPanel(prefill.panel)
    : (tabs[0]?.key as WorkbenchTab | undefined) ?? "history";
  const [tab, setTab] = useState<WorkbenchTab>(initialTab);
  const [selectedAction, setSelectedAction] = useState(() => {
    const defaults = defaultActionSelection(panels);
    return prefill === null
      ? defaults
      : { ...defaults, [tabForPanel(prefill.panel)]: prefill.panel };
  });

  useEffect(() => {
    if (prefill === null) return;
    const targetTab = tabForPanel(prefill.panel);
    setTab(targetTab);
    setSelectedAction((current) => ({ ...current, [targetTab]: prefill.panel }));
  }, [prefill?.seq, prefill?.panel]);

  const activeTab: WorkbenchTab = tabs.some((item) => item.key === tab)
    ? tab
    : (tabs[0]?.key as WorkbenchTab | undefined) ?? "history";

  const subActions = ((): readonly SegmentedControlItem<BatchWorkbenchPanelKey>[] => {
    if (activeTab === "afternic") {
      const items: SegmentedControlItem<BatchWorkbenchPanelKey>[] = [];
      if (panels.afternic_update !== null) items.push({ value: "afternic_update", label: copy.workbenchActionWrite });
      if (panels.afternic_delist !== null) items.push({ value: "afternic_delist", label: copy.workbenchActionDelist });
      return items;
    }
    if (activeTab === "sellerhub") {
      const items: SegmentedControlItem<BatchWorkbenchPanelKey>[] = [];
      if (panels.sellerhub_create !== null) items.push({ value: "sellerhub_create", label: copy.workbenchActionCreate });
      if (panels.sellerhub_price !== null) items.push({ value: "sellerhub_price", label: copy.workbenchActionPrice });
      if (panels.sellerhub_delist !== null) items.push({ value: "sellerhub_delist", label: copy.workbenchActionDelist });
      return items;
    }
    if (activeTab === "atom") {
      const items: SegmentedControlItem<BatchWorkbenchPanelKey>[] = [];
      if (panels.atom_create !== null) items.push({ value: "atom_create", label: copy.workbenchActionCreate });
      if (panels.atom_delist !== null) items.push({ value: "atom_delist", label: copy.workbenchActionDelist });
      return items;
    }
    if (activeTab === "sedo" && panels.sedo_write !== null) {
      return [{ value: "sedo_write", label: copy.workbenchActionWrite }];
    }
    return [];
  })();

  const activePanelKey: BatchWorkbenchPanelKey | null = activeTab === "history"
    ? null
    : subActions.some((item) => item.value === selectedAction[activeTab])
      ? selectedAction[activeTab]
      : subActions[0]?.value ?? null;

  return (
    <section className="batch-workbench" aria-label={copy.workbenchLabel}>
      <div className="batch-workbench-head">
        <Tabs items={tabs} active={activeTab} onChange={(next) => setTab(next as WorkbenchTab)} />
      </div>
      {subActions.length > 1 && activePanelKey !== null && activeTab !== "history" ? (
        <div className="batch-workbench-subbar">
          <SegmentedControl
            label={copy.workbenchActionLabel}
            value={activePanelKey}
            items={subActions}
            onChange={(next) => setSelectedAction((current) => ({ ...current, [activeTab]: next }))}
          />
        </div>
      ) : null}
      {activeTab === "history" ? (
        <div className="batch-workbench-history">{history}</div>
      ) : (
        <div className="batch-workbench-body">
          {activePanelKey === null ? null : panels[activePanelKey]}
        </div>
      )}
    </section>
  );
}
