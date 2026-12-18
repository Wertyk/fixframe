// @vitest-environment node
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { record } from "./record";

const request = vi.fn<typeof fetch>();
let directory: URL;
beforeEach(async () => {
  directory = pathToFileURL(`${await mkdtemp("./record-test-")}/`);
  vi.stubGlobal("fetch", request.mockReset());
});

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  await rm(directory, { force: true, recursive: true });
});

const text = (value: string) => ({ type: "text", value });
const done = { type: "done" };

function stream(...events: unknown[]) {
  return new Response(events.map((event) => JSON.stringify(event)).join("\n"));
}

const repair = `root = RepairScreen("Drawer knob", [gate, plan, pros])
gate = SafetyGate("general", ["Drawer is supported"], $safe)
steps = ["Check the knob", "Hold the screw", "Turn the knob"]
clips = Query("video_moments", {task: "tighten drawer knob", steps: steps}, {items: []})
plan = RepairSteps(steps, clips.items, $safe)
local = Query("find_pros", {trade: "cabinet repair"}, {items: []})
pros = ProList(local.items)`;

test.each([
  ["invalid", [text(repair), text("\n$safe = true"), done], "Invalid program"],
  ["incomplete", [text(repair)], "Incomplete repair stream"],
  [
    "failed",
    [text(repair), { type: "error", code: "timeout", message: "Too slow" }],
    "Too slow",
  ],
] as const)(
  "refuses an %s stream before calling tools or overwriting a file",
  async (_, events, reason) => {
    request.mockResolvedValueOnce(stream(...events));
    const file = new URL("knob.json", directory);
    await writeFile(file, "previous");
    await expect(record(["knob", "Drawer"], directory)).rejects.toThrow(reason);
    expect(request).toHaveBeenCalledTimes(1);
    expect(await readFile(file, "utf8")).toBe("previous");
  },
);

test("records every arrival, approved arguments and public results without the photo or extra fields", async () => {
  vi.useFakeTimers();
  const receipt = {
    provider: "test",
    endpoint: "/search",
    micro_dollars: 50,
    ms: 12,
    cached: false,
    shared: false,
    ok: true,
    estimated: false,
  };
  const pieces = [text(repair.slice(0, 20)), text(repair.slice(20)), done];
  request
    .mockImplementationOnce(
      async () =>
        new Response(
          new ReadableStream({
            start(controller) {
              for (const [index, piece] of pieces.entries()) {
                setTimeout(
                  () => {
                    controller.enqueue(
                      new TextEncoder().encode(`${JSON.stringify(piece)}\n`),
                    );
                    if (piece.type === "done") controller.close();
                  },
                  (index + 1) * 100,
                );
              }
            },
          }),
        ),
    )
    .mockResolvedValueOnce(
      Response.json({
        items: [{ ...moment, subtitles: ["private"] }],
        key: "private",
        receipts: [{ ...receipt, key: "private" }],
      }),
    )
    .mockResolvedValueOnce(
      Response.json(
        {
          code: "limit_reached",
          message: "Budget reached.",
          receipts: [receipt],
        },
        { status: 429 },
      ),
    );
  const photo = new URL("private.jpg", directory);
  await writeFile(photo, "private image");
  const pending = record(
    ["knob", "Drawer", "--cause", "Wobbles", "--photo", photo.pathname],
    directory,
  );
  await vi.waitFor(() => expect(request).toHaveBeenCalled());
  await vi.runAllTimersAsync();
  const path = await pending;
  expect(path).toEqual(new URL("knob.json", directory));
  const form = request.mock.calls[0]?.[1]?.body as FormData;
  expect(form.get("text")).toBe("Drawer");
  expect(form.get("cause")).toBe("Wobbles");
  expect(await (form.get("photo") as File).text()).toBe("private image");
  expect(request.mock.calls.map(([url]) => url)).toEqual([
    "http://127.0.0.1:8000/api/screen",
    "http://127.0.0.1:8000/api/tools/video_moments",
    "http://127.0.0.1:8000/api/tools/find_pros",
  ]);
  const args = {
    task: "tighten drawer knob",
    steps: ["Check the knob", "Hold the screw", "Turn the knob"],
  };
  const local = { trade: "cabinet repair", location: "78701" };
  expect(
    request.mock.calls
      .slice(1)
      .map(([, init]) => JSON.parse(String(init?.body))),
  ).toEqual([args, local]);
  const json = await readFile(path, "utf8");
  expect(json).not.toContain("private");
  expect(JSON.parse(json)).toEqual({
    input: { text: "Drawer", cause: "Wobbles" },
    events: pieces.map((piece, index) => ({ ...piece, ms: (index + 1) * 100 })),
    tools: [
      {
        tool: "video_moments",
        args,
        result: { items: [moment], receipts: [receipt] },
      },
      {
        tool: "find_pros",
        args: local,
        result: {
          items: [],
          receipts: [receipt],
          error: { code: "limit_reached", message: "Budget reached." },
        },
      },
    ],
  });
});

test("rejects path traversal before making any request", async () => {
  await expect(record(["../escape", "Drawer"], directory)).rejects.toThrow(
    "Usage",
  );
  expect(request).not.toHaveBeenCalled();
  expect(await readdir(directory)).toEqual([]);
});

const moment = {
  step: 1,
  title: "Knobs",
  second: 5,
  end: 35,
  video: "example",
  quote: "Check the knob.",
};

test("an extra quote for the same step cannot enter the recording", async () => {
  request
    .mockResolvedValueOnce(stream(text(repair), done))
    .mockResolvedValueOnce(
      Response.json({
        items: [moment, { ...moment, quote: "Another line." }],
        receipts: [],
      }),
    );
  await expect(record(["knob", "Drawer"], directory)).rejects.toThrow(
    "one video moment",
  );
  expect(await readdir(directory)).toEqual([]);
});
