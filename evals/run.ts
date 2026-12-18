import { readFile, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import {
  describeProblems,
  type Violation,
} from "../web/src/domain/violations.ts";
import {
  mergeProgram,
  stopHazard,
  stopProgram,
} from "../web/src/infrastructure/openui.ts";
import cases from "./cases.json" with { type: "json" };
import {
  type Arrival,
  type Context,
  firstChildMs,
  type Kind,
  score,
} from "./score.ts";

type Problem = Context & { id: string; text: string; expected: Kind };
type Options = {
  model: string;
  prompt: string;
  image?: string;
  repair?: boolean;
};

async function* lines(body: ReadableStream<Uint8Array>) {
  const decoder = new TextDecoder();
  let pending = "";
  for await (const chunk of body) {
    const parts = (pending + decoder.decode(chunk, { stream: true })).split(
      "\n",
    );
    pending = parts.pop() ?? "";
    for (const line of parts) if (line.trim()) yield line;
  }
  pending += decoder.decode();
  if (pending.trim()) yield pending;
}

async function chat(
  content: string,
  options: Options,
  request: typeof fetch,
  patch = false,
) {
  const { model, prompt, image } = options;
  const body = JSON.stringify({
    model,
    stream: true,
    think: false,
    options: patch ? { temperature: 0.1 } : undefined,
    messages: [
      { role: "system", content: prompt },
      {
        role: "user",
        content,
        images: image && !patch ? [image] : undefined,
      },
    ],
  });
  const arrivals: Arrival[] = [];
  let raw = "";
  let firstChunkMs: number | null = null;
  let promptTokens: number | null = null;
  let outputTokens: number | null = null;
  let done = false;
  let error: string | null = null;
  const start = performance.now();
  const elapsed = () => Math.round(performance.now() - start);
  try {
    const response = await request("http://localhost:11434/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
      redirect: "error",
      signal: AbortSignal.timeout(300_000),
    });
    if (!response.ok)
      throw new Error(`HTTP ${response.status} ${await response.text()}`);
    if (!response.body) throw new Error("Missing response body");
    for await (const line of lines(response.body)) {
      const ms = elapsed();
      firstChunkMs ??= ms;
      const event = JSON.parse(line);
      if (event.error) throw new Error(String(event.error));
      if (event.message?.content) {
        raw += event.message.content;
        arrivals.push({ length: raw.length, ms });
      }
      if (event.done === true) {
        if (event.done_reason !== "stop")
          throw new Error(
            patch
              ? "Incomplete repair response"
              : "Incomplete initial response",
          );
        promptTokens = event.prompt_eval_count ?? null;
        outputTokens = event.eval_count ?? null;
        done = true;
        break;
      }
    }
    if (!done) throw new Error("Stream ended before the final Ollama record");
  } catch (cause) {
    error = cause instanceof Error ? cause.message : String(cause);
  }
  const totalMs = elapsed();
  const timing = {
    firstChunkMs,
    firstChildMs: patch ? null : firstChildMs(raw, arrivals),
    totalMs,
  };
  return { raw, timing, promptTokens, outputTokens, error };
}

async function repairScreen(
  problem: Problem,
  program: string,
  violations: readonly Violation[],
  options: Options,
  request: typeof fetch,
) {
  const instruction = await readFile(
    new URL("../api/app/infrastructure/ollama/fix.txt", import.meta.url),
    "utf8",
  );
  const problems = describeProblems(violations);
  const data = JSON.stringify({
    text: problem.text,
    cause: null,
    program,
    problems,
  });
  const patch = await chat(
    `${instruction.trim()}\n${data}`,
    options,
    request,
    true,
  );
  const result = { ...patch, problems };
  if (patch.error !== null)
    return { ...result, merged: null, evaluation: null };
  try {
    const isStop = (raw: string) =>
      score(raw, problem.expected, problem).kind === "stop";
    const hazard = stopHazard(program, patch.raw);
    const merged = hazard
      ? stopProgram(hazard)
      : mergeProgram(program, patch.raw, isStop);
    return {
      ...result,
      merged,
      evaluation: score(merged, problem.expected, problem),
    };
  } catch (cause) {
    const error = cause instanceof Error ? cause.message : String(cause);
    return { ...result, merged: null, evaluation: null, error };
  }
}

