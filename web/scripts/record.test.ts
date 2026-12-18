// @vitest-environment node
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { createQueryManager } from "@openuidev/lang-core";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createRepair, type Repair } from "../src/application/repair";
import spec from "../src/generated/prompt.spec.json";
import { fetchScreen, fetchTool } from "../src/infrastructure/http";
import { createProgramParser } from "../src/infrastructure/parser";
import { createReplay, type Recording } from "../src/infrastructure/replay";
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

const stop =
  'root = RepairScreen("Stop", [warning])\nwarning = StopScreen("Leave now", "gas")';

test.each([
  [["gas", "I smell gas"], repair],
  [
    ["gas", "Outlet", "--cause", "LPG tank leaking and outlet sparking"],
    repair,
  ],
  [["gas", "I smell gas"], stop.replace('"gas"', '"electricity"')],
] as const)(
  "requires the detected stop for %j before calling tools or writing",
  async (args, answer) => {
    request.mockResolvedValueOnce(stream(text(answer), done));
    await expect(record([...args], directory)).rejects.toThrow(/gas stop/);
    expect(request).toHaveBeenCalledOnce();
    expect(await readdir(directory)).toEqual([]);
  },
);

test("records an emergency with the corresponding stop", async () => {
  request.mockResolvedValueOnce(stream(text(stop), done));
  const path = await record(["gas", "I smell gas"], directory);
  expect(JSON.parse(await readFile(path, "utf8")).tools).toEqual([]);
  expect(request).toHaveBeenCalledOnce();
});

test.each([
  { title: "Open the junction box" },
  { quote: "Remove the cover plate" },
  { title: "Repair the gas line" },
  { quote: "Cut the live wire" },
  { quote: "Notch the beam" },
  { quote: "word ".repeat(500) },
  { quote: "x ".repeat(31) },
  { quote: "x".repeat(201) },
  { end: moment.second },
  { step: 4 },
])(
  "rejects unsafe or invalid clips %j before fetching the next tool",
  async (fields) => {
    request
      .mockResolvedValueOnce(stream(text(repair), done))
      .mockResolvedValueOnce(
        Response.json({ items: [{ ...moment, ...fields }], receipts: [] }),
      );
    await expect(record(["knob", "Drawer"], directory)).rejects.toThrow();
    expect(request).toHaveBeenCalledTimes(2);
    expect(await readdir(directory)).toEqual([]);
  },
);

test("unsafe content in a recorded tool failure cannot be saved", async () => {
  request
    .mockResolvedValueOnce(stream(text(repair), done))
    .mockResolvedValueOnce(
      Response.json(
        { code: "timeout", message: "Disconnect the gas line", receipts: [] },
        { status: 504 },
      ),
    );
  await expect(record(["knob", "Drawer"], directory)).rejects.toThrow(/Unsafe/);
  expect(request).toHaveBeenCalledTimes(2);
  expect(await readdir(directory)).toEqual([]);
});

test("duplicate video queries cost the same in live, recording and replay", async () => {
  const program = `root = RepairScreen("Outlet", [gate, plan, second])
gate = SafetyGate("electricity", ["Hands are dry"], $safe)
steps = ["Press RESET"]
clips = Query("video_moments", {task: "outlet", steps: steps}, {items: []})
other = Query("video_moments", {steps: steps, task: "outlet"}, {items: []})
plan = RepairSteps(steps, clips.items, $safe)
second = RepairSteps(steps, other.items, $safe)`;
  const parser = createProgramParser(spec.schema, spec.root);
  expect(parser.validate(program).approved).toHaveLength(2);
  const input = { text: "Outlet" };
  const events = [{ type: "text", value: program }, { type: "done" }];
  const receipt = {
    provider: "test",
    endpoint: "/subtitles",
    micro_dollars: 6000,
    ms: 10,
    ok: true,
    cached: false,
    shared: false,
    estimated: false,
  };
  let purchases = 0;

  request.mockImplementation(async (url) => {
    if (String(url).endsWith("/api/screen")) return stream(...events);
    expect(String(url)).toMatch(/\/api\/tools\/video_moments$/);
    purchases += 3;
    return Response.json({ items: [], receipts: Array(3).fill(receipt) });
  });

  async function checkScreen(repair: Repair) {
    await repair.startRepair(input);
    const approved = repair.getSnapshot().screen?.approved ?? [];
    expect(approved).toHaveLength(2);
    const queries = createQueryManager({
      callTool: (_, args) => repair.callTool(1, "video_moments", args),
    });
    queries.evaluateQueries(
      approved.map(({ tool, args }, index) => ({
        statementId: String(index),
        toolName: tool,
        args,
        defaults: null,
        deps: undefined,
        complete: true,
      })),
    );
    await vi.waitFor(() => expect(queries.isAnyLoading()).toBe(false));
    expect(queries.getResult("0")).toEqual({ items: [] });
    expect(queries.getResult("1")).toEqual({ items: [] });
    expect(repair.getSnapshot().screen?.receipts).toEqual(
      Array(3).fill(receipt),
    );
    queries.dispose();
  }

  await checkScreen(createRepair(fetchScreen, fetchTool, parser));
  expect(purchases).toBe(3);
  purchases = 0;
  const file = await record(["outlet", input.text], directory);
  const recording: Recording = JSON.parse(await readFile(file, "utf8"));
  expect(purchases).toBe(3);
  expect(recording.tools).toHaveLength(1);
  const { screens, tools } = createReplay([recording]);
  await checkScreen(createRepair(screens, tools, parser));
  expect(purchases).toBe(3);
});
