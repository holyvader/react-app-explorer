/**
 * The Explorer mark: lines of code whose ends draw < and >, cut by a slash: the code on the left
 * (`currentColor`, the foreground by default), what the app shows of it on the right, in amber
 * (the theme's "changed" colour). Drawn on the app icon's 1024 grid: the mark alone is its middle
 * 580 (edge to edge); `tile` puts it on the app-icon tile, as in the desktop icon.
 */
export function BrandMark({ size = 22, title = "Explorer", tile = false, color }: { size?: number; title?: string; tile?: boolean; color?: string }) {
  const left = "currentColor";
  const right = "var(--chakra-colors-diff-changed-solid, #E8B84E)";
  return (
    <svg
      width={size}
      height={size}
      viewBox={tile ? "100 100 824 824" : "222 222 580 580"}
      role="img"
      aria-label={title}
      style={{ display: "block", flexShrink: 0, color: color ?? "var(--chakra-colors-fg)" }}
    >
      {tile && <rect x="101.5" y="101.5" width="821" height="821" rx="184.5" fill="var(--chakra-colors-bg-muted)" stroke="var(--chakra-colors-border-emphasized)" strokeWidth={3} />}
      <rect x="396" y="264" width="154" height="44" rx="22" fill={left} />
      <rect x="594" y="264" width="44" height="44" rx="22" fill={right} />
      <rect x="323" y="377" width="197" height="44" rx="22" fill={left} />
      <rect x="564" y="377" width="137" height="44" rx="22" fill={right} />
      <rect x="250" y="490" width="240" height="44" rx="22" fill={left} />
      <rect x="534" y="490" width="240" height="44" rx="22" fill={right} />
      <rect x="323" y="603" width="137" height="44" rx="22" fill={left} />
      <rect x="504" y="603" width="197" height="44" rx="22" fill={right} />
      <rect x="396" y="716" width="44" height="44" rx="22" fill={left} />
      <rect x="474" y="716" width="154" height="44" rx="22" fill={right} />
    </svg>
  );
}
