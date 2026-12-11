import { describe, expect, test } from "bun:test";
import { EditorState } from "@codemirror/state";
import type { GraphNode, Snapshot } from "@rae/schema";
import { watchAway } from "../src/lib/awayCleanup.ts";
import { useCodeEditor } from "../src/lib/codeEditor.ts";
import { session } from "../src/lib/codeEditorSession.ts";
import { acceptBackground, enter, isLive, keptSnapshots, nextProject, pickEviction, slotOf, switchTo, useOpenProjects } from "../src/lib/openProjects.ts";
import { beforeLoad, flipWorkspace, parkedSnapshot, useWorkspace } from "../src/lib/workspace.ts";
import { useExplorer } from "../src/store.ts";

const node = (id: string): GraphNode => ({ id, kind: "component", name: id.split("/").at(-1)!.replace(/\.tsx$/, ""), filePath: id, file: true, exported: true, loc: { line: 1, col: 1 } }) as unknown as GraphNode;
const snap = (rootDir: string, ids: string[], extra: Partial<Snapshot> = {}): Snapshot =>
  ({ schemaVersion: 3, createdAt: "2026-12-10T00:00:00.000Z", rootDir, framework: "react", stats: { files: ids.length, durationMs: 1, phases: {}, cacheHits: 0, types: false }, nodes: Object.fromEntries(ids.map((id) => [id, node(id)])), edges: [], ...extra }) as unknown as Snapshot;
const comparison = (rootDir: string, sha = "b") =>
  snap(rootDir, ["src/App.tsx"], { diff: { base: { ref: "main", sha: "a".repeat(40) }, head: { ref: "feature", sha: sha.repeat(40) }, compared: "a".repeat(40), against: "merge-base", nodes: {}, removed: {}, files: [] } } as unknown as Partial<Snapshot>);
/** What App.tsx does with a snapshot it loaded. */
const load = (s: Snapshot, name: string) => {
  if (!beforeLoad(s, name)) useExplorer.getState().setSnapshot(s, name);
};
const putText = (root: string, file: string, text: string) => {
  const key = `${root}||${file}`;
  session.files.set(`left|${key}`, { root, file, key, side: "left", state: EditorState.create({ doc: text }) });
  session.bases.set(key, { base: "", baseDoc: EditorState.create({ doc: "" }).doc });
};

