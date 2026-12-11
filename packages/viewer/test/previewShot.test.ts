import { expect, test } from "bun:test";
import { shotName } from "../src/lib/previewShot.ts";

test("a screenshot's file name: project, the page's path, what was taken", () => {
  expect(shotName("shop", "/products/12?tab=info", "Whole page")).toBe("shop-products-12-Whole-page.png");
  expect(shotName("shop", "/", "Changes")).toBe("shop-home-Changes.png");
  expect(shotName("my app", "/a b/<c>", "Promo")).toBe("my-app-a-b-c-Promo.png");
});
