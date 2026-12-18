import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createRepair } from "./application/repair";
import { browserArea } from "./infrastructure/area";
import { fetchScreen, fetchTool } from "./infrastructure/http";
import { createProgramParser } from "./infrastructure/parser";
import {
  createReplay,
  type Recording,
  recordedArea,
} from "./infrastructure/replay";
import { App } from "./presentation/App";
import { library } from "./presentation/openui/library";
import { RecordedApp } from "./presentation/RecordedApp";
import "./presentation/styles.css";

const root = document.getElementById("root");
if (!root) {
  throw new Error("Missing root element");
}

async function page() {
  const parser = createProgramParser(library.toJSONSchema(), library.root);
  const id = new URLSearchParams(location.search).get("demo");
  const demoOnly = import.meta.env.VITE_DEMO_ONLY === "true";
  if (!demoOnly && id === null) {
    return (
      <App repair={createRepair(fetchScreen, fetchTool, parser, browserArea)} />
    );
  }

  // Keep the recorded responses out of the live entry bundle.
  const files = import.meta.glob<Recording>("./demo/*.json", {
    import: "default",
  });
  const recordings = await Promise.all(
    Object.entries(files).map(async ([path, load]) => ({
      path,
      recording: await load(),
    })),
  );
  const scenarios = recordings.map(({ path, recording: { input } }) => ({
    id: path.slice("./demo/".length, -".json".length),
    input,
  }));
  const { screens, tools } = createReplay(
    recordings.map(({ recording }) => recording),
  );
  const repair = createRepair(screens, tools, parser, {
    read: () => recordedArea,
    write: () => {},
  });
  return (
    <RecordedApp
      repair={repair}
      scenarios={scenarios}
      id={id ?? ""}
      liveAvailable={!demoOnly}
    />
  );
}

createRoot(root).render(<StrictMode>{await page()}</StrictMode>);