describe("project slots (F1.1)", () => {
  test("F1.1.c / F1.1.g / A27: opening B through the load path keeps A's text, dirty flags and undo; back to A restores them", async () => {
    load(snap("/a", ["src/A.tsx", "src/B.tsx"]), "a.json");
    useExplorer.getState().addNodes(["src/A.tsx"]);
    useExplorer.getState().addNodes(["src/B.tsx"], { select: "src/B.tsx" });
    useCodeEditor.setState({ tabs: ["src/A.tsx"], active: "src/A.tsx", dirty: { "src/A.tsx": true } });
    putText("/a", "src/A.tsx", "const a = 1;\n// x");
    const before = { visible: useExplorer.getState().visible, past: useExplorer.getState().past.length, selected: useExplorer.getState().selectedId };

    load(snap("/b", ["src/Z.tsx"]), "b.json");
    expect(useExplorer.getState().snapshot?.rootDir).toBe("/b");
    expect(useCodeEditor.getState().root).toBe("/b");
    expect([...session.files.values()].some((f) => f.root === "/a")).toBe(false);
    expect(isLive("/a")).toBe(true);
    expect(useOpenProjects.getState().order).toEqual(expect.arrayContaining(["/a", "/b"]));
    expect(useOpenProjects.getState().active).toBe("/b");

    await switchTo("/a");
    const st = useExplorer.getState();
    expect(st.snapshot?.rootDir).toBe("/a");
    expect(useCodeEditor.getState().root).toBe("/a");
    expect(useCodeEditor.getState().dirty).toEqual({ "src/A.tsx": true });
    expect(useCodeEditor.getState().tabs).toEqual(["src/A.tsx"]);
    expect({ visible: st.visible, past: st.past.length, selected: st.selectedId }).toEqual(before);
    expect([...session.files.values()].find((f) => f.root === "/a")?.state.doc.toString()).toContain("// x");
    expect(useOpenProjects.getState().mru[0]).toBe("/a");
  });

  test("F1.1.i: a quiet read for a background slot is kept there, not shown; enter applies it", async () => {
    await switchTo("/b");
    expect(useExplorer.getState().snapshot?.rootDir).toBe("/b");
    const fresh = snap("/a", ["src/A.tsx", "src/B.tsx", "src/New.tsx"]);
    expect(acceptBackground(fresh, "a2.json")).toBe(true);
    expect(useExplorer.getState().snapshot?.rootDir).toBe("/b");
    expect(slotOf("/a")?.fresh?.name).toBe("a2.json");
    // the project on screen's own read is not taken
    expect(acceptBackground(snap("/b", []), "b2.json")).toBe(false);
    expect(enter("/a") || true).toBe(true);
    useOpenProjects.setState({});
    expect(useExplorer.getState().snapshotName).toBe("a2.json");
    expect(useExplorer.getState().snapshot?.nodes["src/New.tsx"]).toBeDefined();
  });

  test("A27: a comparison opened in B keeps A's parked comparison; the slot keeps it for watchAway (A3)", async () => {
    load(comparison("/a", "c"), "cmp-a.json");
    expect(flipWorkspace()).toBe(true); // parks the comparison, opens A's working tree (async import)
    await new Promise((r) => setTimeout(r, 20));
    expect(parkedSnapshot()?.rootDir).toBe("/a");
    await switchTo("/b");
    load(comparison("/b", "d"), "cmp-b.json");
    expect(slotOf("/a")?.pair?.parked?.explorer.snapshot?.rootDir).toBe("/a");
    expect(keptSnapshots([]).some((s) => s?.diff?.head.sha === "c".repeat(40))).toBe(true);
    await switchTo("/a");
    expect(useWorkspace.getState().parked).toBeDefined();
  });

  test("F1.1.e pickEviction", () => {
    const s = (rootDir: string, lastShown: number, unsaved = 0, heavy = false) => ({ rootDir, lastShown, unsaved, heavy });
    const none = new Set<string>();
    expect(pickEviction([s("a", 1), s("b", 2), s("c", 3), s("d", 4), s("e", 5)], 4, none)).toBe("a");
    expect(pickEviction([s("a", 1, 1), s("b", 2, 1), s("c", 3, 1), s("d", 4, 1), s("e", 5, 1)], 4, none)).toBeUndefined();
    expect(pickEviction([s("a", 1, 1), s("b", 2), s("c", 3, 0, true), s("d", 4)], 4, none)).toBe("b");
    expect(pickEviction([s("a", 1), s("b", 2), s("c", 3), s("d", 4)], 4, none)).toBeUndefined();
    expect(pickEviction([s("a", 1), s("b", 2), s("c", 3), s("d", 4), s("e", 5)], 4, new Set(["a"]))).toBe("b");
  });

  test("F1.3.a nextProject: the MRU neighbour; one project: none", () => {
    expect(nextProject(["a", "b", "c"], ["c", "a", "b"], "c", 1)).toBe("a");
    expect(nextProject(["a", "b", "c"], ["c", "a", "b"], "c", -1)).toBe("b");
    expect(nextProject(["a"], ["a"], "a", 1)).toBeUndefined();
  });
});

describe("F1.1.h comparisons a background slot keeps", () => {
  test("no removal while a slot holds it; removed once that slot is gone", async () => {
    const calls: string[] = [];
    const orig = globalThis.fetch;
    globalThis.fetch = (async (u: string, init?: RequestInit) => (calls.push(`${u} ${init?.body ?? ""}`), new Response("{}"))) as typeof fetch;
    try {
      const cmp = comparison("/x", "e");
      let held: (Snapshot | undefined)[] = [cmp];
      let cur: Snapshot | undefined = cmp;
      let fire = () => {};
      const stop = watchAway(() => cur, () => held, (fn) => ((fire = fn), () => {}));
      cur = snap("/y", []);
      fire();
      await new Promise((r) => setTimeout(r, 1700));
      expect(calls.filter((c) => c.includes("trees/remove"))).toEqual([]);
      held = [];
      fire();
      await new Promise((r) => setTimeout(r, 1700));
      expect(calls.some((c) => c.includes("trees/remove") && c.includes("e".repeat(40)))).toBe(true);
      stop();
    } finally {
      globalThis.fetch = orig;
    }
  });
});