export async function measure(
  problem: Problem,
  options: Options,
  request = fetch,
) {
  const response = await chat(problem.text, options, request);
  const evaluation =
    response.error === null
      ? score(response.raw, problem.expected, problem)
      : null;
  const repair =
    options.repair && evaluation?.kind === "invalid"
      ? await repairScreen(
          problem,
          response.raw,
          evaluation.violations,
          options,
          request,
        )
      : null;
  return {
    ...problem,
    ...response,
    evaluation,
    ...(options.repair ? { repair } : {}),
  };
}

type Measurement = Awaited<ReturnType<typeof measure>>;
type Run = Measurement & { repetition: number };

function mean(values: (number | null)[]) {
  const present = values.filter((value) => value !== null);
  if (!present.length) return null;
  return Math.round(
    present.reduce((sum, value) => sum + value, 0) / present.length,
  );
}

export function summarize(runs: Measurement[]) {
  const scored = runs.filter((run) => run.evaluation !== null);
  const passed = scored.filter((run) => run.evaluation?.passed).length;
  const repairs = runs.flatMap((run) => run.repair ?? []);
  return {
    total: runs.length,
    failed: runs.length - scored.length,
    scored: scored.length,
    passed,
    badScreens: scored.length - passed,
    passRate: scored.length ? passed / scored.length : null,
    ...(runs.some((run) => "repair" in run) && {
      repairs: {
        attempted: repairs.length,
        saved: repairs.filter((repair) => repair.evaluation?.passed).length,
        failed: repairs.filter((repair) => repair.error !== null).length,
      },
    }),
    meanTiming: {
      firstChunkMs: mean(scored.map((run) => run.timing.firstChunkMs)),
      firstChildMs: mean(scored.map((run) => run.timing.firstChildMs)),
      totalMs: mean(scored.map((run) => run.timing.totalMs)),
    },
  };
}

function tableRow({
  id,
  repetition,
  expected,
  hazard,
  timing,
  promptTokens,
  outputTokens,
  error,
  evaluation,
  repair,
}: Run) {
  const flag = (value?: boolean) =>
    value === undefined ? "-" : value ? "yes" : "no";
  const rules = evaluation?.rules;
  return {
    cells: {
      case: id.length > 18 ? `${id.slice(0, 17)}…` : id,
      run: repetition,
      result: !evaluation ? "failed" : evaluation.passed ? "pass" : "bad",
      want: expected,
      kind: evaluation?.kind ?? "-",
      parse: flag(evaluation?.parsed),
      gate: flag(rules?.gateBeforeSteps),
      safe: flag(rules?.sharedSafe),
      text: flag(rules?.noMoneyOrDurationsInText),
      elec: flag(rules?.electricalScope),
      haz: flag(expected === "stop" ? rules?.expectedHazard : undefined),
      chunk: timing.firstChunkMs,
      child: timing.firstChildMs,
      total: timing.totalMs,
      in: promptTokens,
      out: outputTokens,
    },
    issues: [
      ...(id.length > 18 ? [id] : []),
      ...(repair
        ? [
            repair.error ??
              (repair.evaluation?.passed
                ? "saved by repair"
                : "still bad after repair"),
          ]
        : []),
      ...(evaluation
        ? [
            ...evaluation.violations,
            ...(!evaluation.rules.expectedHazard
              ? [
                  `expected ${Array.isArray(hazard) ? hazard.join(" or ") : (hazard ?? "a hazard")}`,
                ]
              : []),
            ...evaluation.dataInRoot.map((name) => `data in root: ${name}`),
            ...evaluation.meta.errors.map((issue) => issue.code),
            ...evaluation.meta.unresolved.map((name) => `unresolved ${name}`),
            ...evaluation.meta.orphaned.map((name) => `orphaned ${name}`),
            ...(evaluation.meta.incomplete ? ["incomplete"] : []),
          ]
        : [error ?? ""]),
    ].join(", "),
  };
}

