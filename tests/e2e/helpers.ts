import { expect, type Locator, type Page } from "@playwright/test";

// Shared E2E steps: one place to fix when a top-bar or canvas selector moves.

export const MOD = process.platform === "darwin" ? "Meta" : "Control";

export const nodes = (page: Page) => page.locator(".react-flow__node");
export const edges = (page: Page) => page.locator(".react-flow__edge");

/** Open the app (`path` may carry `?e2e=1`) and wait for the canvas. */
export async function openApp(page: Page, path = "/") {
  await page.goto(path);
  await expect(page.locator(".react-flow")).toBeVisible();
}

/** Load the selected problem's reference solution from the top bar. */
export async function loadReference(page: Page) {
  await page.getByTitle("Load reference solution").click();
  await expect(nodes(page).first()).toBeVisible();
}

/** Add a component from the palette's quick-add button. */
export async function quickAdd(page: Page, label: string) {
  await page
    .getByRole("button", { name: `Add ${label} to canvas` })
    .first()
    .click();
}

export async function center(locator: Locator) {
  const box = (await locator.boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** Drag from one node's source handle to another node's target handle (node ids start with the component id). */
export async function connect(page: Page, from: string, to: string) {
  const a = await center(page.locator(`.react-flow__node[data-id^="${from}-"] .source`));
  const b = await center(page.locator(`.react-flow__node[data-id^="${to}-"] .target`));
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 5 });
  await page.mouse.move(b.x, b.y, { steps: 5 });
  await page.mouse.up();
}

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export function overlaps(a: Box, b: Box) {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

/** Start a guided interview from the top bar, optionally jumping to a phase. */
export async function startInterview(page: Page, phase?: string) {
  await page.getByTitle("Start a guided interview practice").click();
  await page.getByRole("button", { name: "Start Interview" }).click();
  if (phase) await page.getByRole("button", { name: `Go to ${phase}` }).click();
}
