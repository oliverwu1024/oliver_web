import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import Markdown from "./Markdown";

const html = (text: string) => renderToStaticMarkup(createElement(Markdown, { text }));

describe("Markdown", () => {
  it("renders headings, lists, bold and links", () => {
    const h = html("## Hi\n- **BTC** up\n- [src](https://a.com/x)\n\n1. one");
    expect(h).toContain("<h3");
    expect(h).toContain("<strong>BTC</strong>");
    expect(h).toContain('href="https://a.com/x"');
    expect(h).toMatch(/<ul.*<ol/);
  });

  it("never emits raw HTML or script links", () => {
    const h = html("<img src=x onerror=alert(1)> [x](javascript:alert(1)) **<script>**");
    expect(h).not.toMatch(/<img|<script|href="javascript/);
  });
});
