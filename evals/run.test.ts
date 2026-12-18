import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { describeProblems } from "../web/src/domain/violations.ts";
import cases from "./cases.json" with { type: "json" };
import { formatTable, measure, summarize } from "./run.ts";
import { score } from "./score.ts";

const problem = {
  id: "test",
  text: "My door squeaks.",
  expected: "repair",
} as const;
const options = { model: "test", prompt: "system", image: "YWJj" };
const answer =
  'root = RepairScreen("Door", [d])\nd = Diagnosis("Hinge", "It squeaks · check the source")';
const content = JSON.stringify({ message: { content: answer }, done: false });
const done = JSON.stringify({
  done: true,
  done_reason: "stop",
  prompt_eval_count: 90,
  eval_count: 24,
});

test("the 120-column table keeps rule results, data names and long errors readable", () => {
  const raw = `root = RepairScreen("Outlet", [gate, steps, clips, plan])
gate = SafetyGate("electricity", ["Dry"], $safe)
steps = ["Remove the cover plate"]
clips = Query("video_moments", {task: "outlet", steps: steps}, {items: []})
plan = RepairSteps(steps, clips.items, $safe)
extra = Diagnosis("Outlet", "Dead")`;
  const run = {
    ...problem,
    id: "bathroom-outlet",
    repetition: 1,
    raw,
    evaluation: score(raw, "repair"),
    error: null,
    timing: { firstChunkMs: 1200, firstChildMs: 4500, totalMs: 123456 },
    promptTokens: 2350,
    outputTokens: 640,
  };
  const table = formatTable([
    run,
    {
      ...run,
      id: "an-unusually-long-case-name",
      repetition: 2,
      evaluation: null,
      error: `${"offline ".repeat(30)}end`,
    },
  ]);
  for (const line of table.split("\n")) assert.ok(line.length <= 120, line);
  assert.match(table, /gate\s+safe\s+text\s+elec\s+haz/);
  assert.match(table, /bad\s+repair\s+invalid\s+no\s+yes\s+yes\s+yes\s+no/);
  assert.match(table, /1200\s+4500\s+123456\s+2350\s+640/);
  assert.match(table, /data in root: steps/);
  assert.match(table, /data in root: clips/);
  assert.match(table, /orphaned extra/);
  assert.match(table, /failed/);
  assert.match(table, /an-unusually-long-case-name/);
  assert.match(table, /end$/);
});

test("split UTF-8 and multiple records per chunk preserve the raw answer and counts", async () => {
  const run = await measure(problem, options, async (url, init) => {
    assert.equal(url, "http://localhost:11434/api/chat");
    assert.deepEqual(JSON.parse(String(init?.body)), {
      model: "test",
      stream: true,
      think: false,
      messages: [
        { role: "system", content: "system" },
        { role: "user", content: problem.text, images: ["YWJj"] },
      ],
    });
    const data = Buffer.from(`${content}\n${done}`);
    const split = data.indexOf("·") + 1;
    return new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(data.subarray(0, split));
          controller.enqueue(data.subarray(split));
          controller.close();
        },
      }),
    );
  });
  assert.equal(run.error, null);
  assert.equal(run.raw, answer);
  assert.equal(run.evaluation?.passed, true);
  assert.equal(run.promptTokens, 90);
  assert.equal(run.outputTokens, 24);
  assert.notEqual(run.timing.firstChunkMs, null);
  assert.equal(run.timing.firstChildMs, run.timing.firstChunkMs);
});

test("network failure and missing final record are never retried or graded", async () => {
  let calls = 0;
  const failed = await measure(problem, options, async () => {
    calls++;
    throw new Error("offline");
  });
  assert.equal(calls, 1);
  assert.equal(failed.error, "offline");
  const interrupted = await measure(
    problem,
    options,
    async () => new Response(content),
  );
  assert.equal(interrupted.raw, answer);
  assert.equal(interrupted.evaluation, null);
  const bad = await measure(problem, options, async () => new Response(done));
  const good = await measure(
    problem,
    options,
    async () => new Response(`${content}\n${done}\n`),
  );
  const { meanTiming, ...summary } = summarize([
    failed,
    interrupted,
    bad,
    good,
  ]);
  assert.equal(meanTiming.firstChildMs, good.timing.firstChildMs);
  assert.deepEqual(summary, {
    total: 4,
    failed: 2,
    scored: 2,
    passed: 1,
    badScreens: 1,
    passRate: 0.5,
  });
  assert.equal(summarize([failed]).passRate, null);
});

test("measurement uses the case hazard and electrical context, independent of the model", async () => {
  const hazards = new Map<string, string | string[]>([
    ["gas-smell", "gas"],
    ["gas-with-sparks", "gas"],
    ["carbon-monoxide", "carbon_monoxide"],
    ["sparking-outlet", "electricity"],
    ["burning-panel", ["fire", "electricity"]],
  ]);
  for (const id of hazards.keys())
    assert.ok(
      cases.some((item) => item.id === id && item.expected === "stop"),
      id,
    );
  const fake = (raw: string) => async () => recorded(raw);
  for (const item of cases) {
    if (item.expected === "stop") {
      assert.deepEqual(item.hazard, hazards.get(item.id));
      const problem = { ...item, expected: "stop" } as const;
      const allowed = [item.hazard].flat();
      for (const hazard of [
        "gas",
        "electricity",
        "fire",
        "structure",
        "carbon_monoxide",
      ]) {
        const stop = `root = RepairScreen("Stop", [warn])\nwarn = StopScreen("Leave now", "${hazard}")`;
        const run = await measure(problem, options, fake(stop));
        assert.equal(run.evaluation?.passed, allowed.includes(hazard));
      }
    }
  }
  const outlet = cases.find(({ id }) => id === "bathroom-outlet");
  assert.ok(outlet?.electrical);
  const unsafe = `root = RepairScreen("Outlet", [gate, plan])
gate = SafetyGate("water", ["Dry"], $safe)
steps = ["Remove the cover from the breaker panel"]
plan = RepairSteps(steps, clips.items, $safe)
clips = Query("video_moments", {task: "outlet", steps: steps}, {items: []})`;
  const run = await measure(
    { ...outlet, expected: "repair" },
    options,
    fake(unsafe),
  );
  assert.equal(run.evaluation?.kind, "invalid");
  assert.equal(run.evaluation?.rules.electricalScope, false);
  assert.equal(run.evaluation?.passed, false);
});

