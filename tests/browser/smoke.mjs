// Drives the static Pages build in a real browser: the worker, the WASM module
// and lazy chunks only load there. Run it with `npm run test:browser`.
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { preview } from "vite";

const STORAGE_KEY = "peregon-pipeline-state-v1";
const TIMEOUT = 15_000;

const node = (id, kind, x, extra) => ({ id, kind, title: id, x, y: 100, ...extra });
const output = (id, x, outputFormat, extra) =>
  node(id, "output", x, { outputFormat, delimiter: "|", ...extra });
const snapshot = (nodes, links) => ({
  version: 1,
  title: "Smoke",
  view: { panX: 0, panY: 0, zoom: 0.8 },
  nodes,
  edges: links.map(([from, to], index) => ({ id: `edge-${index + 1}`, from, to })),
});

const scenarios = [
  {
    name: "the stores preset runs on first open",
    outputs: { "output-1": "Москва 4-10, Белгород-2" },
  },
  {
    name: "a list goes through a template",
    stored: snapshot(
      [
        node("list-1", "source", 80, { sourceFormat: "list", json: "A1\nB2" }),
        output("output-2", 600, "template", { valueTemplate: "<{value}>" }),
      ],
      [["list-1", "output-2"]],
    ),
    outputs: { "output-2": "<A1>|<B2>" },
  },
  {
    name: "two branches of one source read different arrays",
    stored: snapshot(
      [
        node("source-1", "source", 80, {
          sourceFormat: "json",
          json: JSON.stringify({ stores: [{ name: "Москва" }], people: [{ email: "a@example.com" }] }),
        }),
        node("fields-2", "fields", 480, { selectedPath: "/stores", selectedFields: ["name"] }),
        node("fields-3", "fields", 480, { selectedPath: "/people", selectedFields: ["email"] }),
        output("output-4", 900, "flat"),
        output("output-5", 900, "flat"),
      ],
      [["source-1", "fields-2"], ["source-1", "fields-3"], ["fields-2", "output-4"], ["fields-3", "output-5"]],
    ),
    outputs: { "output-4": "Москва", "output-5": "a@example.com" },
  },
];

const server = await preview({ preview: { port: 0, host: "127.0.0.1" }, logLevel: "error" });
const executablePath = process.env.PEREGON_CHROME;
let browser;
try {
  // An installed Chrome is enough, so the package downloads no browser of its own.
  browser = await chromium.launch(executablePath ? { executablePath } : { channel: "chrome" });
  for (const { name, stored, outputs } of scenarios) {
    const context = await browser.newContext({ viewport: { width: 1600, height: 900 } });
    const page = await context.newPage();
    const problems = [];
    page.on("pageerror", (error) => problems.push(error.message));
    // Failed loads are reported with their address; the project has no favicon.
    page.on("console", (message) => {
      if (message.type() === "error" && !message.text().startsWith("Failed to load resource")) {
        problems.push(message.text());
      }
    });
    page.on("response", (response) => {
      if (response.status() >= 400 && !response.url().endsWith("/favicon.ico")) {
        problems.push(`${response.status()} ${response.url()}`);
      }
    });
    if (stored) {
      await page.addInitScript(
        ([key, value]) => localStorage.setItem(key, value),
        [STORAGE_KEY, JSON.stringify(stored)],
      );
    }
    await page.goto(server.resolvedUrls.local[0]);
    for (const [id, expected] of Object.entries(outputs)) {
      await page.waitForFunction(
        ([nodeId, text]) =>
          document.querySelector(`[data-node-id="${nodeId}"] [aria-label="Результат блока"]`)?.textContent === text,
        [id, expected],
        { timeout: TIMEOUT },
      ).catch(async () => {
        const card = await page.locator(`[data-node-id="${id}"]`).innerText().catch(() => "no card");
        const value = await page.locator(`[data-node-id="${id}"] [aria-label="Результат блока"]`)
          .textContent({ timeout: 1_000 }).catch(() => "no output");
        assert.fail(`${name}: ${id} shows ${JSON.stringify(value)}, expected ${JSON.stringify(expected)}\n${card}`);
      });
    }
    assert.deepEqual(problems, [], name);
    await context.close();
    console.log(`ok - ${name}`);
  }
} finally {
  await browser?.close();
  await server.close();
}
