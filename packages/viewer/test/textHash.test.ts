import { expect, test } from "bun:test";
import { textHash as serverHash } from "../../scanner/src/codeNav.ts";
import { textHash } from "../src/lib/textHash.ts";

test("the editor's text hash is the server's (⌘S's conflict check compares them)", () => {
  for (const t of ["", "a", "héllo\r\n🙂 world", "x".repeat(10_000)]) expect(textHash(t)).toBe(serverHash(t));
  expect(textHash("a")).not.toBe(textHash("b"));
});
