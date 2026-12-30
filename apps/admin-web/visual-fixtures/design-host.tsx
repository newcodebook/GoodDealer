import { supportedLocales, type Locale } from "@gooddealer/i18n/admin-console";
import { Badge, SegmentedControl } from "@gooddealer/ui";
import { useEffect, useMemo, useState } from "react";

import { designScreens } from "./design-screens";
import { screenGroups } from "./screen-registry";

export function parseDesignHash(hash: string): readonly string[] {
  try {
    return decodeURIComponent(hash.slice(1)).split("/");
  } catch {
    return [];
  }
}

/** Design-review host: all 12 Admin Web screens rendered from typed mock data, outside production. */
export function DesignHost({ initialScreenId }: { readonly initialScreenId?: string }) {
  const screens = useMemo(() => designScreens(), []);
  const fromHash = typeof location === "undefined" ? [] : parseDesignHash(location.hash);
  const [activeId, setActiveId] = useState(
    initialScreenId ?? (screens.some((screen) => screen.id === fromHash[0]) ? fromHash[0] ?? "" : screens[0]?.id ?? ""),
  );
  const [variants, setVariants] = useState<Readonly<Record<string, string>>>(
    fromHash[1] === undefined || fromHash[1] === "" || fromHash[0] === undefined ? {} : { [fromHash[0]]: fromHash[1] },
  );
  const [locale, setLocale] = useState<Locale>("zh-CN");
  const [maintenance, setMaintenance] = useState(false);

  const active = screens.find((screen) => screen.id === activeId);
  const variant = active === undefined ? "" : variants[active.id] ?? active.variants?.[0]?.id ?? "";

  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const handleHashChange = () => {
      const next = parseDesignHash(window.location.hash);
      const nextId = next[0];
      if (nextId !== undefined && screens.some((screen) => screen.id === nextId)) {
        setActiveId(nextId);
        if (next[1] !== undefined && next[1] !== "") {
          setVariants((current) => ({ ...current, [nextId]: next[1]! }));
        }
      }
    };
    window.addEventListener("hashchange", handleHashChange);
    return () => window.removeEventListener("hashchange", handleHashChange);
  }, [screens]);

  useEffect(() => {
    if (typeof history !== "undefined") {
      history.replaceState(null, "", `#${activeId}${variant === "" ? "" : `/${variant}`}`);
    }
  }, [activeId, variant]);

  const navigate = (screenId: string) => {
    if (screens.some((screen) => screen.id === screenId)) setActiveId(screenId);
  };

  return (
    <div className="design-host">
      <aside className="design-host-nav" aria-label="设计宿主界面目录">
        <header>
          <span className="design-host-eyebrow">MOCK DATA · NOT PRODUCTION</span>
          <h1 className="gd-t-section">GoodDealer Admin 设计宿主</h1>
        </header>
        <nav>
          {screenGroups.map((group) => (
            <section key={group}>
              <h2 className="gd-t-label">{group}</h2>
              {screens.filter((screen) => screen.group === group).map((screen) => (
                <button
                  key={screen.id}
                  type="button"
                  aria-current={screen.id === activeId ? "page" : undefined}
                  onClick={() => setActiveId(screen.id)}
                >
                  <span>{screen.title}</span>
                  <span className="design-host-tags">
                    <Badge tone={screen.backing === "boundary" ? "sync" : "neutral"}>
                      {screen.backing === "boundary" ? "BOUNDARY" : "MOCK"}
                    </Badge>
                    {screen.status === "planned" ? <Badge tone="warning">PLANNED</Badge> : null}
                  </span>
                </button>
              ))}
            </section>
          ))}
        </nav>
      </aside>
      <div className="design-host-main" role="region" aria-label={active?.title}>
        <div className="design-host-variants">
          {active?.variants === undefined ? null : (
            <>
              <span className="gd-t-label">状态</span>
              <SegmentedControl
                label="界面状态"
                value={variant}
                items={active.variants.map((item) => ({ value: item.id, label: item.label }))}
                onChange={(value) => setVariants((current) => ({ ...current, [active.id]: value }))}
              />
            </>
          )}
          <span className="gd-t-label design-host-locale">语言</span>
          <SegmentedControl
            label="语言"
            value={locale}
            items={supportedLocales.map((value) => ({ value, label: value }))}
            onChange={(value) => setLocale(value as Locale)}
          />
        </div>
        <div className="design-host-stage">
          {active?.render === undefined ? (
            <p className="gd-t-body-2 design-host-pending">{active?.title} 尚未设计。</p>
          ) : (
            <div key={`${active.id}:${variant}:${locale}`} className="design-host-screen">
              {active.render({ variant, locale, navigate, maintenance, onMaintenanceChange: setMaintenance })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
