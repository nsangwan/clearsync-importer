import { describe, expect, it } from "vitest";
import { renderWorkbenchPage } from "../src/ui/workbench";

describe("mobile Catalog Diff table layout", () => {
  it("renders full-width table captions outside scroll wrappers and keeps table headers visible", () => {
    const html = renderWorkbenchPage();

    // Helper captions live outside the scrollable table wrappers so they never collapse into a narrow column.
    for (const id of ["diff-table-caption", "quarantine-table-caption", "variants-table-caption"]) {
      expect(html).toContain(`<p class="table-caption" id="${id}">`);
      expect(html).not.toContain(`<caption id="${id}">`);
      expect(html).toContain(`<div tabindex="0" role="region" aria-labelledby="${id}" class="table-wrapper">`);
      expect(html).toContain(`<table class="data-table" aria-labelledby="${id}">`);
    }

    // CSS keeps real table layout + visible thead headers + horizontal scroll on mobile.
    expect(html).toContain("display: table;");
    expect(html).toContain("caption-side: top;");
    expect(html).toContain("display: table-caption;");
    expect(html).toContain(".table-caption {");
    expect(html).not.toContain("table.data-table thead {\n        display: none;");
    expect(html).not.toContain('content: attr(data-col-label) ": ";');
  });
});
