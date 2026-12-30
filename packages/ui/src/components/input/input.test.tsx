import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { Input } from "./input";

describe("Input", () => {
  it("renders a non-label wrapper when no label is given to avoid nested labels", () => {
    const html = renderToStaticMarkup(<Input />);
    expect(html).toMatch(/^<div class="gd-field">/u);
    expect(html).not.toContain("<label");
    expect(html).not.toContain("gd-field-hint");
    expect(html).toContain('class="gd-input-wrap gd-input-wrap--md"');
  });

  it("renders the uppercase field label inside a label element when provided", () => {
    const html = renderToStaticMarkup(<Input label="Domain" />);
    expect(html).toMatch(/^<label class="gd-field"><span class="gd-field-label">Domain<\/span>/u);
  });

  it("switches to the error border, wires aria-invalid/describedby/alert, and prefers error over hint", () => {
    const html = renderToStaticMarkup(
      <Input id="dom" error="Required" hint="Ignored while error is set" size="lg" />,
    );
    expect(html).toContain('class="gd-input-wrap gd-input-wrap--lg gd-input-wrap--error"');
    expect(html).toContain('aria-invalid="true"');
    expect(html).toContain('aria-describedby="dom-hint"');
    expect(html).toContain('<span id="dom-hint" class="gd-field-hint gd-field-hint--error" role="alert">Required</span>');
    expect(html).not.toContain("Ignored while error is set");
  });

  it("applies the mono modifier and forwards prefix/suffix/value/onChange to the native input", () => {
    const html = renderToStaticMarkup(
      <Input mono prefix="$" suffix="USD" value="42" onChange={vi.fn()} />,
    );
    expect(html).toContain('<span class="gd-input-affix">$</span>');
    expect(html).toContain('<span class="gd-input-affix">USD</span>');
    expect(html).toContain('class="gd-input gd-input--mono"');
    expect(html).toContain('value="42"');
  });
});
