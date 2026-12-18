import { expect, test, vi } from "vitest";
import type {
  ProgramParser,
  ScreenEvent,
  ScreenGateway,
  ToolGateway,
} from "./ports";
import { createRepair } from "./repair";

const photo = new File(["photo"], "sink.jpg");
const input = { text: "Dripping faucet", photo };
const empty: ToolGateway = async () => ({ items: [], receipts: [] });
const piece = (value: string): ScreenEvent => ({ type: "text", value });
const done: ScreenEvent = { type: "done" };
const error: ScreenEvent = {
  type: "error",
  code: "timeout",
  message: "Too slow",
};

function parser(): ProgramParser {
  return {
    merge: vi.fn(),
    patchStop: () => null,
    preview: (program) => ({ program, stop: false }),
    validate: vi.fn<ProgramParser["validate"]>(() => ({
      kind: "repair",
      violations: [],
      approved: [
        { tool: "find_parts", args: { query: "washer" } },
        { tool: "video_moments", args: { task: "tap", steps: ["Check"] } },
      ],
    })),
  };
}

test("a full stream grows and only the validated session can dispatch a tool", async () => {
  const parse = parser();
  const tools = vi.fn(empty);
  const screens: ScreenGateway = async function* () {
    yield piece("first");
    yield piece(" second");
    yield done;
  };
  const repair = createRepair(screens, tools, parse);
  const programs: string[] = [];
  repair.subscribe(() => {
    const state = repair.getSnapshot();
    if (state.status === "streaming") {
      programs.push(state.program);
      void repair.callTool(state.session, "find_parts", { query: "washer" });
    }
  });
  await repair.startRepair(input);
  expect(programs).toEqual(["", "first", "first second"]);
  expect(parse.validate).toHaveBeenCalledExactlyOnceWith("first second");
  expect(repair.getSnapshot()).toMatchObject({
    status: "shown",
    screen: { program: "first second" },
  });
  expect(tools).not.toHaveBeenCalled();
  await repair.callTool(1, "find_parts", { query: "washer" });
  expect(tools).toHaveBeenCalledTimes(1);
});

test.each([
  { events: [error], message: "Too slow" },
  { events: [piece("partial"), error, done], message: "Too slow" },
  { events: [piece("partial")], message: "ended early" },
  { events: [], message: "ended early" },
])(
  "an incomplete stream fails with $message and keeps the input",
  async ({ events, message }) => {
    const parse = parser();
    const repair = createRepair(
      async function* () {
        yield* events;
      },
      empty,
      parse,
    );
    await repair.startRepair(input);
    expect(repair.getSnapshot()).toMatchObject({
      status: "failed",
      message: expect.stringContaining(message),
      input,
    });
    expect(parse.validate).not.toHaveBeenCalled();
  },
);

test("cause and retry use the original photo and text even after a network error", async () => {
  const screens = vi.fn<ScreenGateway>(async function* (request) {
    if (request.cause) throw new Error("Offline");
    yield piece("diagnosis");
    yield done;
  });
  const repair = createRepair(screens, empty, parser());
  await repair.startRepair(input);
  await repair.chooseCause("Spout");
  expect(repair.getSnapshot()).toMatchObject({
    status: "failed",
    message: "Offline",
    screen: { program: "diagnosis" },
  });
  await repair.retry();
  expect(screens.mock.calls.map(([request]) => request)).toEqual([
    input,
    { ...input, cause: "Spout" },
    { ...input, cause: "Spout" },
  ]);
  expect(screens.mock.calls[2]?.[0].photo).toBe(photo);
  expect(repair.getSnapshot().session).toBe(3);
});

test("a replacement aborts the old stream and ignores late events even if the gateway ignores abort", async () => {
  let resume = () => {};
  const wait = new Promise<void>((resolve) => {
    resume = resolve;
  });
  const screens = vi.fn<ScreenGateway>(async function* (request) {
    if (request === input) await wait;
    yield piece(request.text);
    yield done;
  });
  const repair = createRepair(screens, empty, parser());
  const old = repair.startRepair(input);
  await repair.startRepair({ text: "Door" });
  expect(screens.mock.calls[0]?.[1].aborted).toBe(true);
  resume();
  await old;
  expect(repair.getSnapshot()).toMatchObject({
    status: "shown",
    screen: { program: "Door" },
  });
});

test("late tool receipts are attributed to the old screen and its products are discarded", async () => {
  const receipt = {
    provider: "litescrape",
    endpoint: "/walmart/search",
    micro_dollars: 75,
    ms: 10,
    cached: false,
    shared: false,
    ok: false,
    estimated: false,
  };
  let settle = () => {};
  const submitted = new Promise<void>((resolve) => {
    settle = resolve;
  });
  const tools = vi.fn<ToolGateway>(async () => {
    await submitted;
    return { items: ["item"], receipts: [receipt] };
  });
  const repair = createRepair(
    async function* () {
      yield piece("repair");
      yield done;
    },
    tools,
    parser(),
  );
  await repair.startRepair(input);
  const pending = repair.callTool(1, "find_parts", { query: "washer" });
  await repair.startRepair(input);
  settle();
  expect(tools.mock.calls[0]?.[2].aborted).toBe(true);
  expect(await pending).toMatchObject({
    items: [],
    error: { code: "not_approved" },
  });
  expect(repair.getSnapshot().screen?.receipts).toEqual([
    { ...receipt, earlier: true },
  ]);
  tools.mockRejectedValueOnce(new Error("unavailable"));
  expect(
    await repair.callTool(2, "video_moments", {
      task: "tap",
      steps: ["Check"],
    }),
  ).toEqual({
    items: [],
    error: { code: "unavailable", message: "unavailable" },
  });
  expect(tools).toHaveBeenCalledTimes(2);
  expect(repair.getSnapshot().status).toBe("shown");
});

test.each(["invalid", "stop"] as const)(
  "a %s program cannot dispatch a tool",
  async (kind) => {
    const tools = vi.fn(empty);
    const screens = vi.fn<ScreenGateway>(async function* () {
      yield done;
    });
    const repair = createRepair(screens, tools, {
      ...parser(),
      validate: () => ({
        kind,
        approved: [],
        violations: kind === "invalid" ? ["root"] : [],
      }),
    });
    await repair.startRepair(input);
    expect(screens).toHaveBeenCalledTimes(kind === "stop" ? 1 : 2);
    await repair.callTool(1, "find_parts", { query: "washer" });
    expect(tools).not.toHaveBeenCalled();
    expect(repair.getSnapshot().status).toBe(
      kind === "stop" ? "shown" : "failed",
    );
  },
);