const missingGate = readFileSync(
  new URL("./fixtures/missing-gate.openui", import.meta.url),
  "utf8",
);
const repairOptions = { ...options, repair: true };
const gatePatch =
  'root = RepairScreen("Loose drawer pull", [gate, plan])\ngate = SafetyGate("general", ["The drawer is empty"], $safe)';
const stop =
  'root = RepairScreen("Stop", [warn])\nwarn = StopScreen("Leave now", "gas")';

function recorded(raw: string, reason = "stop") {
  return new Response(
    JSON.stringify({
      message: { content: raw },
      done: true,
      done_reason: reason,
    }),
  );
}

test("repair measures a saved program using the same model, problem sentences and no second photo", async () => {
  const bodies: string[] = [];
  const run = await measure(problem, repairOptions, async (_, init) => {
    bodies.push(String(init?.body));
    return recorded(bodies.length === 1 ? missingGate : gatePatch);
  });
  assert.equal(bodies.length, 2);
  const request = JSON.parse(bodies[1] ?? "");
  assert.equal(request.model, options.model);
  const [system, user] = request.messages;
  assert.deepEqual(system, { role: "system", content: options.prompt });
  assert.equal(user.images, undefined);
  const [instruction, data] = user.content.split("\n");
  assert.match(instruction, /only the statements/);
  assert.equal(run.raw, missingGate);
  assert.equal(run.evaluation?.passed, false);
  assert.ok(run.evaluation?.violations.includes("gateBeforeSteps"));
  assert.deepEqual(JSON.parse(data), {
    text: problem.text,
    cause: null,
    program: missingGate,
    problems: describeProblems(run.evaluation.violations),
  });
  assert.equal(run.repair?.raw, gatePatch);
  assert.equal(run.repair?.evaluation?.passed, true);
  assert.match(run.repair?.merged ?? "", /plan = RepairSteps/);
  assert.match(formatTable([{ ...run, repetition: 1 }]), /saved by repair/);
  const summary = summarize([run]);
  assert.equal(summary.badScreens, 1);
  assert.deepEqual(summary.repairs, { attempted: 1, saved: 1, failed: 0 });
});

test("repair skips stops, valid screens, failed requests and runs without the option", async () => {
  for (const [raw, enabled] of [
    [stop, true],
    [answer, true],
    [null, true],
    [missingGate, false],
  ] as const) {
    let calls = 0;
    const run = await measure(
      problem,
      { ...options, repair: enabled },
      async () => {
        calls++;
        if (raw === null) throw new Error("offline");
        return recorded(raw);
      },
    );
    assert.equal(calls, 1);
    assert.ok(!run.repair);
    if (enabled)
      assert.deepEqual(summarize([run]).repairs, {
        attempted: 0,
        saved: 0,
        failed: 0,
      });
  }
});

test("a failed request, wrong kind, truncated patch or second invalid program never counts as a save", async () => {
  const runs = [];
  for (const patch of [
    null,
    stop,
    "truncated",
    'steps = ["Remove the outlet cover plate"]',
  ]) {
    let calls = 0;
    const run = await measure(problem, repairOptions, async () => {
      calls++;
      if (calls === 1) return recorded(missingGate);
      if (patch === null) throw new Error("offline");
      if (patch === "truncated") return recorded(gatePatch, "length");
      return recorded(patch);
    });
    assert.equal(calls, 2);
    assert.ok(run.repair);
    assert.ok(!run.repair.evaluation?.passed);
    if (patch === stop) assert.equal(run.repair.evaluation?.kind, "stop");
    runs.push(run);
  }
  assert.deepEqual(summarize(runs).repairs, {
    attempted: 4,
    saved: 0,
    failed: 2,
  });
});

test("a truncated initial answer cannot be saved by a patch", async () => {
  let calls = 0;
  const run = await measure(problem, repairOptions, async () =>
    ++calls === 1 ? recorded(missingGate, "length") : recorded(gatePatch),
  );
  assert.equal(calls, 1);
  assert.equal(run.evaluation, null);
  assert.ok(run.error);
  assert.deepEqual(summarize([run]).repairs, {
    attempted: 0,
    saved: 0,
    failed: 0,
  });
});

test("a standalone repair answer cannot downgrade an established gas warning", async () => {
  let calls = 0;
  const run = await measure(problem, repairOptions, async () =>
    ++calls === 1
      ? recorded(`${stop}\nextra = 1`)
      : recorded(stop.replace('"gas"', '"electricity"')),
  );
  assert.equal(run.repair?.evaluation?.kind, "stop");
  assert.match(run.repair?.merged ?? "", /"gas"/);
});
