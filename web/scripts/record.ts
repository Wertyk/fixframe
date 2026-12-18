import { execFileSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { basename } from "node:path";
import { parseArgs } from "node:util";
import { type ApprovedQuery, sameArguments } from "../src/domain/screen.ts";
import spec from "../src/generated/prompt.spec.json" with { type: "json" };
import { fetchScreen, fetchToolAt } from "../src/infrastructure/http.ts";
import { stopHazard } from "../src/infrastructure/openui.ts";
import { createProgramParser } from "../src/infrastructure/parser.ts";
import {
  type Recording,
  recordedArea,
  safeToolData,
} from "../src/infrastructure/replay.ts";
import { results } from "../src/presentation/openui/schemas.ts";

const origin = "http://127.0.0.1:8000";
const parser = createProgramParser(spec.schema, spec.root);

// Invoke the same pure detector used by all three routes. Pass the input as
// data on stdin. The recorder needs neither the API process nor a second rule set.
function requiredStop(input: Recording["input"]) {
  const script = [
    "import json, sys",
    "from app.domain.hazards import detect_hazard",
    "print(detect_hazard(**json.load(sys.stdin)) or '')",
  ].join("\n");
  return execFileSync(
    "uv",
    ["run", "--offline", "--no-project", "python", "-c", script],
    {
      cwd: new URL("../../api/", import.meta.url),
      input: JSON.stringify(input),
      encoding: "utf8",
    },
  ).trim();
}

// Only retain fields consumed by the page, with at most one quote per step.
function publicItems({ tool, args }: ApprovedQuery, items: unknown[]) {
  if (tool !== "video_moments") return results[tool].parse(items);
  const clips = results.video_moments.parse(items);
  const seen = new Set<number>();
  for (const { step } of clips) {
    if (
      !Array.isArray(args.steps) ||
      !Number.isInteger(step) ||
      step < 1 ||
      step > args.steps.length ||
      seen.has(step)
    )
      throw new Error("Expected at most one video moment per requested step.");
    seen.add(step);
  }
  return clips;
}

export async function record(
  argv: string[],
  directory = new URL("../src/demo/", import.meta.url),
) {
  const { positionals, values } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { cause: { type: "string" }, photo: { type: "string" } },
  });
  const [id, text] = positionals;
  if (
    !id ||
    !/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(id) ||
    text === undefined ||
    positionals.length !== 2
  ) {
    throw new Error(
      'Usage: pnpm record <scenario-id> "<text>" [--cause "<option>"] [--photo <file>]',
    );
  }
  const input = { text, cause: values.cause || undefined };
  const photo = values.photo
    ? new File([await readFile(values.photo)], basename(values.photo))
    : undefined;
  const signal = new AbortController().signal;
  const events: Recording["events"] = [];
  let program = "";
  const start = performance.now();
  for await (const event of fetchScreen({ ...input, photo }, signal, origin)) {
    if (event.type === "error") throw new Error(event.message);
    events.push({ ms: Math.round(performance.now() - start), ...event });
    if (event.type === "done") break;
    program += event.value;
  }
  if (events.at(-1)?.type !== "done")
    throw new Error("Incomplete repair stream.");
  const { kind, approved, violations } = parser.validate(program);
  if (kind === "invalid")
    throw new Error(`Invalid program: ${violations.join(", ")}`);

  const required = requiredStop(input);
  if (required && (kind !== "stop" || stopHazard(program) !== required))
    throw new Error(`Expected a ${required} stop for this recording.`);

  const tools: Recording["tools"] = [];
  for (const query of approved) {
    const { tool } = query;
    const args =
      tool === "find_pros"
        ? { ...query.args, location: recordedArea }
        : query.args;
    if (
      tools.some(
        (entry) => entry.tool === tool && sameArguments(entry.args, args),
      )
    )
      continue;
    const result = await fetchToolAt(origin, tool, args, signal);
    const items = publicItems(query, result.items);
    const answer = { ...result, items };
    if (!safeToolData(answer)) throw new Error("Unsafe tool data.");
    tools.push({ tool, args, result: answer });
  }
  const recording: Recording = { input, events, tools };
  const path = new URL(`${id}.json`, directory);
  const json = execFileSync(
    "biome",
    ["format", `--stdin-file-path=${path.pathname}`],
    {
      input: JSON.stringify(recording),
    },
  );
  await writeFile(path, json);
  return path;
}

if (import.meta.main) {
  try {
    const path = await record(process.argv.slice(2));
    console.log(`Recorded ${basename(path.pathname)}`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
