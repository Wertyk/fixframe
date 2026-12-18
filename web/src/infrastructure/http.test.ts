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

test.each([true, false])(
  "an aborted video fetch recovers receipts even after replacement (%s)",
  async (replaced) => {
    const screen = new AbortController();
    const lookup = new AbortController();
    const receipts = [
      {
        provider: "test",
        endpoint: "/subtitles",
        micro_dollars: 6000,
        ms: 73,
        cached: false,
        shared: false,
        estimated: false,
        ok: true,
      },
    ];
    const request = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(async (_, options) => {
        expect(options?.signal).toBe(lookup.signal);
        lookup.abort();
        if (replaced) screen.abort();
        throw new DOMException("Aborted", "AbortError");
      })
      .mockResolvedValueOnce(Response.json({ items: [], receipts }));
    vi.stubGlobal("fetch", request);
    const result = await fetchTool(
      "video_moments",
      { task: "tap", steps: ["Check"] },
      lookup.signal,
      screen.signal,
    );
    expect(result).toEqual({ items: [], receipts });
    expect(request.mock.calls.map(([url]) => url)).toEqual([
      "/api/tools/video_moments",
      "/api/tools/video_moments/receipts",
    ]);
    const [submitted, recovered] = request.mock.calls.map(([, options]) =>
      new Headers(options?.headers).get("X-Video-Lookup"),
    );
    expect(submitted).toMatch(/^[a-f0-9]{32}$/);
    expect(recovered).toBe(submitted);
    expect(request.mock.calls[1]?.[1]?.signal?.aborted).not.toBe(true);
  },
);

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
  });
});

test.each(["find_parts", "find_pros"] as const)(
  "a submitted %s can finish billing after its screen closes",
  async (name) => {
    const screen = new AbortController();
    const receipts = [
      {
        provider: "litescrape",
        endpoint: "/lookup",
        micro_dollars: 150,
        ms: 73,
        cached: false,
        shared: false,
        estimated: false,
        ok: false,
      },
    ];
    vi.stubGlobal("fetch", async (_url: string, options: RequestInit) => {
      screen.abort();
      options.signal?.throwIfAborted();
      return Response.json({ code: "timeout", receipts }, { status: 504 });
    });
    const result = await fetchTool(name, {}, screen.signal);
    expect(result.receipts).toEqual(receipts);
  },
);
