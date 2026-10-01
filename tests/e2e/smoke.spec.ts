import { expect, test } from "@playwright/test";
import { openApp, overlaps } from "./helpers";

test("app loads with an empty canvas and no runtime errors", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text());
  });

  await page.goto("/");

  await expect(page.locator(".react-flow")).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Build an architecture that scales" }),
  ).toBeVisible();
  await expect(page.locator(".react-flow__node")).toHaveCount(0);
  expect(errors).toEqual([]);
});

// a156ffb: between 768 and ~1440 px the top bar's left group overflowed under
// the right one, hidden for a while by E2E clicks dispatched past the overlap.
for (const width of [375, 768, 1024, 1280, 1440, 1536]) {
  test(`top bar: no overlapping controls and no horizontal scroll at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await openApp(page);
    const header = page.locator("header").first();
    const boxes = await header.evaluate((h) => {
      const bar = h.getBoundingClientRect();
      return [...h.querySelectorAll("button, a, select")]
        .map((el) => ({ el, r: el.getBoundingClientRect() }))
        .filter(
          ({ el, r }) =>
            r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== "hidden",
        )
        .map(({ el, r }) => ({
          label:
            el.getAttribute("aria-label") ??
            el.getAttribute("title") ??
            el.textContent?.trim() ??
            "",
          x: r.x,
          y: r.y,
          width: r.width,
          height: r.height,
          inside: r.left >= bar.left - 1 && r.right <= bar.right + 1,
        }));
    });
    expect(boxes.length).toBeGreaterThan(0);
    expect(boxes.filter((b) => !b.inside).map((b) => b.label)).toEqual([]);
    const clashes: string[] = [];
    for (let i = 0; i < boxes.length; i++)
      for (let j = i + 1; j < boxes.length; j++)
        if (overlaps(boxes[i], boxes[j])) clashes.push(`${boxes[i].label} × ${boxes[j].label}`);
    expect(clashes).toEqual([]);
    const scroll = await page.evaluate(() => ({
      scroll: document.documentElement.scrollWidth,
      client: document.documentElement.clientWidth,
    }));
    expect(scroll.scroll).toBeLessThanOrEqual(scroll.client);
  });
}
