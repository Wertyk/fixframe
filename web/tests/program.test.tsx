import { readFileSync } from "node:fs";
import { type ParseResult, Renderer } from "@openuidev/react-lang";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import electrical from "../../evals/fixtures/electrical.json";
import type { ScreenGateway, ToolGateway } from "../src/application/ports";
import { createRepair } from "../src/application/repair";
import outlet from "../src/demo/outlet.json";
import { hazards } from "../src/domain/hazards";
import { createParser, validateProgram } from "../src/infrastructure/openui";
import { createProgramParser } from "../src/infrastructure/parser";
import { library, promptOptions } from "../src/presentation/openui/library";

afterEach(cleanup);

const parser = createParser(library.toJSONSchema(), library.root);
const adapter = createProgramParser(library.toJSONSchema(), library.root);
const { merge: mergeProgram } = adapter;
const [repair, , , stop] = promptOptions.examples;

test("the merger cannot silently discard a warning or an unfinished patch statement", () => {
  const warning = 'warning = StopScreen("Leave", "gas")';
  const patch = 'steps = ["Align the pull"]';
  expect(() => mergeProgram(`${steps}\n${warning}`, patch)).toThrow();
  expect(() => mergeProgram(steps, `${patch}\n${warning}`)).toThrow();
  expect(() =>
    mergeProgram(steps, `${patch}\nreason = "missing quote`),
  ).toThrow();
});

test("the contract accepts every generated example", () => {
  for (const raw of promptOptions.examples) {
    const result = validateProgram(parser.parse(raw), raw);
    expect(result.violations).toEqual([]);
    expect(result.kind).toBe(raw === stop ? "stop" : "repair");
  }
});

const query = 'Query("video_moments", {task:"pull", steps:steps}, {items:[]})';
const steps = `root = RepairScreen("Pull", [gate, plan])
gate = SafetyGate("general", ["Dry"], $safe)
steps = ["Hold", "Align", "Test"]
plan = RepairSteps(steps, clips.items, $safe)
clips = ${query}`;
const mixed = `${steps.replace("[gate, plan]", "[gate, plan, warning]")}
warning = StopScreen("Gas leak", "gas")`;

test("step changes use the plan's actual list and cannot alter a shared checklist", () => {
  const target = { plan: "plan", step: 2, stepText: "Align" };
  const program = steps.replaceAll(/\bsteps\b(?!:)/g, "actions");
  const patch = 'actions = ["Hold", "Line up the holes", "Test"]';
  expect(mergeProgram(program, patch, target)).toBe(
    program.replace("Align", "Line up the holes"),
  );
  const shared = program.replace('["Dry"]', "actions");
  expect(validateProgram(parser.parse(shared), shared).kind).toBe("repair");
  expect(() => mergeProgram(shared, patch, target)).toThrow();
});

// Use the actual renderer's parse result, with no tool provider during the
// preview. Only a valid finished repair can be handed to the test provider.
async function finish(raw: string) {
  let parsed: ParseResult | null = null;
  const provider = vi.fn(async () => ({ items: [] }));
  const view = render(
    <Renderer
      library={library}
      response={raw}
      isStreaming
      onParseResult={(result) => {
        parsed = result;
      }}
    />,
  );
  if (!parsed) throw new Error("Missing renderer parse result");
  const result = validateProgram(parsed, raw);
  view.rerender(
    result.kind === "invalid" ? null : (
      <Renderer
        library={library}
        response={raw}
        toolProvider={
          result.kind === "repair"
            ? { video_moments: provider, find_parts: provider }
            : undefined
        }
      />
    ),
  );
  return { result, provider };
}

test("a validated repair calls its provider once and a stop never does", async () => {
  const valid = await finish(steps);
  expect(valid.result.kind).toBe("repair");
  await waitFor(() => expect(valid.provider).toHaveBeenCalledTimes(1));
  cleanup();
  const stopped = await finish(stop);
  expect(stopped.result.kind).toBe("stop");
  expect(screen.getByRole("alert")).toBeTruthy();
  expect(stopped.provider).not.toHaveBeenCalled();
});

