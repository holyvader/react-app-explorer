import { describe, expect, test } from "bun:test";
import { wheelToScrollX } from "../src/lib/wheelScroll.ts";

/** N1 (re-check): a plain mouse wheel scrolls an overflowing tab strip sideways, and nothing else. */
const strip = (scrollWidth: number, clientWidth: number, scrollLeft = 0) => ({ scrollWidth, clientWidth, scrollLeft }) as HTMLElement;
const wheel = (deltaY: number, more: Partial<WheelEvent> = {}) => ({ deltaX: 0, deltaY, deltaMode: 0, shiftKey: false, ctrlKey: false, ...more });

describe("wheel over a tab strip (N1)", () => {
  test("a vertical wheel scrolls an overflowing strip sideways, clamped at its ends", () => {
    const el = strip(777, 240, 414);
    expect(wheelToScrollX(el, wheel(300))).toBe(true);
    expect(el.scrollLeft).toBe(537);
    expect(wheelToScrollX(el, wheel(-300))).toBe(true);
    expect(el.scrollLeft).toBe(237);
    expect(wheelToScrollX(el, wheel(3, { deltaMode: 1 }))).toBe(true); // lines
    expect(el.scrollLeft).toBe(285);
  });
  test("leaves the wheel alone when the strip fits, is at its end, or the gesture is sideways, Shift or zoom", () => {
    expect(wheelToScrollX(strip(200, 240), wheel(300))).toBe(false);
    expect(wheelToScrollX(strip(777, 240, 537), wheel(300))).toBe(false);
    expect(wheelToScrollX(strip(777, 240, 0), wheel(-300))).toBe(false);
    expect(wheelToScrollX(strip(777, 240, 100), wheel(10, { deltaX: -300 }))).toBe(false);
    expect(wheelToScrollX(strip(777, 240, 100), wheel(300, { shiftKey: true }))).toBe(false);
    expect(wheelToScrollX(strip(777, 240, 100), wheel(300, { ctrlKey: true }))).toBe(false);
  });
});
