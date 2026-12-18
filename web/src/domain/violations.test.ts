import { expect, test } from "vitest";
import { describeProblems, sentences, type Violation } from "./violations";

const names = Object.keys(sentences) as Violation[];

test.each(names)("the %s check has one short repair instruction", (name) => {
  const [sentence] = describeProblems([name]);
  expect(sentence).toBe(sentences[name]);
  expect(sentence).toMatch(/^[A-Z][^.!?\n]+\.$/);
  expect(sentence?.length).toBeLessThanOrEqual(200);
  expect(sentence?.split(" ").length).toBeGreaterThan(4);
});

test("a request includes at most twelve instructions in validator order", () => {
  expect(describeProblems(names)).toEqual(
    Object.values(sentences).slice(0, 12),
  );
  expect(new Set(Object.values(sentences)).size).toBe(names.length);
});