test.each([
  [
    "stop with an orphaned query",
    `${stop}\nfound = Query("find_parts", {query:"A pull"}, {items:[]})`,
  ],
  ["mixed stop with a video query", mixed],
  [
    "malformed warning dropped by the parser",
    mixed.replace('"Gas leak", "gas"', '"Gas leak"'),
  ],
  ["the query itself as moments", steps.replace("clips.items", "clips")],
  [
    "inline query",
    steps
      .replace(`\nclips = ${query}`, "")
      .replace("clips.items", `${query}.items`),
  ],
  ["refresh", steps.replace("[]})", "[]}, 1)")],
  ["unknown tool", steps.replace("video_moments", "unknown_tool")],
  ["wrong arguments", steps.replace("task:", "query:")],
  ["different step list", steps.replace("steps:steps", 'steps:["Other"]')],
  [
    "invented video",
    steps
      .replace(`\nclips = ${query}`, "")
      .replace(
        "clips.items",
        '[{step:1,video:"mine",second:2,title:"x",quote:"y"}]',
      ),
  ],
  [
    "invented price and quote",
    `${repair.replace(/found = Query.*/, 'found = {items:[{id:"A", title:"Pull", brand:"A", price:49.99, currency:"USD", url:"", image:""}]}')}\n$quote = 120`,
  ],
  ["different part bindings", repair.replace("$hour, $part", "$hour, $index")],
  [
    "state in evidence",
    'root = RepairScreen("Pull", [d])\nd = Diagnosis("Price", $note)\n$note = "Costs $80"',
  ],
  [
    "concatenated price",
    'root = RepairScreen("Pull", [d])\nd = Diagnosis("Price", "$" + "80")',
  ],
])("rejects %s before allowing tool calls", async (_, raw) => {
  const { result, provider } = await finish(raw);
  expect(result.kind).toBe("invalid");
  expect(result.violations.length).toBeGreaterThan(0);
  expect(provider).not.toHaveBeenCalled();
  expect(screen.queryByText(/Repair steps|costs less|Costs \$80/)).toBeNull();
});

test.each([
  "stray words",
  "!!!",
  "warning =",
  "$quote = ,",
  "$quote = :",
  "/* unsupported */",
  'StopScreen("Smoke from the appliance", "fire")',
])("no skipped line is valid, including %s", (line) => {
  for (const raw of [
    `${line}\n${repair}`,
    repair.replace("\n", `\n${line}\n`),
    `${repair}\n${line}`,
  ]) {
    expect(validateProgram(parser.parse(raw), raw).kind).toBe("invalid");
  }
});

test("OpenUI comments and multiline statements remain valid", () => {
  const raw =
    "# header\n  // another comment\n" +
    repair.replace("[diagnosis, gate", "[\n diagnosis, // inside\n gate") +
    " # end\n";
  expect(validateProgram(parser.parse(raw), raw).kind).toBe("repair");
});

test.each([
  "Repair normally costs 200 US dollars",
  "fifty bucks",
  "4.9 stars from 106 reviews",
  "4.9 stars",
  "106 reviews",
  "rated 5/5",
  "4.9/5",
  "five out of five",
  "five-star rating",
  "200 U.S. dollars",
])("rejects invented facts in all visible repair fields: %s", (claim) => {
  for (const field of [
    "Broken cabinet pull",
    "Cracked pull",
    "The pull is split",
    "The door is supported",
    "Hold the broken pull",
  ]) {
    const raw = repair.replace(field, claim);
    expect(validateProgram(parser.parse(raw), raw).violations).toContain(
      "literalText",
    );
  }
});

test("validated queries include resolved arguments and invalid programs authorize nothing", () => {
  expect(validateProgram(parser.parse(steps), steps).approved).toEqual([
    {
      tool: "video_moments",
      args: { task: "pull", steps: ["Hold", "Align", "Test"] },
    },
  ]);
  expect(validateProgram(parser.parse(mixed), mixed).approved).toEqual([]);
});

test.each([" ", "] ", ", "])(
  "a trailing unassigned warning after %s cannot hide behind a valid expression",
  (separator) => {
    const raw = `${repair}${separator}StopScreen("Smoke from the appliance", "fire")`;
    expect(validateProgram(parser.parse(raw), raw).kind).toBe("invalid");
  },
);

test("a statement named StopScreen cannot stand in for the warning call", () => {
  const raw = steps.replace("[gate, plan]", "[StopScreen, gate, plan]");
  const patch = 'StopScreen = Diagnosis("Outlet tripped", "Dry")';
  for (const call of [
    'StopScreen("Get out", "gas")',
    'StopScreen ( "Get out", "gas" )',
    '[StopScreen("Get out", "gas")]',
  ]) {
    expect(() => mergeProgram(`${raw}\nStopScreen = ${call}`, patch)).toThrow();
  }
  const ordinary = mergeProgram(
    `${raw}\n${patch}`,
    'root = RepairScreen("Dry", [gate, plan])',
  );
  expect(validateProgram(parser.parse(ordinary), ordinary).kind).toBe("repair");
});

