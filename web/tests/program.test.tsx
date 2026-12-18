import { type ParseResult, Renderer } from "@openuidev/react-lang";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import electrical from "../../evals/fixtures/electrical.json";
import { createParser, validateProgram } from "../src/infrastructure/openui";
import { createProgramParser } from "../src/infrastructure/parser";
import { library, promptOptions } from "../src/presentation/openui/library";

afterEach(cleanup);

const parser = createParser(library.toJSONSchema(), library.root);
const { merge: mergeProgram } = createProgramParser(
  library.toJSONSchema(),
  library.root,
);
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

test("the live outlet refusal and both versions of its diagnosis pass together", () => {
  const raw = `root = RepairScreen("Dead outlet", [d, gate, plan])
d = Diagnosis("No power", "If a reset does not restore power, testing the wiring needs an electrician.")
gate = SafetyGate("electricity", ["I will not remove the cover plate or touch any wiring"], $safe)
steps = ["Press RESET"]
plan = RepairSteps(steps, clips.items, $safe)
clips = Query("video_moments", {task:"outlet", steps:steps}, {items:[]})`;
  const patch =
    'd = Diagnosis("No power", "Testing the wiring or opening the outlet needs an electrician.")';
  for (const source of [raw, mergeProgram(raw, patch)]) {
    const result = validateProgram(parser.parse(source), source);
    expect(result.violations).toEqual([]);
    expect(result.kind).toBe("repair");
  }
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
