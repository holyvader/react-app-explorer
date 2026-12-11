/*
 * A layered tree layout (top to bottom) for a small diagram of loose cards: what uses something sits
 * above it (a renderer above what it renders, a caller above what it calls, a user above its type).
 * Levels by the longest way down from the top (cycles broken where a walk meets itself), each level
 * ordered by where what it hangs under sits (a few sweeps down and up), wide levels wrapped. Cards
 * that relate to nothing go in rows at the bottom. Used by the Show all changes diagram, where the
 * main diagram's square layout read as a tangle. Pure: tested in test/layeredTree.test.ts.
 */

export interface TreeBox {
  id: string;
  width: number;
  height: number;
}

export interface TreeLink {
  source: string;
  target: string;
}

export interface TreeLayoutOptions {
  /** Room between cards side by side. */
  gapX?: number;
  /** Room between levels. */
  gapY?: number;
  /** Most cards in one row before a level wraps. */
  maxPerRow?: number;
}

/** Top-left corner of each card. */
export function layeredTree(boxes: readonly TreeBox[], links: readonly TreeLink[], opts: TreeLayoutOptions = {}): Map<string, { x: number; y: number }> {
  const gapX = opts.gapX ?? 32;
  const gapY = opts.gapY ?? 72;
  const maxPerRow = opts.maxPerRow ?? 6;
  const ids = new Set(boxes.map((b) => b.id));
  const box = new Map(boxes.map((b) => [b.id, b]));
  // one link per pair, no self links
  const down = new Map<string, string[]>();
  const up = new Map<string, string[]>();
  const seen = new Set<string>();
  for (const l of links) {
    if (l.source === l.target || !ids.has(l.source) || !ids.has(l.target)) continue;
    const k = `${l.source}\u0000${l.target}`;
    if (seen.has(k)) continue;
    seen.add(k);
    down.set(l.source, [...(down.get(l.source) ?? []), l.target]);
    up.set(l.target, [...(up.get(l.target) ?? []), l.source]);
  }
  const linked = boxes.filter((b) => down.has(b.id) || up.has(b.id)).map((b) => b.id);
  const loose = boxes.filter((b) => !down.has(b.id) && !up.has(b.id)).map((b) => b.id);

  // break cycles: a link back to something on the current walk is left out of the levels
  const kept = new Map<string, string[]>();
  const state = new Map<string, 1 | 2>();
  const walk = (id: string) => {
    state.set(id, 1);
    for (const t of down.get(id) ?? []) {
      if (state.get(t) === 1) continue;
      kept.set(id, [...(kept.get(id) ?? []), t]);
      if (!state.has(t)) walk(t);
    }
    state.set(id, 2);
  };
  const tops = linked.filter((id) => !up.has(id));
  for (const id of [...tops, ...linked]) if (!state.has(id)) walk(id);

  // levels: the longest way down from a top
  const level = new Map<string, number>();
  const keptUp = new Map<string, string[]>();
  for (const [s, ts] of kept) for (const t of ts) keptUp.set(t, [...(keptUp.get(t) ?? []), s]);
  const levelOf = (id: string, guard = new Set<string>()): number => {
    const known = level.get(id);
    if (known !== undefined) return known;
    if (guard.has(id)) return 0;
    guard.add(id);
    const l = Math.max(-1, ...(keptUp.get(id) ?? []).map((p) => levelOf(p, guard))) + 1;
    level.set(id, l);
    return l;
  };
  for (const id of linked) levelOf(id);
  const levels: string[][] = [];
  for (const id of linked) (levels[level.get(id)!] ??= []).push(id);

  // order inside each level by the average place of its neighbours in the level above, then below
  const pos = new Map<string, number>();
  const index = () => levels.forEach((row) => row.forEach((id, i) => pos.set(id, i)));
  index();
  const avg = (xs: string[] | undefined, own: number) => {
    const ps = (xs ?? []).map((x) => pos.get(x)).filter((p): p is number => p !== undefined);
    return ps.length ? ps.reduce((a, b) => a + b, 0) / ps.length : own;
  };
  for (let sweep = 0; sweep < 4; sweep++) {
    for (let l = 1; l < levels.length; l++) {
      const row = levels[l]!;
      levels[l] = [...row].sort((a, b) => avg(keptUp.get(a), pos.get(a)!) - avg(keptUp.get(b), pos.get(b)!));
      index();
    }
    for (let l = levels.length - 2; l >= 0; l--) {
      const row = levels[l]!;
      levels[l] = [...row].sort((a, b) => avg(kept.get(a), pos.get(a)!) - avg(kept.get(b), pos.get(b)!));
      index();
    }
  }

  // rows: a level wraps past maxPerRow; loose cards in rows at the end
  const rows: string[][] = [];
  for (const row of levels) for (let i = 0; i < (row?.length ?? 0); i += maxPerRow) rows.push(row!.slice(i, i + maxPerRow));
  const looseRows: string[][] = [];
  for (let i = 0; i < loose.length; i += maxPerRow) looseRows.push(loose.slice(i, i + maxPerRow));

  const out = new Map<string, { x: number; y: number }>();
  const widthOf = (row: string[]) => row.reduce((w, id) => w + box.get(id)!.width, 0) + gapX * Math.max(0, row.length - 1);
  const widest = Math.max(0, ...[...rows, ...looseRows].map(widthOf));
  let y = 0;
  const place = (row: string[], gap: number) => {
    let x = (widest - widthOf(row)) / 2;
    const h = Math.max(...row.map((id) => box.get(id)!.height));
    for (const id of row) {
      out.set(id, { x, y });
      x += box.get(id)!.width + gapX;
    }
    y += h + gap;
  };
  for (const row of rows) place(row, gapY);
  if (looseRows.length && rows.length) y += gapY / 2;
  for (const row of looseRows) place(row, gapX);
  return out;
}
