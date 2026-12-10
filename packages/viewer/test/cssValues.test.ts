import { describe, expect, test } from "bun:test";
import { CompletionContext, type CompletionResult } from "@codemirror/autocomplete";
import { EditorState } from "@codemirror/state";
import { cssVariablesIn, styleCompletion } from "../src/lib/cssValues.ts";

const base = () => ({ from: 0, options: [{ label: "from-the-language" }] });

async function at(text: string, file = "a.css"): Promise<CompletionResult | null> {
  const state = EditorState.create({ doc: text });
  return styleCompletion(base, file)(new CompletionContext(state, text.length, false));
}
const labels = (r: CompletionResult | null) => r?.options.map((o) => o.label) ?? [];

describe("stylesheet completion", () => {
  test("a known property's values, right after its colon and as typed", async () => {
    expect(labels(await at(".a {\n  display: ")).slice(0, 3)).toEqual(["block", "inline", "inline-block"]);
    const r = await at(".a { display: fl");
    expect(r?.from).toBe(".a { display: ".length);
    expect(labels(r)).toContain("flex");
    expect(labels(r)).toContain("inherit");
  });

  test("anything else is the language's own", async () => {
    expect(labels(await at(".a { backg"))).toEqual(["from-the-language"]);
    expect(labels(await at("a:ho"))).toEqual(["from-the-language"]);
    expect(labels(await at("a::bef"))).toEqual(["from-the-language"]);
  });

  test("every property's values, never property names (csstype's table)", async () => {
    const mw = labels(await at(".a { max-width: "));
    expect(mw.slice(0, 4)).toEqual(["none", "fit-content", "max-content", "min-content"]);
    expect(mw).toContain("calc()");
    expect(mw).toContain("var()");
    expect(mw).not.toContain("accent-color");
    const color = labels(await at(".a { color: re"));
    expect(color).toContain("red");
    expect(color).toContain("rgb()");
    expect(color).toContain("currentColor");
    // any word of a value
    expect(labels(await at(".a { border: 1px s"))).toContain("solid");
    expect(labels(await at(".a {\n  border: 1px solid r"))).toContain("red");
  });

  test("units after a number, !important after a bang", async () => {
    const r = await at(".a { max-width: 10");
    expect(r?.from).toBe(".a { max-width: 10".length);
    expect(labels(r).slice(0, 2)).toEqual(["px", "rem"]);
    expect(labels(await at(".a { grid-template-columns: 1"))).toContain("fr");
    expect(labels(await at(".a { transition-duration: 2"))).toEqual(["ms", "s"]);
    expect(labels(await at(".a { opacity: 0.5"))).toEqual([]);
    expect(labels(await at(".a { color: red !"))).toEqual(["!important"]);
  });

  test("a colour: currentColor, transparent and the functions before the named colours", async () => {
    const r = await at(".a { color: ");
    const ranked = [...r!.options].sort((a, b) => (b.boost ?? 0) - (a.boost ?? 0)).map((o) => o.label);
    expect(ranked.slice(0, 4)).toEqual(["currentColor", "transparent", "var()", "rgb()"]);
  });

  test("a property picked writes its colon and opens its values; prefixed ones last", async () => {
    const lang = () => ({ from: 5, options: [{ label: "max-width", type: "property" }, { label: "webkit-box", type: "property" }] });
    const r = await styleCompletion(lang, "a.css")(new CompletionContext(EditorState.create({ doc: ".a { max" }), 8, false));
    expect(r!.options.map((o) => o.label)).toEqual(["max-width"]);
    let state = EditorState.create({ doc: ".a { max" });
    const view = { state, dispatch: (spec: object) => { state = state.update(spec).state; view.state = state; } };
    try {
      (r!.options[0]!.apply as (v: unknown, c: unknown, f: number, t: number) => void)(view, r!.options[0], 5, 8);
    } catch {
      // (startCompletion needs a real view)
    }
    expect(state.doc.toString()).toBe(".a { max-width: ");
    expect(state.selection.main.head).toBe(".a { max-width: ".length);
  });

  test("a vendor property's value: nothing (not the language's selectors)", async () => {
    expect(await at(".a { -webkit-user-drag: ")).toBeNull();
  });

  test("renaming a property from inside its name keeps one colon", async () => {
    const lang = () => ({ from: 5, options: [{ label: "text-align", type: "property" }] });
    const doc = ".a { text-overflow: ellipsis; }";
    const r = await styleCompletion(lang, "a.css")(new CompletionContext(EditorState.create({ doc }), 7, true));
    let state = EditorState.create({ doc });
    const view = { state, dispatch: (spec: object) => { state = state.update(spec).state; view.state = state; } };
    (r!.options[0]!.apply as (v: unknown, c: unknown, f: number, t: number) => void)(view, r!.options[0], 5, 7);
    expect(state.doc.toString()).toBe(".a { text-align: ellipsis; }");
  });

  test("calc() puts the caret inside", async () => {
    const r = await at(".a { width: ca");
    const calc = r!.options.find((o) => o.label === "calc()")!;
    let state = EditorState.create({ doc: ".a { width: ca" });
    const view = { dispatch: (spec: object) => (state = state.update(spec).state) };
    (calc.apply as (v: unknown, c: unknown, f: number, t: number) => void)(view, calc, r!.from, state.doc.length);
    expect(state.doc.toString()).toBe(".a { width: calc()");
    expect(state.selection.main.head).toBe(".a { width: calc(".length);
  });

  test("SCSS: the file's $ variables from the $", async () => {
    const r = await at("$accent: red;\n$gap: 8px;\n.a { margin: $", "a.scss");
    expect(labels(r)).toEqual(["$accent", "$gap"]);
    // not in plain CSS
    expect(labels(await at("$accent: red;\n.a { margin: $"))).not.toContain("$accent");
  });

  test("custom properties: this file's and the project's, in var() and as a value", async () => {
    const project = async () => [{ name: "--brand", value: "#f00", file: "src/tokens.css" }, { name: "--gap", value: "4px", file: "src/tokens.css" }];
    const run = (text: string) => styleCompletion(base, "src/a.css", project)(new CompletionContext(EditorState.create({ doc: text }), text.length, false));
    const inVar = await run(":root { --gap: 8px; }\n.a { color: var(--");
    expect(labels(inVar)).toEqual(["--gap", "--brand"]);
    expect(inVar?.options[0]?.detail).toBe("8px"); // this file's value wins
    const bare = await run(".a { margin: --b");
    expect(labels(bare)).toEqual(["--brand", "--gap"]);
    expect(bare?.options[0]?.apply).toBe("var(--brand)");
    expect(bare?.from).toBe(".a { margin: ".length);
  });

  test("cssVariablesIn reads declarations, not uses", () => {
    expect(cssVariablesIn(":root{--a: 1px; --b:red}\n.x { color: var(--a); --c: calc(1px + 2px) }").map((v) => `${v.name}=${v.value}`)).toEqual(["--a=1px", "--b=red", "--c=calc(1px + 2px)"]);
  });
});
