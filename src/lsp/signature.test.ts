import { describe, expect, it } from "vitest";
import { parameterRange, pickSignature, type SignatureInformation } from "./signature";

const text = (s: SignatureInformation, n: number) => {
  const r = parameterRange(s, n);
  return r && s.label.slice(...r);
};

describe("parameter hints", () => {
  it("finds a parameter by offsets or by its text", () => {
    const label = "add(name: str, a: int, *rest) -> a";
    expect(text({ label, parameters: [{ label: [4, 13] }, { label: [15, 21] }] }, 1)).toBe("a: int");
    const words = { label, parameters: [{ label: "name" }, { label: "a" }, { label: "*rest" }] };
    expect(parameterRange(words, 1)).toEqual([15, 16]);
    expect(text(words, 2)).toBe("*rest");
  });
  it("shows no parameter when there isn't one", () => {
    expect(parameterRange({ label: "f()" }, 0)).toBeNull();
    expect(parameterRange({ label: "f(a)", parameters: [{ label: "a" }] }, 3)).toBeNull();
    expect(parameterRange({ label: "f(a)", parameters: [{ label: "zz" }] }, 0)).toBeNull();
  });
  it("picks the signature, preferring yours, and copes with what's left out", () => {
    const signatures = [{ label: "f(a)" }, { label: "f(a, b)", activeParameter: 1 }];
    expect(pickSignature({ signatures })).toEqual({ index: 0, parameter: 0 });
    expect(pickSignature({ signatures, activeSignature: 1, activeParameter: 0 })).toEqual({ index: 1, parameter: 1 });
    expect(pickSignature({ signatures, activeSignature: 0, activeParameter: 0 }, 1).index).toBe(1);
    expect(pickSignature({ signatures, activeSignature: 9 }).index).toBe(1);
  });
});