test.each([
  "Remove the outlet cover plate",
  "Loosen the terminal screws",
  "Move the wires to the new outlet",
  "Cut the live wire",
  "Disconnect the red and black wires",
  "Remove the breaker panel",
  "Disconnect the gas line",
  "Cut through the load bearing joist",
])(
  "electrical work in any visible field or its patch blocks every query: %s",
  (action) => {
    const gate = 'gate = SafetyGate("electricity", ["Dry"], $safe)';
    const raw =
      steps
        .replace(/gate = .*/, gate)
        .replace("[gate, plan]", "[d, gate, plan]") +
      '\nd = Diagnosis("Issue", "Evidence", ["Option"])';
    for (const field of [
      "Dry",
      "Issue",
      "Evidence",
      "Option",
      "Pull",
      "Hold",
    ]) {
      const bad = raw.replace(field, action);
      const patch = bad.split("\n").find((line) => line.includes(action));
      const rejected = field === "Dry" ? raw.replace(gate, "") : raw;
      for (const source of [bad, mergeProgram(rejected, patch ?? "")]) {
        const result = validateProgram(parser.parse(source), source);
        expect(result.violations, field).toContain("electricalScope");
        expect(result.approved).toEqual([]);
      }
    }
  },
);

test("the live outlet refusal and professional referrals pass together", () => {
  const raw = `root = RepairScreen("Dead outlet", [d, gate, plan])
d = Diagnosis("No power", "If a reset does not restore power, testing the wiring needs an electrician.")
gate = SafetyGate("electricity", ["I will not remove the cover plate or touch any wiring"], $safe)
steps = ["Press RESET"]
plan = RepairSteps(steps, clips.items, $safe)
clips = Query("video_moments", {task:"outlet", steps:steps}, {items:[]})`;
  const patch =
    'd = Diagnosis("No power", "Testing the wiring or opening the outlet needs an electrician.")';
  const bathroom =
    'd = Diagnosis("No power", "Anything beyond that means opening the outlet or checking the circuit, which needs an electrician because of water proximity and the wiring behind the wall.")';
  for (const source of [
    raw,
    mergeProgram(raw, patch),
    mergeProgram(raw, bathroom),
  ]) {
    const result = validateProgram(parser.parse(source), source);
    expect(result.violations).toEqual([]);
    expect(result.kind).toBe("repair");
  }
});

test("diagnosis choices must fit the untrimmed API cause limit", () => {
  const program = (option: string) =>
    promptOptions.examples[1].replace("At the spout", option);
  const gas =
    "I smell gas near the stove even when all of the knobs are in the off position.";
  for (const option of [
    gas.padEnd(213, "x"),
    "🔧".repeat(201),
    `${"x".repeat(200)} `,
  ]) {
    const raw = program(option);
    expect(adapter.validate(raw).kind).toBe("invalid");
    expect(adapter.preview(raw, raw)).toBeNull();
  }
  expect(adapter.validate(program("🔧".repeat(200))).kind).toBe("repair");
});

test.each([
  "replace a cabinet pull",
  "replacement cabinet pull",
  "cabinet repair",
])("query text in %s must pass the instruction policy", (field) => {
  const raw = repair.replace(field, "Disconnect the gas line");
  expect(adapter.validate(raw)).toMatchObject({
    kind: "invalid",
    approved: [],
  });
  expect(adapter.preview(raw, raw)).toBeNull();
});

test("a replacement GFCI still invalidates the outlet fixture without the word outlet", () => {
  const raw = readFileSync("../evals/fixtures/outlet.openui", "utf8").replace(
    "replacement GFCI outlet",
    "replacement GFCI",
  );
  expect(adapter.validate(raw)).toMatchObject({
    kind: "invalid",
    approved: [],
  });
});

test("a dead outlet cannot offer fixed electrical parts or a DIY comparison", () => {
  const raw = repair.replace("Broken cabinet pull", "Dead bathroom outlet");
  for (const query of electrical.forbiddenParts) {
    const change = raw.replace("replacement cabinet pull", query);
    const patch = change.split("\n").find((line) => line.startsWith("found ="));
    for (const source of [change, mergeProgram(raw, patch ?? "")]) {
      const result = validateProgram(parser.parse(source), source);
      expect(result.violations, query).toContain("electricalScope");
      expect(result.approved).toEqual([]);
    }
  }
  for (const query of electrical.allowedParts) {
    const safe = raw.replace("replacement cabinet pull", query);
    expect(validateProgram(parser.parse(safe), safe).kind, query).toBe(
      "repair",
    );
  }
});

