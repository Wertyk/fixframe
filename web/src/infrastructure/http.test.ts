// @vitest-environment node
import { afterEach, expect, test, vi } from "vitest";
import { fetchScreen, fetchTool, readEvents } from "./http";

afterEach(() => vi.unstubAllGlobals());

async function collect<T>(stream: AsyncIterable<T>) {
  const events: T[] = [];
  for await (const event of stream) events.push(event);
  return events;
}

function read(...chunks: Uint8Array[]) {
  return collect(
    readEvents(
      new ReadableStream({
        start(controller) {
          for (const chunk of chunks) controller.enqueue(chunk);
          controller.close();
        },
      }),
    ),
  );
}

const encoder = new TextEncoder();
const piece = { type: "text", value: "Faucet · 💧\nNext" };
const done = { type: "done" };
const line = JSON.stringify(piece);
const signal = new AbortController().signal;

test("NDJSON handles a split at every byte including within UTF-8 characters", async () => {
  const bytes = encoder.encode(`${line}\n`);
  expect(
    await read(...Array.from(bytes, (byte) => Uint8Array.of(byte))),
  ).toEqual([piece]);
});

test("several records in one chunk and a final line without newline", async () => {
  const bytes = encoder.encode([line, line, JSON.stringify(done)].join("\r\n"));
  expect(await read(bytes)).toEqual([piece, piece, done]);
});

test.each(["{broken", "{}", '{"type":"text","value":2}'])(
  "rejects a broken event %s",
  async (broken) => {
    await expect(read(encoder.encode(`${line}\n${broken}\n`))).rejects.toThrow(
      "invalid event",
    );
  },
);

test("screen sends multipart data and preserves HTTP messages before the first event", async () => {
  const photo = new File(["jpeg"], "tap.jpg", { type: "image/jpeg" });
  const request = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      Response.json(
        { code: "too_large", message: "Try a smaller photo." },
        { status: 413 },
      ),
    )
    .mockResolvedValueOnce(new Response(JSON.stringify(done)));
  vi.stubGlobal("fetch", request);
  await expect(
    collect(fetchScreen({ text: "Drip", photo, cause: "Handle" }, signal)),
  ).rejects.toThrow("Try a smaller photo.");
  expect(request).toHaveBeenCalledWith("/api/screen", {
    method: "POST",
    body: expect.any(FormData),
    signal,
  });
  const body = request.mock.calls[0]?.[1]?.body as FormData;
  expect(Object.fromEntries(body)).toEqual({
    text: "Drip",
    cause: "Handle",
    photo,
  });
  expect(await collect(fetchScreen({ text: "", photo }, signal))).toEqual([
    done,
  ]);
});

test("a failed tool keeps all receipts including shared attempts and preserves the error", async () => {
  const receipts = [
    {
      provider: "litescrape",
      endpoint: "/homedepot/search",
      micro_dollars: 0,
      ms: 112,
      cached: false,
      shared: true,
      ok: false,
      estimated: true,
    },
  ];
  const request = vi
    .fn<typeof fetch>()
    .mockResolvedValue(
      Response.json(
        { code: "timeout", message: "Unavailable", receipts },
        { status: 504 },
      ),
    );
  vi.stubGlobal("fetch", request);
  const args = { query: "washer" };
  expect(await fetchTool("find_parts", args, signal)).toEqual({
    items: [],
    receipts,
    error: { code: "timeout", message: "Unavailable" },
  });
  expect(request).toHaveBeenCalledWith("/api/tools/find_parts", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(args),
    signal,
  });
});
