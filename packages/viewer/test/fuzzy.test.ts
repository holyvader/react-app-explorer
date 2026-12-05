import { expect, test } from "bun:test";
import { fuzzyScore } from "../src/lib/fuzzy.ts";

test("fuzzy: subsequences match, others don't", () => {
  expect(fuzzyScore("Button.tsx", "btn")).toBeGreaterThan(0);
  expect(fuzzyScore("App.tsx", "btn")).toBe(-1);
  expect(fuzzyScore("a".repeat(300), "a")).toBeGreaterThan(0);
});

test("fuzzy: a word start and a run score higher", () => {
  expect(fuzzyScore("CodeView.tsx", "cv")).toBeGreaterThan(fuzzyScore("ancestry.ts", "cv"));
  expect(fuzzyScore("settings.ts", "sett")).toBeGreaterThan(fuzzyScore("s-e-t-t.ts", "sett"));
});
