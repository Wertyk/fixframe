import { expect, test } from "vitest";
import { checksComplete, compareCosts, toCents } from "./repair";

test("no quote gives just the selected part price plus one hour", () => {
  expect(compareCosts(8, null, 10)).toEqual({
    partCents: 800,
    quoteCents: null,
    hourCents: 1000,
    diyCents: 1800,
    verdict: null,
  });
});

test("DIY costs less", () => {
  expect(compareCosts(5, 30, 20).verdict).toBe("diy");
});

test("a pro costs less", () => {
  expect(compareCosts(5, 20, 20).verdict).toBe("pro");
});

test("equal costs compare at currency precision", () => {
  expect(compareCosts(0.1, 0.3, 0.2).verdict).toBe("equal");
});

test("only an explicit zero price can be compared with a zero quote", () => {
  expect(compareCosts(0, 0, null)).toEqual({
    partCents: 0,
    quoteCents: 0,
    hourCents: null,
    diyCents: 0,
    verdict: "equal",
  });
  expect(compareCosts(null, 0, 10)).toEqual({
    partCents: null,
    quoteCents: 0,
    hourCents: 1000,
    diyCents: null,
    verdict: null,
  });
  expect(compareCosts(null, null, null)).toEqual({
    partCents: null,
    quoteCents: null,
    hourCents: null,
    diyCents: null,
    verdict: null,
  });
});

test("rounds each decimal half up before adding", () => {
  expect(toCents(0.005)).toBe(1);
  expect(toCents(1e-8)).toBe(0);
  expect(toCents(1_000_000)).toBe(100_000_000);
  expect(compareCosts(2.675, 3.69, 1.005)).toEqual({
    partCents: 268,
    quoteCents: 369,
    hourCents: 101,
    diyCents: 369,
    verdict: "equal",
  });
});

test.each([-1, NaN, Infinity, 1_000_000.001, 1e307])(
  "rejects %s in every amount",
  (bad) => {
    expect(toCents(bad)).toBeNull();
    expect(compareCosts(10, bad, 20).verdict).toBeNull();
    expect(compareCosts(bad, 10, 20).verdict).toBeNull();
    expect(compareCosts(10, 20, bad).verdict).toBeNull();
    expect(compareCosts(10, 1e307, 2e306)).toEqual({
      partCents: 1000,
      quoteCents: null,
      hourCents: null,
      diyCents: null,
      verdict: null,
    });
  },
);

test("empty safety checks do not unlock steps", () => {
  expect(checksComplete(new Set(), [])).toBe(false);
});
