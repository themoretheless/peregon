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
  {
    name: "a preview shows long numbers in full",
    stored: snapshot(
      [
        node("source-1", "source", 80, { sourceFormat: "json", json: '[{"v":9007199254740993}]' }),
        node("fields-2", "fields", 480, { selectedPath: "", selectedFields: ["v"] }),
        output("output-3", 900, "flat"),
      ],
      [["source-1", "fields-2"], ["fields-2", "output-3"]],
    ),
    outputs: { "output-3": "9007199254740993" },
    check: checkLongNumber,
  },
  {
    name: "a large source is previewed by pages",
    stored: snapshot(
      [
        node("source-1", "source", 80, {
          sourceFormat: "json",
          json: JSON.stringify(Array.from({ length: 5_000 }, (_, id) => ({ id }))),
        }),
        node("condition-2", "condition", 480, {
          filterExpression: {
            kind: "group",
            operator: "and",
            children: [{ kind: "condition", field: "id", quantifier: "one", operator: "greater_or_equal", value: "2500" }],
          },
        }),
        output("output-3", 900, "flat"),
      ],
      [["source-1", "condition-2"], ["condition-2", "output-3"]],
    ),
    outputs: {},
    check: checkLargeSource,
  },
];

/** A number JavaScript would round looks the same on the card and in the inspector. */
async function checkLongNumber(page) {
  const card = page.locator('[data-node-id="fields-2"]');
  await card.locator(".node-step-preview").getByText("9007199254740993").first().waitFor({ timeout: TIMEOUT });
  await card.getByRole("button", { name: "Показать вход и выход" }).click();
  for (const index of [0, 1]) {
    await page.locator(".node-inspector-pane").nth(index).getByText("9007199254740993").first()
      .waitFor({ timeout: TIMEOUT });
  }
}

/** A large source shows its first rows, loads more on request and still filters in full. */
async function checkLargeSource(page) {
  const card = (id) => page.locator(`[data-node-id="${id}"]`);
  const output = () => card("output-3").locator('[aria-label="Результат блока"]').textContent();
  await page.waitForFunction(
    () => document.querySelector('[data-node-id="condition-2"]')?.textContent.includes("первые 100"),
    undefined,
    { timeout: TIMEOUT },
  );
  assert.equal((await output()).split("|").length, 2_500, "the output uses every row");

  await card("condition-2").getByRole("button", { name: "Показать вход и выход" }).click();
  const pane = page.locator(".node-inspector-pane").nth(1);
  await pane.getByText("первые 100", { exact: true }).waitFor({ timeout: TIMEOUT });
  const wanted = Array.from({ length: 2_500 }, (_, index) => 2_500 + index);
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await pane.getByRole("button", { name: "Копировать всё" }).click();
  await pane.getByRole("button", { name: "Скопировано" }).waitFor({ timeout: TIMEOUT });
  const copied = JSON.parse(await page.evaluate(() => navigator.clipboard.readText()));
  assert.deepEqual(copied.map((row) => row.id), wanted, "copying does not depend on the shown rows");
  for (const shown of ["первые 1100", "первые 2100"]) {
    await pane.getByRole("button", { name: "Показать больше" }).click();
    await pane.getByText(shown, { exact: true }).waitFor({ timeout: TIMEOUT });
  }
  await pane.getByRole("button", { name: "Показать больше" }).click();
  await pane.locator(".is-truncated").waitFor({ state: "detached", timeout: TIMEOUT });
  const rows = JSON.parse(await pane.locator('[aria-label^="Выход блока"]').textContent());
  assert.deepEqual(rows.map((row) => row.id), wanted);

  // Editing only the filter reuses the source the worker holds.
  await card("condition-2").getByLabel("Значение условия").fill("4990");
  await page.waitForFunction(
    () => document.querySelector('[data-node-id="output-3"] [aria-label="Результат блока"]')
      ?.textContent.split("|").length === 10,
    undefined,
    { timeout: TIMEOUT },
  );
  await page.getByText("1 из кэша").waitFor({ timeout: TIMEOUT });
}

const server = await preview({ preview: { port: 0, host: "127.0.0.1" }, logLevel: "error" });
const executablePath = process.env.PEREGON_CHROME;
let browser;
try {
  // An installed Chrome is enough, so the package downloads no browser of its own.
  browser = await chromium.launch(executablePath ? { executablePath } : { channel: "chrome" });
  for (const { name, stored, outputs, check } of scenarios) {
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
    await check?.(page);
    assert.deepEqual(problems, [], name);
    await context.close();
    console.log(`ok - ${name}`);
  }
} finally {
  await browser?.close();
  await server.close();
}
