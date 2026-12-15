import { expect, it } from "vitest";
import { splitMessage, toTelegramHtml } from "./format";

it("converts simple markdown and escapes everything else", () => {
  expect(toTelegramHtml("## Hi\n- **BTC** < 5 & up\n[src](https://a.com/?a=1&b=2)")).toBe(
    '<b>Hi</b>\n• <b>BTC</b> &lt; 5 &amp; up\n<a href="https://a.com/?a=1&amp;b=2">src</a>',
  );
  expect(toTelegramHtml('<b>x</b> [a](javascript:1) [a](https://x.com/"onclick=1)')).not.toMatch(/<b>|javascript:1"|""/);
});

it("splits long text on line breaks without losing any", () => {
  const text = Array.from({ length: 50 }, (_, i) => `line ${i} ${"x".repeat(40)}`).join("\n");
  const parts = splitMessage(text, 200);
  expect(parts.every((p) => p.length <= 200)).toBe(true);
  expect(parts.join("\n")).toBe(text);
  expect(splitMessage("y".repeat(450), 200).map((p) => p.length)).toEqual([200, 200, 50]);
});
