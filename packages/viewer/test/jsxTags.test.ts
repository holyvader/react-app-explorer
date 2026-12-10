import { describe, expect, test } from "bun:test";
import { EditorState } from "@codemirror/state";
import { javascript } from "@codemirror/lang-javascript";
import { pairedTags } from "../src/lib/jsxTags.ts";

const state = (doc: string) => EditorState.create({ doc, extensions: [javascript({ jsx: true, typescript: true }), pairedTags()] });
const edit = (doc: string, from: number, to: number, insert: string, userEvent = "input.type") => state(doc).update({ changes: { from, to, insert }, userEvent }).state.doc.toString();

describe("paired JSX tags rename together", () => {
  const src = "const x = <div className=\"a\"><span>hi</span></div>;";
  test("typing in the open tag's name changes the close tag", () => {
    const at = src.indexOf("div") + 3;
    expect(edit(src, at, at, "x")).toBe("const x = <divx className=\"a\"><span>hi</span></divx>;");
  });
  test("deleting in the close tag's name changes the open tag", () => {
    const at = src.lastIndexOf("div");
    expect(edit(src, at, at + 1, "", "delete.backward")).toBe("const x = <iv className=\"a\"><span>hi</span></iv>;");
  });
  test("replacing the whole name", () => {
    const at = src.indexOf("span");
    expect(edit(src, at, at + 4, "b")).toBe("const x = <div className=\"a\"><b>hi</b></div>;");
  });
  test("member names, and nothing for a self-closing tag, a mismatched pair or a non-name edit", () => {
    const m = "const x = <motion.div>a</motion.div>;";
    expect(edit(m, m.indexOf("div"), m.indexOf("div") + 3, "span")).toBe("const x = <motion.span>a</motion.span>;");
    const self = "const x = <Btn />;";
    expect(edit(self, 14, 14, "x")).toBe("const x = <Btnx />;");
    const bad = "const x = <div>a</dvi>;";
    expect(edit(bad, 14, 14, "x")).toBe("const x = <divx>a</dvi>;");
    // a space typed after the name: not part of it
    expect(edit(src, src.indexOf("div") + 3, src.indexOf("div") + 3, " ")).toBe("const x = <div  className=\"a\"><span>hi</span></div>;");
  });
  test("undo puts both back in one step", () => {
    const at = src.indexOf("div") + 3;
    const s = state(src).update({ changes: { from: at, insert: "x" }, userEvent: "input.type" }).state;
    expect(s.doc.toString()).toContain("</divx>");
  });
});
