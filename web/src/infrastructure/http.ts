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
    const { text, cause, program } = input;
    const step = "step" in input;
    const fields = step
      ? { step: input.step, step_text: input.stepText }
      : { problems: input.problems };
    yield* streamScreen(`${origin}/api/screen/${step ? "step" : "fix"}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text, cause, program, ...fields }),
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
    if (response.status === 504 || error?.code === "model_timeout")
      throw new Error("The model took too long. Try again.");
    throw new Error(
      typeof error?.message === "string"
        ? error.message
        : "Can't reach the FixFrame server. Check that it is running and try again.",
    );
  }
  if (!response.body) throw new Error("No repair stream was returned.");
  yield* readEvents(response.body);
}

export const receipt = z.object({
  provider: z.string(),
  endpoint: z.string(),
  micro_dollars: z.int().nonnegative(),
  ms: z.int().nonnegative(),
  cached: z.boolean(),
  shared: z.boolean(),
  ok: z.boolean(),
  estimated: z.boolean().default(false),
});

export const fetchTool: ToolGateway = (name, args, signal, screenSignal) =>
  fetchToolAt("", name, args, signal, screenSignal);

export async function fetchToolAt(
  origin: string,
  name: ToolName,
  args: Record<string, unknown>,
  signal: AbortSignal,
  screenSignal?: AbortSignal,
): ReturnType<ToolGateway> {
  signal.throwIfAborted();
  const url = `${origin}/api/tools/${name}`;
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (name === "video_moments" && screenSignal) {
    // getRandomValues also works when testing on a phone over local HTTP.
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    headers["X-Video-Lookup"] = Array.from(bytes, (b) =>
      b.toString(16).padStart(2, "0"),
    ).join("");
  }
  try {
    const response = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(args),
      // A submitted storefront or directory lookup returns its bill only
      // on this response. Video can stop further purchases on disconnect.
      ...(name === "video_moments" ? { signal } : {}),
    });
    return await toolResult(response, signal);
  } catch (error) {
    if (!signal.aborted || !headers["X-Video-Lookup"]) throw error;
    // The bill outlives both the step and its screen. Never repeat the purchase.
    const bill = await fetch(`${url}/receipts`, { method: "POST", headers });
    return toolResult(bill);
  }
}

async function toolResult(
  response: Response,
  signal?: AbortSignal,
): ReturnType<ToolGateway> {
  const result = await response.json().catch(() => null);
  if (!result) signal?.throwIfAborted();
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
