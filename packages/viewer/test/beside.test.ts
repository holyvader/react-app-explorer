import { beforeEach, describe, expect, test } from "bun:test";
import { useExplorer } from "../src/store.ts";

// two views side by side (store `beside`): Code or the live preview next to the main view
describe("a view beside the main one", () => {
  beforeEach(() => {
    useExplorer.getState().setBeside(undefined);
    useExplorer.getState().setViewMode("diagram");
  });
  const state = () => [useExplorer.getState().viewMode, useExplorer.getState().beside];

  test("opens next to the main view and closes", () => {
    useExplorer.getState().setBeside("code");
    expect(state()).toEqual(["diagram", "code"]);
    useExplorer.getState().setBeside(undefined);
    expect(state()).toEqual(["diagram", undefined]);
  });

  test("picking the view beside as the main one swaps the two", () => {
    useExplorer.getState().setViewMode("preview");
    useExplorer.getState().setBeside("code");
    useExplorer.getState().setViewMode("code");
    expect(state()).toEqual(["code", "preview"]);
  });

  test("a main view that can't sit beside closes it when the view beside is picked", () => {
    useExplorer.getState().setViewMode("tree");
    useExplorer.getState().setBeside("code");
    useExplorer.getState().setViewMode("code");
    expect(state()).toEqual(["code", undefined]);
  });

  test("opening the main view beside makes the other one main", () => {
    useExplorer.getState().setViewMode("code");
    useExplorer.getState().setBeside("code");
    expect(state()).toEqual(["preview", "code"]);
  });
});