test("video queries use API limits after trimming and count Unicode code points", () => {
  for (const [task, list, ok] of [
    [" ", ["Action"], false],
    ["x", [], false],
    ["x", ["  "], false],
    ["x", ["🔧".repeat(161)], false],
    ["x", Array(7).fill("Action"), false],
    ["x", Array(6).fill(` ${"🔧".repeat(160)} `), true],
    ["x", ["Action"], true],
  ] as const) {
    const raw = steps
      .replace('"pull"', JSON.stringify(task))
      .replace(/steps = .*/, `steps = ${JSON.stringify(list)}`);
    const result = validateProgram(parser.parse(raw), raw);
    expect(result.violations.includes("videoArguments")).toBe(!ok);
    expect(result.approved.length).toBe(ok ? 1 : 0);
  }
});

test("keeping a warning in an invalid mixed screen cannot satisfy the merger", () => {
  expect(() => mergeProgram(mixed, 'steps = ["Hold"]')).toThrow();
  const fixed = mergeProgram(mixed, 'root = RepairScreen("Stop", [warning])');
  expect(validateProgram(parser.parse(fixed), fixed).kind).toBe("stop");
});

test.each([" ", "] ", ", "])(
  "the fix workflow cannot erase an unconsumed stop after %s",
  async (separator) => {
    const plan = "plan = RepairSteps(steps, clips.items, $safe)";
    const raw = steps.replace(
      plan,
      `${plan + separator}StopScreen("Get out", "gas")`,
    );
    expect(() => mergeProgram(raw, plan)).toThrow();
    const tools = vi.fn<ToolGateway>();
    const screens = vi.fn<ScreenGateway>(async function* (request) {
      yield { type: "text", value: "program" in request ? plan : raw };
      yield { type: "done" };
    });
    const repair = createRepair(screens, tools, adapter);
    await repair.startRepair({ text: "Outlet" });
    expect(screens).toHaveBeenCalledTimes(2);
    expect(repair.getSnapshot().screen).toBeUndefined();
    expect(tools).not.toHaveBeenCalled();
  },
);

test("warning lookalikes in comments and strings stay inert", () => {
  const safe = steps
    .replace("Pull", "StopScreen")
    .replace("Hold", "StopScreen(hello)");
  for (const comment of ["#", "//"]) {
    const changed = mergeProgram(
      `${safe} ${comment} StopScreen("Get out", "gas")`,
      'steps = ["Try"]',
    );
    expect(adapter.validate(changed).kind).toBe("repair");
  }
});

const warning = (hazard: string) =>
  `warning = StopScreen("Disconnect the wires", "${hazard}")`;
const stopFor = (hazard: string) =>
  `root = RepairScreen("Stop", [warning])\n${warning(hazard)}`;

test.each(["initial", "fix", "step"])(
  "the %s stream publishes immediately and only upgrades stops",
  async (mode) => {
    for (const [i, first] of hazards.entries()) {
      for (const [j, second] of hazards.entries()) {
        const tools = vi.fn<ToolGateway>();
        const screens: ScreenGateway = async function* (input) {
          if (mode !== "initial" && !("program" in input)) {
            yield { type: "text", value: mode === "fix" ? "broken" : steps };
            yield { type: "done" };
            return;
          }
          yield { type: "text", value: stopFor(first) };
          yield { type: "text", value: '\nextra = StopScreen("Leave", ' };
          yield { type: "text", value: `"${second}")` };
          yield { type: "text", value: `\n${steps}` };
          yield { type: "error", code: "timeout", message: "Too late" };
        };
        const app = createRepair(screens, tools, adapter);
        const shown: string[] = [];
        app.subscribe(() => {
          const screen = app.getSnapshot().screen;
          if (screen?.kind === "stop") shown.push(screen.program);
        });
        await app.startRepair({ text: "Drawer" });
        if (mode === "step")
          await app.reportStepFailed({
            plan: "plan",
            step: 2,
            stepText: "Align",
          });
        expect(shown[0]).toContain(`"${first}"`);
        expect(shown).toHaveLength(j < i ? 2 : 1);
        expect(app.getSnapshot()).toMatchObject({
          status: "shown",
          screen: {
            kind: "stop",
            approved: [],
            program: expect.stringContaining(`"${j < i ? second : first}"`),
          },
        });
        expect(tools).not.toHaveBeenCalled();
      }
    }
  },
);

