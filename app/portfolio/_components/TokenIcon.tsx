/* eslint-disable @next/next/no-img-element */
export default function TokenIcon({ src, symbol }: { src?: string; symbol: string }) {
  if (src) {
    return (
      <img
        src={src}
        alt=""
        width={24}
        height={24}
        loading="lazy"
        referrerPolicy="no-referrer"
        className="w-6 h-6 rounded-full bg-surface-2 shrink-0"
      />
    );
  }
  return (
    <span
      aria-hidden
      className="w-6 h-6 rounded-full bg-surface-2 text-[10px] font-semibold flex items-center justify-center text-muted shrink-0"
    >
      {symbol.slice(0, 3)}
    </span>
  );
}
