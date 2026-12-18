# FixFrame

## Recorded demos

Open `/?demo` for the scenario menu or `/?demo=sample` for the synthetic example. Replay uses the original timing and needs no backend, model or API keys. For static hosting, run `VITE_DEMO_ONLY=true pnpm build` in `web/` and serve `web/dist/`. A normal build keeps live mode at `/`.

To capture a real run, start the local API on port 8000 and run this command in `web/`.

```sh
pnpm record <scenario-id> "<text>" [--cause "<option>"] [--photo <file>]
```

For example, `pnpm record faucet "My faucet drips."` writes `web/src/demo/faucet.json`. To enable a cause, use a new ID with the same text and the exact option label, such as `pnpm record faucet-spout "My faucet drips." --cause "At the spout"`. Rebuild to publish new recordings.

The bundled faucet and outlet recordings omit clips captured before playback end times were available. The outlet replay also omits the fixed electrical parts query and comparison. The original outlet program is a rejection test in `evals/fixtures/outlet.openui`.

Only complete, validated screens trigger tool calls, which can incur charges. Local searches use example ZIP 78701. Recordings include the submitted text, cause, timed screen events, tool answers and receipts. They omit the photo, keys and full subtitles. Review the public content before publishing.