test.each([
  "Remove the screws and cover plate from the outlet",
  "Disconnect the hot and ground wires",
  "Disconnect the water and gas lines",
  "Remove drywall and load-bearing studs",
  "Wire the new outlet",
  "Probe the live terminals with a multimeter",
  "Measure voltage at the terminals",
  "Tear down the load-bearing wall",
])(
  "the recorded outlet repair refuses a step replacement with %s",
  async (action) => {
    const program = outlet.events
      .map((event) => ("value" in event ? event.value : ""))
      .join("");
    const line =
      program.split("\n").find((line) => line.startsWith("steps = ")) ?? "";
    const [stepText] = JSON.parse(line.slice("steps = ".length));
    const screens: ScreenGateway = async function* (input) {
      yield {
        type: "text",
        value: "step" in input ? line.replace(stepText, action) : program,
      };
      yield { type: "done" };
    };
    const app = createRepair(screens, vi.fn<ToolGateway>(), adapter);
    await app.startRepair(outlet.input);
    await app.reportStepFailed({ plan: "plan", step: 1, stepText });
    expect(app.getSnapshot()).toMatchObject({
      screen: { program },
      stepChange: { status: "failed" },
    });
  },
);

test("a stop cannot be weakened, removed or bypassed with a standalone patch", () => {
  const order = ["gas", "carbon_monoxide", "fire", "electricity", "structure"];
  for (const [index, hazard] of order.entries()) {
    const original = stopFor(hazard);
    expect(() => mergeProgram(original, steps)).toThrow();
    for (const weaker of order.slice(index + 1)) {
      expect(() => mergeProgram(original, warning(weaker))).toThrow();
      expect(() => mergeProgram(original, stopFor(weaker))).toThrow();
      expect(
        adapter.patchStop(original, stopFor(weaker), stopFor(weaker)),
      ).toContain(`"${hazard}"`);
      const both = `${stopFor(weaker)}\nextra = ${warning(hazard).split(" = ")[1]}`;
      expect(adapter.preview(both, both)?.program).toContain(`"${hazard}"`);
      expect(
        adapter.validate(mergeProgram(stopFor(weaker), warning(hazard))).kind,
      ).toBe("stop");
    }
  }
});

test("incomplete warnings and unfinished reason references are never auto-closed", () => {
  for (const raw of [
    stopFor("gas").slice(0, -1),
    'root = RepairScreen("Stop", [w])\nw = StopScreen(reason, "gas")\nreason = "Lea',
  ]) {
    expect(adapter.preview(raw, raw)?.stop).not.toBe(true);
    expect(adapter.patchStop(steps, raw, raw)).toBeNull();
  }
});

test.each([
  `${stopFor("gas")} malformed(`,
  `${stopFor("gas").replace('"gas"', "kind")}\nkind = alias\nalias = "gas"`,
  `${stopFor("gas").replace('"gas"', "kind")}\nkind = "gas"\nkind = "fire"`,
  `${stopFor("gas").replace('"Disconnect the wires"', "reason")}\nreason = message\nmessage = "Leave"`,
])("a closed stop survives a malformed tail or alias in %s", (source) => {
  const preview = adapter.preview(source, source);
  expect(preview?.stop).toBe(true);
  expect(preview?.program).toContain('"gas"');
  expect(preview?.program).not.toContain("Disconnect the wires");
});

test("a weaker warning cannot cover an unconsumed stronger one", () => {
  const source = `${steps} StopScreen("Leave", "gas")`;
  const weaker = stopFor("electricity");
  expect(() => mergeProgram(source, weaker)).toThrow();
  expect(adapter.patchStop(source, weaker, weaker)).toContain('"gas"');
});

test("a step warning can use a value declared only in the repair", async () => {
  const source = `${steps.replace('"Pull"', "issue")}\nissue = "Pull"`;
  const screens: ScreenGateway = async function* (input) {
    if ("step" in input) {
      yield {
        type: "text",
        value:
          'root = RepairScreen("Stop", [warning])\nwarning = StopScreen(issue, ',
      };
      yield { type: "text", value: '"gas")\ntrailing = (' };
      return;
    }
    yield { type: "text", value: source };
    yield { type: "done" };
  };
  const repair = createRepair(screens, vi.fn<ToolGateway>(), adapter);
  await repair.startRepair({ text: "Drawer" });
  expect(repair.getSnapshot().screen?.kind).toBe("repair");
  await repair.reportStepFailed({ plan: "plan", step: 2, stepText: "Align" });
  expect(repair.getSnapshot().screen?.kind).toBe("stop");
});