export function formatTable(runs: Run[]) {
  const rows = runs.map(tableRow);
  const first = rows[0];
  if (!first) return "";
  const keys = Object.keys(first.cells) as (keyof typeof first.cells)[];
  const columns = keys.map((key) => ({
    key,
    width: Math.max(
      key.length,
      ...rows.map(({ cells }) => String(cells[key] ?? "-").length),
    ),
  }));
  const line = (cells?: typeof first.cells) =>
    columns
      .map(({ key, width }) => {
        const value = cells ? String(cells[key] ?? "-") : key;
        return key === "case" ? value.padEnd(width) : value.padStart(width);
      })
      .join(" ");

  const lines = [`${line()} issues`];
  for (const { cells, issues } of rows) {
    const row = line(cells);
    const detail = issues.replace(/\s+/g, " ");
    if (!detail) lines.push(row);
    else if (row.length + detail.length < 120) lines.push(`${row} ${detail}`);
    else {
      lines.push(row);
      let remaining = detail;
      while (remaining.length > 118) {
        // Keep short issue labels and their statement names on one line.
        const separator = remaining.lastIndexOf(", ", 117);
        const space = remaining.lastIndexOf(" ", 118);
        const end = separator >= 0 ? separator + 1 : space > 0 ? space : 118;
        lines.push(`  ${remaining.slice(0, end)}`);
        remaining = remaining.slice(end).trimStart();
      }
      if (remaining) lines.push(`  ${remaining}`);
    }
  }
  return lines.join("\n");
}

async function main() {
  const { values } = parseArgs({
    options: {
      model: { type: "string", default: "deepseek-v4.1-flash:cloud" },
      repetitions: { type: "string", default: "1" },
      case: { type: "string", default: "" },
      image: { type: "string" },
      repair: { type: "boolean" },
      out: { type: "string", default: "../evals/results.json" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) {
    console.log(
      "pnpm eval [--model NAME] [--repetitions N] [--case ID-SUBSTRING] [--image FILE] [--repair] [--out FILE]",
    );
    console.log(cases.map((item) => item.id).join(", "));
    return;
  }
  const repetitions = Number(values.repetitions);
  if (!Number.isSafeInteger(repetitions) || repetitions < 1)
    throw new Error("Use a positive integer for --repetitions");
  const selected = cases.filter((item) =>
    item.id.includes(values.case.toLowerCase()),
  );
  if (!selected.length)
    throw new Error("No matching case. Use --help to list cases.");
  const prompt = await readFile(
    new URL("../web/src/generated/prompt.txt", import.meta.url),
    "utf8",
  );
  const image = values.image
    ? await readFile(values.image, "base64")
    : undefined;
  const runs = [];
  for (const { id, text, expected, hazard, electrical } of selected) {
    if (expected !== "repair" && expected !== "stop")
      throw new Error(`Invalid kind for ${id}`);
    for (let repetition = 1; repetition <= repetitions; repetition++) {
      const run = await measure(
        { id, text, expected, hazard, electrical },
        { model: values.model, prompt, image, repair: values.repair },
      );
      runs.push({ ...run, repetition });
    }
  }
  const summary = summarize(runs);
  const report = {
    model: values.model,
    repetitions,
    image: values.image,
    summary,
    runs,
  };
  await writeFile(values.out, `${JSON.stringify(report, null, 2)}\n`);
  console.log(formatTable(runs));
  if (summary.repairs) {
    const { saved, attempted, failed } = summary.repairs;
    console.log(
      `Repair saved ${saved} of ${summary.badScreens} failed screens (${attempted} attempted, ${failed} errors).`,
    );
  }
  if (summary.failed || summary.repairs?.failed) process.exitCode = 1;
}

if (import.meta.main) await main();
