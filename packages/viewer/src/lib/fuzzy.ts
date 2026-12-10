/** A subsequence match of `q` in `text` (case ignored): its score (higher better), or -1. Runs and a match at a word's start count more. */
export function fuzzyScore(text: string, q: string): number {
  if (!q) return 0;
  const t = text.toLowerCase();
  const query = q.toLowerCase();
  let score = 0;
  let at = -1;
  let run = 0;
  for (const ch of query) {
    const i = t.indexOf(ch, at + 1);
    if (i < 0) return -1;
    run = i === at + 1 ? run + 1 : 0;
    score += 1 + run * 2 + (i === 0 || /[/._\-\s]/.test(t[i - 1]!) || (text[i] !== t[i] && text[i - 1] === t[i - 1]) ? 3 : 0);
    at = i;
  }
  return Math.max(0.001, score - text.length * 0.01);
}

/** Where `q` matched in `text` (the same greedy subsequence as `fuzzyScore`), to bold those letters; none when it doesn't. */
export function fuzzyMatches(text: string, q: string): number[] {
  const t = text.toLowerCase();
  const out: number[] = [];
  let at = -1;
  for (const ch of q.toLowerCase()) {
    const i = t.indexOf(ch, at + 1);
    if (i < 0) return [];
    out.push(i);
    at = i;
  }
  return out;
}
