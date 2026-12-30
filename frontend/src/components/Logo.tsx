/** LedgerBull mark: a bull's horns resting on an open ledger book. Original artwork. */
export function Logo({ size = 32 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 40 40" aria-hidden="true" focusable="false">
      <rect x="1" y="1" width="38" height="38" rx="10" fill="var(--lb-primary)" />
      {/* horns */}
      <path
        d="M9 13c1.5 4 4.5 6 8 6M31 13c-1.5 4-4.5 6-8 6"
        fill="none"
        stroke="var(--lb-accent)"
        strokeWidth="3"
        strokeLinecap="round"
      />
      {/* open ledger */}
      <path d="M10 22l10 3 10-3v8l-10 3-10-3z" fill="#fffdf9" />
      <path d="M20 25v8" stroke="var(--lb-primary)" strokeWidth="1.5" />
      {/* the double rule */}
      <path d="M13 27.5l5 1.5M13 30l5 1.5" stroke="var(--lb-accent)" strokeWidth="1.2" strokeLinecap="round" />
    </svg>
  );
}
