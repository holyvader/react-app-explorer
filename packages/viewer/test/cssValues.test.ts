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
    expect(labels(await at(".a { color: re"))).toEqual(["from-the-language"]);
    expect(labels(await at("a:ho"))).toEqual(["from-the-language"]);
  });

  test("SCSS: the file's $ variables from the $", async () => {
    const r = await at("$accent: red;\n$gap: 8px;\n.a { margin: $", "a.scss");
    expect(labels(r)).toEqual(["$accent", "$gap"]);
    // not in plain CSS
    expect(labels(await at("$accent: red;\n.a { margin: $"))).toEqual(["from-the-language"]);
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
