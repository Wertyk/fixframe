// @vitest-environment node
import { readFileSync } from "node:fs";
import { build } from "vite";
import { expect, test } from "vitest";

test("the HTML links to the public FixFrame SVG icon", () => {
  const html = readFileSync("index.html", "utf8");
  expect(html).toMatch(/<link rel="icon"[^>]+href="\/favicon\.svg"/);
  const icon = readFileSync("public/favicon.svg", "utf8");
  expect(icon).toContain('stroke="#ff8a3d"');
  expect(icon).toContain("M4 11V4h7M23 4h7v7M30 23v7h-7M11 30H4v-7");
});

test("the HTML, CSS and production bundle use local fonts and no external CDN", async () => {
  const external =
    /(?:https?:)?\/\/(?:fonts?\.|cdn[.\d-]|[\w.-]+\.(?:cloudfront\.net|jsdelivr\.net|fastly\.net|gstatic\.com)|[^\s"']*\.(?:woff2?|ttf|otf)\b|unpkg\.com|cdnjs\.|use\.typekit\.)/i;
  for (const path of ["index.html", "src/presentation/styles.css"]) {
    expect(readFileSync(path, "utf8"), path).not.toMatch(external);
  }

  // Check the current sources even when tests run before the first disk build.
  const result = await build({ logLevel: "silent", build: { write: false } });
  const assets = [result]
    .flat()
    .flatMap((output) => ("output" in output ? output.output : []));
  for (const asset of assets) {
    if (!/\.(css|js|html)$/.test(asset.fileName)) continue;
    const source = asset.type === "chunk" ? asset.code : String(asset.source);
    expect(source, asset.fileName).not.toMatch(external);
    if (asset.fileName.endsWith(".css")) {
      expect(source).not.toMatch(/(?:url\(|@import\s*)["']?(?:https?:)?\/\//i);
      expect(source).toMatch(/-webkit-line-clamp:\s*2/);
    }
  }
  for (const font of ["space-grotesk", "inter", "jetbrains-mono"]) {
    expect(
      assets.some(
        (asset) =>
          asset.fileName.includes(`${font}-latin-wght`) &&
          asset.fileName.endsWith(".woff2"),
      ),
      font,
    ).toBe(true);
  }
});

test("the public font notices match the installed fonts and the source distribution", () => {
  const full = readFileSync("../THIRD_PARTY_NOTICES.md", "utf8");
  const short = readFileSync("public/licenses/NOTICE.txt", "utf8");
  const ofl = readFileSync("public/licenses/OFL-1.1.txt", "utf8").trim();
  expect(full).toContain(ofl);
  expect(short).toContain("OFL-1.1.txt");
  for (const font of ["space-grotesk", "inter", "jetbrains-mono"]) {
    const license = readFileSync(
      `node_modules/@fontsource-variable/${font}/LICENSE`,
      "utf8",
    );
    const copyright = `${license.split(")")[0]})`;
    expect(short).toContain(copyright);
    expect(full).toContain(copyright);
    expect(ofl).toBe(license.slice(license.indexOf("----")).trim());
  }
  const readme = readFileSync("../README.md", "utf8")
    .split("## License")
    .at(-1);
  for (const path of [
    "LICENSE",
    "THIRD_PARTY_NOTICES.md",
    "web/public/licenses/OFL-1.1.txt",
    "web/public/licenses/NOTICE.txt",
  ])
    expect(readme).toContain(`(${path})`);
  const web = JSON.parse(readFileSync("package.json", "utf8"));
  for (const name of Object.keys(web.dependencies))
    expect(full).toContain(name);
});
