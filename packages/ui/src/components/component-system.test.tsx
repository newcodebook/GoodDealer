import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import {
  AlertTriangleIcon, AppShell, Banner, BatchBar, Button, Callout, CommandMenu,
  ComparisonValueCard, DiffValue, Dialog, EditableCell, EyeIcon, Input, KeyValueList, KeyValueRow,
  KpiStat, MetricStrip, Money, NavigationRail, Pagination, Panel, ProgressBar,
  SegmentedControl, StatusDot, Stepper, Table, Tag, Toolbar, Tooltip,
  getPageWindow, getVisibleColumns,
} from "../index";

describe("desktop component system root API", () => {
  it("renders every standard visual primitive through the package root", () => {
    const html = renderToStaticMarkup(<div>
      <Dialog open title="Review" footer={<Button>Confirm</Button>}><p>Body</p></Dialog>
      <Tooltip label="Hint"><Button>Focus</Button></Tooltip>
      <DiffValue oldValue="1" newValue="2"/><Money amount={12.5}/><ProgressBar value={40}/>
      <StatusDot kind="active" label="Active"/><Tag>alpha</Tag><KpiStat label="Value" value={10} currency="USD"/>
      <Panel title="Panel"><Toolbar left="Left" right="Right"/></Panel><BatchBar count={2}>Actions</BatchBar>
      <Pagination page={2} total={80}/><Banner tone="warning" title="Notice">Body</Banner><Callout>Callout</Callout>
    </div>);
    expect(html).toContain('role="dialog"');
    expect(html).toContain("gd-progress");
    expect(html).toContain("gd-panel");
    expect(html).toContain('type="button"');
  });

  it("shows the in-flight cue on a busy pager only", () => {
    expect(renderToStaticMarkup(<Pagination page={1} total={80} busy />)).toContain("gd-pager-busy");
    expect(renderToStaticMarkup(<Pagination page={1} total={80} />)).not.toContain("gd-pager-busy");
    expect(renderToStaticMarkup(<Pagination page={1} total={80} busy note="Note" />)).toMatch(/gd-pager-busy.*Note/su);
  });

  it("renders the demonstrated generic primitives through the package root", () => {
    const html = renderToStaticMarkup(<AppShell navigation={<NavigationRail sections={[{ key: "main", items: [{ key: "one", label: "One", textLabel: "One", icon: <AlertTriangleIcon/> }] }]} />}>
      <EditableCell value="10" onCommit={vi.fn()}/><MetricStrip metrics={[{ label: "Total", value: "10" }]}/>
      <SegmentedControl value="one" onChange={vi.fn()} label="Mode" items={[{ value: "one", label: "One" }]}/>
      <Stepper activeIndex={0} items={[{ key: "one", label: "One" }]}/>
      <ComparisonValueCard label="Base" value="1"/><KeyValueList><KeyValueRow label="Key" value="Value"/></KeyValueList>
      <CommandMenu open items={[{ key: "one", label: "One", textValue: "One" }]}/>
    </AppShell>);
    expect(html).toContain("gd-appshell");
    expect(html).toContain('role="radiogroup"');
    expect(html).toContain("gd-comparison");
    expect(html).toContain("gd-command");
    expect(html).toContain('role="combobox"');
    expect(html).toContain('aria-expanded="true"');
  });

  it("draws a Table's own frame unless it is borderless", () => {
    const table = (borderless?: boolean) => renderToStaticMarkup(<Table columns={[{ key: "name", label: "Name" }]} rows={[]} {...(borderless === undefined ? {} : { borderless })} />);
    expect(table()).toContain('class="gd-table-shell"');
    expect(table(true)).toContain('class="gd-table-shell gd-table-shell--borderless"');
  });

  it("makes clickable Table rows keyboard-focusable without altering passive tables", () => {
    const columns = [{ key: "name", label: "Name" }];
    const rows = [{ id: "1", name: "example.com" }];
    const passive = renderToStaticMarkup(<Table columns={columns} rows={rows} />);
    const clickable = renderToStaticMarkup(<Table columns={columns} rows={rows} onRowClick={vi.fn()} />);
    expect(passive).not.toContain('tabindex="0"');
    expect(clickable).toMatch(/gd-row--clickable" tabindex="0"/u);
    const selectableHtml = renderToStaticMarkup(
      <Table columns={columns} rows={rows} selectable selected={["1"]} selectRowLabel={(row) => `Select ${row.name}`} />,
    );
    expect(selectableHtml).toContain('scope="col"');
    expect(selectableHtml).toContain('aria-selected="true"');
    expect(selectableHtml).toContain('aria-label="Select example.com"');

    const groupedMenu = renderToStaticMarkup(
      <CommandMenu
        open
        items={[
          { key: "a1", label: "Alpha", textValue: "Alpha", group: "Group A" },
          { key: "b1", label: "Beta", textValue: "Beta", group: "Group B" },
          { key: "a2", label: "Another Alpha", textValue: "Another Alpha", group: "Group A" },
        ]}
      />,
    );
    expect(groupedMenu).toContain('aria-autocomplete="list"');
    expect(groupedMenu).toContain('role="group"');
    expect(groupedMenu).toContain('tabindex="-1"');

    const panelWithHeading = renderToStaticMarkup(<Panel title={<h3>Section</h3>}>Body</Panel>);
    expect(panelWithHeading).toContain('<div class="gd-panel-title"><h3>Section</h3></div>');

    const minMoney = renderToStaticMarkup(<Money amount={12.5} showCurrency />);
    expect(minMoney).toContain("font-size:11px");
  });
});

describe("MetricStrip wrapping", () => {
  it("wraps only when a surface opts in", () => {
    const metrics = [{ label: "Total", value: "10" }, { label: "Paid", value: "2027/10/24" }];
    expect(renderToStaticMarkup(<MetricStrip metrics={metrics}/>)).toContain('class="gd-metricstrip"');
    expect(renderToStaticMarkup(<MetricStrip wrap metrics={metrics}/>)).toContain('class="gd-metricstrip gd-metricstrip--wrap"');
  });
});

describe("Table responsive and virtualization seams", () => {
  const columns = [
    { key: "name", label: "Name", priority: "essential" as const },
    { key: "status", label: "Status", priority: "secondary" as const },
    { key: "note", label: "Note", priority: "supplementary" as const },
  ];
  const rows = Array.from({ length: 10 }, (_, id) => ({ id, name: `Row ${id}`, status: "ok", note: "note" }));

  it("drops columns by the table's own measured-width contract", () => {
    expect(getVisibleColumns(columns, 500).map((column) => column.key)).toEqual(["name"]);
    expect(getVisibleColumns(columns, 700).map((column) => column.key)).toEqual(["name", "status"]);
    expect(getVisibleColumns(columns, 1000)).toHaveLength(3);
  });

  it("renders only the requested virtual row window and reserves spacer height", () => {
    const html = renderToStaticMarkup(<Table columns={columns} rows={rows} forceWidth={500} virtualWindow={{ startIndex: 4, endIndex: 7, beforeHeight: 160, afterHeight: 120 }}/>)
    expect(html).toContain("Row 4");
    expect(html).toContain("Row 6");
    expect(html).not.toContain("Row 3");
    expect(html).not.toContain(">Status<");
    expect(html).toContain("160px");
  });
});

describe("generic calculations and safe button semantics", () => {
  it("windows long page sets without losing boundary pages", () => expect(getPageWindow(6, 12)).toEqual([1, 2, "gap", 5, 6, 7, "gap", 11, 12]));
  it("defaults general action buttons to type=button but preserves explicit submit", () => {
    expect(Button({ children: "Action" }).props.type).toBe("button");
    expect(Button({ type: "submit", children: "Submit" }).props.type).toBe("submit");
  });

  it("supports right-docked Dialog sheets with SVG close icon, compact Callout, and Input endAction", () => {
    const sheet = renderToStaticMarkup(
      <Dialog open placement="right" onClose={vi.fn()} closeLabel="Close sheet" title="Inspector">
        <Callout tone="warning" compact>Notice</Callout>
      </Dialog>,
    );
    expect(sheet).toContain("gd-dialog-scrim--right");
    expect(sheet).toContain("gd-dialog--sheet");
    expect(sheet).toContain("gd-callout--compact");
    expect(sheet).toContain("<svg");
    expect(sheet).not.toContain("✕");

    const inputHtml = renderToStaticMarkup(
      <Input
        id="pw-field"
        label="Password"
        type="password"
        endAction={<button type="button" aria-label="Show password"><EyeIcon size={14} /></button>}
      />,
    );
    expect(inputHtml).toMatch(/^<div class="gd-field"><label class="gd-field-label" for="pw-field">Password<\/label>/u);
    expect(inputHtml).toContain("gd-input-action");

    for (const idProp of [{}, { id: "" }] as const) {
      const autoHtml = renderToStaticMarkup(
        <Input
          {...idProp}
          label="Password"
          type="password"
          hint="12+ chars"
          endAction={<button type="button" aria-label="Show password"><EyeIcon size={14} /></button>}
        />,
      );
      const labelMatch = autoHtml.match(/^<div class="gd-field"><label class="gd-field-label" for="([^"]+)">Password<\/label>/u);
      expect(labelMatch, JSON.stringify(idProp)).not.toBeNull();
      const generatedId = labelMatch![1]!;
      expect(generatedId.length).toBeGreaterThan(0);
      const inputTag = autoHtml.match(/<input\b[^>]*>/u)?.[0] ?? "";
      expect(inputTag).toContain('class="gd-input"');
      expect(inputTag).toContain('type="password"');
      expect(inputTag).toContain(`id="${generatedId}"`);
      expect(inputTag).toContain(`aria-describedby="${generatedId}-hint"`);
      expect(autoHtml).toContain(`<span id="${generatedId}-hint" class="gd-field-hint">12+ chars</span>`);
      expect(autoHtml).not.toMatch(/<label[^>]*>(?:(?!<\/label>).)*<button/su);
    }
  });
});
