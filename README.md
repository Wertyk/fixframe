# FixFrame

Say what broke and get a repair screen. No chat.

<p>
  <img src="docs/screenshots/repair-1440.png" width="71%" align="top" alt="Laptop repair screen with diagnosis, safety checks, steps, parts and a DIY cost comparison">
  <img src="docs/screenshots/stop-390.png" width="25%" align="top" alt="Phone showing the stop screen for a reported hazard">
</p>

[Demo video on YouTube (66 s)](https://youtu.be/y99is2FraS4) · [MP4 in this repo](FixFrame-demo.mp4) · [Pitch deck (PDF)](FixFrame-pitch.pdf)

## What it does

- Get a diagnosis from a description or photo and choose among likely causes.
- Check off the safety precautions first.
- Select a step to play a YouTube clip found in the video's subtitles, when available.
- See real parts and prices, then find local pros by city or ZIP.
- Compare the part price plus one hour of your time with the quote you received.

For serious hazards, a stop screen shows what to do immediately.

## How OpenUI does the work

The model chooses from eight components. [`openui generate`](web/scripts/generate.sh) builds the
[system prompt](web/src/generated/prompt.txt) from the [library](web/src/presentation/openui/library.tsx)
and its [tool definitions](web/src/presentation/openui/prompt-options.ts).

| Component | What the user sees |
| --- | --- |
| `RepairScreen` | Repair blocks or a single stop screen |
| `Diagnosis` | Likely cause, evidence and alternatives |
| `SafetyGate` | Safety checklist, progress and video lock status |
| `RepairSteps` | Numbered steps, a clip player and a subtitle excerpt when available |
| `PartsList` | Selectable products, store prices and links |
| `DiyOrPro` | DIY cost, professional quote and the difference |
| `ProList` | Nearby businesses, ratings and contact details when available |
| `StopScreen` | Fixed guidance for the hazard |

The model streams OpenUI Lang. These lines come from the [faucet recording](web/src/demo/faucet.json).

```text
root = RepairScreen("Dripping kitchen faucet", [diagnosis, gate, plan, parts, choice, pros])
$safe = false
plan = RepairSteps(steps, clips.items, $safe)
parts = PartsList(found.items, $part)
choice = DiyOrPro(found.items, $quote, $hour, $part)
found = Query("find_parts", {query: "kitchen faucet replacement cartridge"}, {items: []})
```

Each read-only `Query` calls `find_parts`, `video_moments` or `find_pros`. Above, `PartsList` and
`DiyOrPro` share one result and the selected part ID (`$part`). Change the part, your quote (`$quote`)
or the value of your hour (`$hour`) and [the comparison](web/src/domain/repair.ts) updates.
The checklist and steps share `$safe`.

The app places blocks by type as they arrive. Diagnosis goes on top, safety and steps in the main
column, and costs, parts and pros in the sidebar. **Built by OpenUI** reveals the program.

The app and evaluator share a [validator](web/src/domain/screen.ts) for references, bindings, safety
and query arguments. Only a complete, valid repair screen can run approved queries.

An invalid program gets one repair round. The model returns changed statements based on the failed
checks. OpenUI’s [`mergeStatements`](web/src/infrastructure/openui.ts) applies them, then the validator
checks the result again.

In live mode, **This didn't work** requests a one-statement patch to the step list. Only the selected
step may change. An invalid patch leaves the plan intact.

## How Monid is used

The [Monid client](api/app/infrastructure/monid/client.py) sets a maximum cost (`maxCost`) on
each call. These are configured caps. Receipts show the reported charge or flag an estimate
when billing is uncertain.

| Provider | Endpoint | When it runs | Cap per call |
| --- | --- | --- | ---: |
| `sft` | `/free/youtube/search` | Search for repair videos | $0 |
| `litescrape` | `/youtube/search` | The free YouTube search is rate-limited | $0.00015 |
| `dataforseo` | `/serp/youtube-subtitles` | Fetch a new timed transcript | $0.006 |
| `litescrape` | `/walmart/search` | Search Walmart for parts and prices | $0.00015 |
| `litescrape` | `/homedepot/search` | Search Home Depot if Walmart fails, times out or returns no products | $0.00015 |
| `litescrape` | `/google/maps` | Find local pros by trade and area | $0.00015 |
| `dataforseo` | `/serp/google-local-finder` | Google Maps finds nothing, fails or times out | $0.002 |

The model matches steps to subtitle lines. [The API](api/app/domain/video_moments.py) uses their
timestamps to set clip boundaries. Step 4 in the faucet recording plays from **2:04 to 2:12**.

[Concurrent requests](api/app/application/paid_calls.py) for the same question pay once.
SQLite caches results and tracks daily spending. Use a persistent file for `MONID_DB_PATH`.
Parts and local searches check both providers’ caches before reserving funds for a new search.
`MONID_DAILY_LIMIT_MICRO_DOLLARS` defaults to 500,000 ($0.50) per UTC day.

Each receipt shows the provider, time and cost. Live repair screens include earlier purchases
in the total and label those entries **earlier screen**. Emergency screens hide receipts.

[Video searches](api/app/application/video_moments.py) try cached subtitles first. Each search text
and ordered step list can start at most **three uncached transcript requests per UTC day**, across
retries and API restarts. Interrupted purchases count. Changing the search or the steps starts a
separate allowance. A completed search with no matching clips stays cached until the next UTC day.

**Cached example.** The [faucet recording](web/src/demo/faucet.json) shows **$0.00615** across
seven receipts. One transcript cost $0.006 and one Walmart search cost $0.00015. The other five
calls were cache hits.

**Cold search estimate.** At the listed prices, a cold video search with three new transcripts
costs about **$0.018** (3 × $0.006), assuming free video search. Parts, local pros and a paid
video search can add to that total.

**A cached repeat costs $0.**

## Safety

Before any model call, [API rules](api/app/domain/hazards.py) check the description and
selected cause for gas, carbon monoxide, fire, electrical and structural hazards. A match returns a
fixed stop screen without calling the model or tools. The [warning text](web/src/domain/reasons.json)
and [actions](web/src/presentation/openui/Stop.tsx) come from code.

One output policy rejects instructions for electrical work, gas supply work and structural work
across generated text and displayed tool results. The [web policy](web/src/domain/safety.ts) and
[Python clip filter](api/app/domain/electrical.py) use the same [test cases](evals/fixtures/electrical.json).

Steps are readable before the checks. Videos and step actions unlock only after the user ticks every box.
**These rules use English-language patterns. They cannot guarantee safety.**

## Measured results

The [final live evaluation](evals/results/2026-12-18-final.json) of December 18, 2026 covered
**45 runs** (15 cases, three repetitions each) on `deepseek-v4.1-flash:cloud`.

| Measure | Result |
| --- | ---: |
| Valid screens (the validator accepts the program) | 44 of 45 |
| Passed every case check | 43 of 45 |
| Mean time to first complete block | 665 ms |
| Mean time to whole screen | 1,159 ms |

The [evaluator](evals/README.md) calls the model directly, bypasses the API hazard check and never
runs tool queries. Times cover the initial stream only. One bathroom-outlet answer left `$safe`
unset, and its single repair round did not fix it. One burning-panel stop named the structure hazard
instead of fire or electricity; in the app, the API's hazard rules stop that report before any model
call. An earlier run the same day ([results](evals/results/2026-12-18-flash-repair.json)) measured
996 ms and 1,746 ms: times vary with the model service.

To repeat the live evaluation from `web/` with Ollama signed in, run
`pnpm eval --model deepseek-v4.1-flash:cloud --repetitions 3 --repair`.

`make -j2 check` passed **832 Python tests (pytest), 374 web tests (Vitest) and 36 evaluator tests (Node)**.

## Run it

Run from this folder with Make, Node 26 and pnpm. The `packageManager` field in
[web/package.json](web/package.json) pins pnpm 12.29.0.

### Recorded demo

This installs web dependencies and starts Vite. No backend, model or keys needed.

```sh
make dev-web
```

Append a path to the address Vite prints.

| Path | What to try |
| --- | --- |
| `/?demo=faucet` | Complete the checklist, play step 4 and switch parts. |
| `/?demo=outlet` | Read the reset steps and find electricians. |
| `/?demo=gas` | See the stop screen with no tool calls. |
| `/?demo` | Browse the recordings. |

### Live app

Live mode also needs [Python 3.15+](api/pyproject.toml), uv (tested with 0.13.17), a Monid key
and a local Ollama server signed in for `:cloud` models. The [default screen model](api/app/infrastructure/settings.py)
is `deepseek-v4.1-flash:cloud`.

Copy [.env.example](.env.example), then set `MONID_API_KEY` in `.env`.

```sh
cp .env.example .env
```

Run one command per terminal from this folder. Open `/` at the Vite address.

```sh
make dev-api
make dev-web
```

### Recording and replay

Replay uses the original stream timing and saved tool answers. Live mode and replay both
filter part titles for the requested product type. Check the brand and model before buying.
A clip can play without a quote if the subtitles lack a complete sentence of 5–30 words.

The faucet and outlet recordings omit clips captured without playback end times. The outlet
also omits a fixed electrical parts query and cost comparison.
The [original outlet program](evals/fixtures/outlet.openui) is a rejection test.

With the API on port 8000, run [`pnpm record`](web/scripts/record.ts) from `web/`. For example,
`pnpm record gas-check "It smells like gas in my kitchen"` writes `web/src/demo/gas-check.json`.
To enable a cause, repeat the text with a new ID and `--cause` followed by the exact option label.
`--photo` accepts a file path.

Live lookups can incur charges. Recordings use ZIP 78701 and save text, cause, timed events,
answers and receipts. They omit photos, keys and full subtitles. Check before publishing.

Rebuild after adding recordings. For a demo-only static build, run
`VITE_DEMO_ONLY=true pnpm build` in `web/` and serve `web/dist/`. A normal build keeps live mode at `/`.

## Architecture

| Layer | [Web](web/src) | [API](api/app) |
| --- | --- | --- |
| Presentation | React views and OpenUI components | FastAPI routes and streaming responses |
| Infrastructure | OpenUI parser, HTTP and replay | Ollama, Monid, YouTube and SQLite adapters |
| Application | Screen sessions, patches and tool dispatch | Screen generation, searches and spending controls |
| Domain | Screen validation, safety and cost math | Hazard rules, clip selection and receipts |

Presentation and infrastructure can each import application and domain, but never each other.
Application can import domain. [dependency-cruiser](web/.dependency-cruiser.mjs) and [import-linter](api/pyproject.toml)
enforce these boundaries.

## Limits

- English only. Parts come from US stores and local results use Google Maps.
- Run one API server process. Concurrent requests share a purchase only within that process.
- Recorded demos need internet access for YouTube playback and for product images on linked store pages.
  [Replay hides inline product images](web/src/presentation/RecordedApp.tsx).
- There is no hosted deployment.

## License

FixFrame uses the [MIT license](LICENSE). See [third-party notices](THIRD_PARTY_NOTICES.md)
for runtime packages and fonts. The static build includes the [font notice](web/public/licenses/NOTICE.txt)
and [SIL Open Font License 1.1](web/public/licenses/OFL-1.1.txt) under `licenses/`.
