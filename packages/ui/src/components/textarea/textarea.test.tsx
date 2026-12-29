import { describe, expect, it } from "vitest";

import { Textarea } from "./textarea";

describe("Textarea", () => {
  it("renders a bare gd-textarea when no label, hint, or error is given", () => {
    const el = Textarea({ mono: true, placeholder: "example.com" });
    expect(el.type).toBe("textarea");
    expect(el.props.className).toBe("gd-textarea gd-textarea--mono");
    expect(el.props.placeholder).toBe("example.com");
  });

  it("wraps labeled textareas in label.gd-field with error ARIA and priority over hint", () => {
    const el = Textarea({ id: "domains", label: "Domains", hint: "One per line", error: "Invalid domain" });
    expect(el.type).toBe("label");
    expect(el.props.className).toBe("gd-field");
    const [labelEl, areaEl, hintEl] = el.props.children as [any, any, any];
    expect(labelEl.props.children).toBe("Domains");
    expect(areaEl.props.className).toBe("gd-textarea gd-textarea--error");
    expect(areaEl.props["aria-invalid"]).toBe(true);
    expect(areaEl.props["aria-describedby"]).toBe("domains-hint");
    expect(hintEl.props.className).toBe("gd-field-hint gd-field-hint--error");
    expect(hintEl.props.role).toBe("alert");
    expect(hintEl.props.children).toBe("Invalid domain");
  });

  it("uses div.gd-field when error or hint is given without label", () => {
    const el = Textarea({ id: "domains", error: "Invalid domain" });
    expect(el.type).toBe("div");
    expect(el.props.className).toBe("gd-field");
  });
});
