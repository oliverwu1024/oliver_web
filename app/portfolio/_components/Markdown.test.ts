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

  it("renders italics and indented bullets, leaving stray asterisks alone", () => {
    expect(html("*note* and 2 * 3 * 4")).toContain("<em>note</em> and 2 * 3 * 4");
    const h = html("- **Risks:**\n  - debt\n- next");
    expect(h.match(/<ul/g)).toHaveLength(1);
    expect(h).toMatch(/<li class="ml-5[^"]*">debt/);
  });

  it("never emits raw HTML or script links", () => {
    const h = html("<img src=x onerror=alert(1)> [x](javascript:alert(1)) **<script>**");
    expect(h).not.toMatch(/<img|<script|href="javascript/);
  });
});
