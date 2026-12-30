/** Signature status indicator: five order-book depth bars that breathe while "live". */
export function DepthMeter({ label = "Live" }: { label?: string }) {
  return (
    <span className="badge badge-up" role="status">
      <span className="depth" aria-hidden="true">
        <span />
        <span />
        <span />
        <span />
        <span />
      </span>
      {label}
    </span>
  );
}
