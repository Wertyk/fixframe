import { expect, test } from "vitest";
import {
  addReceipts,
  begin,
  fail,
  finish,
  progress,
  type Receipt,
  type RepairState,
  receiptTotal,
} from "./session";

const idle: RepairState = { status: "idle", session: 0 };
const input = { text: "Leaking faucet" };
const receipt: Receipt = {
  provider: "litescrape",
  endpoint: "/walmart/search",
  micro_dollars: 45,
  ms: 56,
  cached: false,
  shared: false,
  ok: true,
  estimated: false,
};

test("a partial statement keeps the last preview until validation or failure", () => {
  const request = begin(idle, input);
  const partial = progress(
    progress(request, "first", "first"),
    "first\nnew",
    null,
  );
  expect(partial).toMatchObject({
    status: "streaming",
    session: 1,
    preview: "first",
  });
  expect(request.preview).toBeNull();
  const shown = finish(partial, "repair");
  expect(shown.screen?.program).toBe("first\nnew");
  const next = begin(shown, { ...input, cause: "Spout" });
  expect(next).toMatchObject({ session: 2, program: "", preview: null });
  for (const failed of [fail(next, "offline"), finish(next, "invalid")]) {
    expect(failed.status).toBe("failed");
    expect(failed.screen).toBe(shown.screen);
  }
  expect(finish(next, "stop").screen).toMatchObject({
    kind: "stop",
    receipts: [],
  });
});

test("receipts add integer microdollars including charged failures, scoped to one repair", () => {
  const first = finish(begin(idle, input), "repair");
  const paid = addReceipts(first, 1, [
    receipt,
    { ...receipt, micro_dollars: 150, ok: false },
  ]);
  const all = addReceipts(paid, 1, [
    { ...receipt, micro_dollars: 0, cached: true },
  ]);
  expect(receiptTotal(all.screen?.receipts ?? [])).toBe(195);
  expect(all.screen?.receipts).toHaveLength(3);
  expect(first.screen?.receipts).toEqual([]);
  const next = finish(begin(all, input), "repair");
  expect(next.screen?.receipts).toEqual([]);
  expect(addReceipts(next, 1, [receipt])).toBe(next);
  const stop = finish(begin(next, input), "stop");
  expect(addReceipts(stop, stop.session, [receipt])).toBe(stop);
});
