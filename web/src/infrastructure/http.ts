import { z } from "zod";
import type {
  ScreenEvent,
  ScreenGateway,
  ToolGateway,
  ToolName,
} from "../application/ports";

const event = z.discriminatedUnion("type", [
  z.object({ type: z.literal("text"), value: z.string() }),
  z.object({ type: z.literal("done") }),
  z.object({ type: z.literal("error"), code: z.string(), message: z.string() }),
]);

function parseLine(line: string): ScreenEvent {
  try {
    return event.parse(JSON.parse(line));
  } catch {
    throw new Error("The repair stream contained an invalid event.");
  }
}

export async function* readEvents(body: ReadableStream<Uint8Array>) {
  const reader = body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let buffer = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        buffer += decoder.decode();
        if (buffer.trim()) yield parseLine(buffer);
        return;
      }
      // Decode through each newline before touching the next record. A bad
      // byte in a later record must not erase a stop in the same chunk.
      let start = 0;
      for (
        let end = value.indexOf(10);
        end >= 0;
        end = value.indexOf(10, start)
      ) {
        buffer += decoder.decode(value.subarray(start, end));
        if (buffer.trim()) yield parseLine(buffer);
        buffer = "";
        start = end + 1;
      }
      buffer += decoder.decode(value.subarray(start), { stream: true });
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export async function* fetchScreen(
  input: Parameters<ScreenGateway>[0],
  signal: AbortSignal,
  origin = "",
): AsyncGenerator<ScreenEvent> {
  if ("program" in input) {
    const { text, cause, program, problems } = input;
    yield* streamScreen(`${origin}/api/screen/fix`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text, cause, program, problems }),
      signal,
    });
    return;
  }
  const body = new FormData();
  if (input.text) body.append("text", input.text);
  if (input.photo) body.append("photo", input.photo);
  if (input.cause) body.append("cause", input.cause);
  yield* streamScreen(`${origin}/api/screen`, {
    method: "POST",
    body,
    signal,
  });
}

async function* streamScreen(path: string, options: RequestInit) {
  const response = await fetch(path, options);
  if (!response.ok) {
    const error = await response.json().catch(() => null);
    throw new Error(
      typeof error?.message === "string"
        ? error.message
        : `Could not load the repair (HTTP ${response.status}).`,
    );
  }
  if (!response.body) throw new Error("No repair stream was returned.");
  yield* readEvents(response.body);
}

const receipt = z.object({
  provider: z.string(),
  endpoint: z.string(),
  micro_dollars: z.int().nonnegative(),
  ms: z.int().nonnegative(),
  cached: z.boolean(),
  shared: z.boolean(),
  ok: z.boolean(),
  estimated: z.boolean().default(false),
});

export async function fetchTool(
  name: ToolName,
  args: Record<string, unknown>,
  signal: AbortSignal,
  origin = "",
): ReturnType<ToolGateway> {
  const response = await fetch(`${origin}/api/tools/${name}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(args),
    signal,
  });
  const result = await response.json().catch(() => null);
  // A failed attempt can still incur a charge. Keep each valid receipt.
  const receipts = Array.isArray(result?.receipts)
    ? result.receipts.flatMap(
        (entry: unknown) => receipt.safeParse(entry).data ?? [],
      )
    : [];
  if (response.ok && Array.isArray(result?.items) && !result.code)
    return { items: result.items, receipts };
  return {
    items: [],
    receipts,
    error: {
      code: typeof result?.code === "string" ? result.code : "unavailable",
      message:
        typeof result?.message === "string"
          ? result.message
          : "Tool unavailable.",
    },
  };
}
