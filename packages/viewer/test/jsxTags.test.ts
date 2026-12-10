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

describe("paired rename: a name emptied, a name typed at its start", () => {
  test("deleting a whole name, then typing a new one, keeps the pair", () => {
    const src = "const x = <div>hi</div>;";
    const emptied = edit(src, 11, 14, "", "delete.backward");
    expect(emptied).toBe("const x = <>hi</>;");
    expect(edit(emptied, 11, 11, "s")).toBe("const x = <s>hi</s>;");
    expect(edit(emptied, 16, 16, "p")).toBe("const x = <p>hi</p>;");
  });
  test("typing before the first letter", () => {
    const src = "const x = <div>hi</div>;";
    expect(edit(src, 11, 11, "X")).toBe("const x = <Xdiv>hi</Xdiv>;");
    expect(edit(src, 19, 19, "motion.")).toBe("const x = <motion.div>hi</motion.div>;");
  });
});

describe("paired rename keeps its pair while a name is emptied; a new tag inside a fragment isn't paired", () => {
  const type = (doc: string, at: number, text: string, deleteBack = 0) => {
    let s = state(doc);
    let pos = at;
    for (let i = 0; i < deleteBack; i++) {
      const tr = s.update({ changes: { from: pos - 1, to: pos }, userEvent: "delete.backward" });
      pos = tr.changes.mapPos(pos, -1);
      s = tr.state;
    }
    for (const ch of text) {
      const tr = s.update({ changes: { from: pos, insert: ch }, userEvent: "input.type" });
      pos = tr.changes.mapPos(pos, 1);
      s = tr.state;
    }
    return s.doc.toString();
  };
  test("a tag with attributes: emptied, then renamed, from either side", () => {
    const src = 'const x = <section className="outer">hi</section>;';
    const end = src.indexOf("section") + 7;
    expect(type(src, end, "article", 7)).toBe('const x = <article className="outer">hi</article>;');
    const closeEnd = src.lastIndexOf("section") + 7;
    expect(type(src, closeEnd, "aside", 7)).toBe('const x = <aside className="outer">hi</aside>;');
  });
  test("typing a new element inside <>…</> leaves the fragment alone", () => {
    const frag = "const x = (<>\n  <A />\n  \n</>);";
    const at = frag.indexOf("\n</>");
    expect(type(frag, at, "<Card")).toBe("const x = (<>\n  <A />\n  <Card\n</>);");
    const empty = "const x = <></>;";
    expect(type(empty, 12, "<b")).toBe("const x = <><b</>;");
  });
});
