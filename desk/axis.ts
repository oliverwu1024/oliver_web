/** Which amounts to mark beside a chart, and how to write them. Pure. */

const MOST_LINES = 5;
/** The least a chart covers, as a share of the amounts, so a quiet day doesn't look like a crash. */
const LEAST_SPAN = 0.02;

export interface Axis {
  lo: number;
  hi: number;
  ticks: { v: number; text: string }[];
}

/** Evenly spaced round amounts (steps of 1, 2 or 5 times a power of ten) around all the values. */
export function axisFor(values: number[], currency: string): Axis {
  let min = Math.min(...values);
  let max = Math.max(...values);
  const least = Math.max(Math.abs(min), Math.abs(max)) * LEAST_SPAN || 1;
  if (max - min < least) {
    const middle = (min + max) / 2;
    const floor = min >= 0 ? 0 : -Infinity; // widening never invents amounts below zero
    min = Math.max(floor, middle - least / 2);
    max = min + least;
  }
  // Whole numbers of steps, so 0.1 + 0.2 never shows up in a label.
  const tidy = (v: number) => Number(v.toPrecision(12));
  let power = Math.floor(Math.log10((max - min) / MOST_LINES));
  for (; ; power++) {
    for (const n of [1, 2, 5]) {
      const step = tidy(n * 10 ** power);
      const from = Math.floor(tidy(min / step));
      const to = Math.ceil(tidy(max / step));
      if (to - from >= MOST_LINES) continue;
      const amounts = Array.from({ length: to - from + 1 }, (_, i) => tidy((from + i) * step));
      const write = writer(amounts, step, currency);
      return { lo: amounts[0], hi: amounts[amounts.length - 1], ticks: amounts.map((v) => ({ v, text: write(v) })) };
    }
  }
}

/** Short labels like $96K, with just enough decimals that no two steps look the same. */
function writer(amounts: number[], step: number, currency: string): (v: number) => string {
  const largest = Math.max(...amounts.map(Math.abs));
  const [unit, letter] = largest >= 1e6 ? [1e6, "M"] : largest >= 1e4 ? [1e3, "K"] : [1, ""];
  const needed = Math.max(0, -Math.floor(Math.log10(step / unit) + 1e-9));
  const digits = unit === 1 && needed > 0 ? Math.max(2, needed) : needed;
  const f = new Intl.NumberFormat("en-US", { style: "currency", currency, minimumFractionDigits: digits, maximumFractionDigits: digits });
  return (v) => (v === 0 ? f.format(0).replace(/\.0+$/, "") : `${f.format(v / unit).replace("-", "−")}${letter}`);
}
