// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from "vitest";
import { getLayoutSize } from "../src/layout-size.js";

function stub(el: HTMLElement, offsetWidth: number, offsetHeight: number): void {
  Object.defineProperty(el, "offsetWidth", { value: offsetWidth, configurable: true });
  Object.defineProperty(el, "offsetHeight", { value: offsetHeight, configurable: true });
}

afterEach(() => vi.restoreAllMocks());

describe("getLayoutSize", () => {
  it("trusts resolved px values on border-box", () => {
    const el = document.createElement("div");
    vi.spyOn(window, "getComputedStyle").mockReturnValue({
      width: "160.5px", height: "48.25px", boxSizing: "border-box",
    } as CSSStyleDeclaration);
    expect(getLayoutSize(el)).toEqual({ width: 160.5, height: 48.25 });
  });

  it("does not parse a percentage as pixels (inline elements keep computed values)", () => {
    // Reddit's community-icon wrapper: display:inline + w/h 100% resolved
    // as the literal "100%" — parseFloat would fabricate a 100px box.
    const el = document.createElement("span");
    stub(el, 32, 24);
    vi.spyOn(window, "getComputedStyle").mockReturnValue({
      width: "100%", height: "100%", boxSizing: "content-box",
    } as CSSStyleDeclaration);
    expect(getLayoutSize(el)).toEqual({ width: 32, height: 24 });
  });

  it("falls back to offsets on auto", () => {
    const el = document.createElement("div");
    stub(el, 200, 80);
    vi.spyOn(window, "getComputedStyle").mockReturnValue({
      width: "auto", height: "auto", boxSizing: "content-box",
    } as CSSStyleDeclaration);
    expect(getLayoutSize(el)).toEqual({ width: 200, height: 80 });
  });

  it("uses an injected declaration as-is and reads no computed style", () => {
    // Callers that already hold a getComputedStyle result (extraction, the
    // resize flush) hand it in rather than paying for a second style recalc.
    const el = document.createElement("div");
    const gcs = vi.spyOn(window, "getComputedStyle");

    expect(
      getLayoutSize(el, {
        width: "120px",
        height: "40px",
        boxSizing: "content-box",
        paddingTop: "4px",
        paddingRight: "8px",
        paddingBottom: "4px",
        paddingLeft: "8px",
        borderTopWidth: "1px",
        borderRightWidth: "2px",
        borderBottomWidth: "1px",
        borderLeftWidth: "2px",
      }),
    ).toEqual({ width: 140, height: 50 });
    expect(gcs).not.toHaveBeenCalled();
  });

  it("adds the scrollbar gutter of a content-box scroll container", () => {
    const el = document.createElement("div");
    stub(el, 200, 100);
    Object.defineProperty(el, "clientWidth", { value: 185, configurable: true });
    Object.defineProperty(el, "clientHeight", { value: 100, configurable: true });

    expect(
      getLayoutSize(el, {
        width: "185px",
        height: "100px",
        boxSizing: "content-box",
        paddingTop: "0px",
        paddingRight: "0px",
        paddingBottom: "0px",
        paddingLeft: "0px",
        borderTopWidth: "0px",
        borderRightWidth: "0px",
        borderBottomWidth: "0px",
        borderLeftWidth: "0px",
        overflowY: "auto",
      }),
    ).toEqual({ width: 200, height: 100 });
  });

  it("ignores a sub-pixel gutter from rounding", () => {
    const el = document.createElement("div");
    stub(el, 102, 102);
    Object.defineProperty(el, "clientWidth", { value: 100, configurable: true });
    Object.defineProperty(el, "clientHeight", { value: 100, configurable: true });

    const result = getLayoutSize(el, {
      width: "100px",
      height: "100px",
      boxSizing: "content-box",
      paddingTop: "0px",
      paddingRight: "0px",
      paddingBottom: "0px",
      paddingLeft: "0px",
      borderTopWidth: "0.667px",
      borderRightWidth: "0.667px",
      borderBottomWidth: "0.667px",
      borderLeftWidth: "0.667px",
      overflowY: "auto",
    });
    expect(result.width).toBeCloseTo(100 + 1.334);
    expect(result.height).toBeCloseTo(100 + 1.334);
  });
});
