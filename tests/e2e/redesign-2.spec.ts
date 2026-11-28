import { expect, test, type Locator, type Page } from "@playwright/test";
import { THEMES, type Theme } from "../theme-expected";
import { SYSTEM_COMPONENTS } from "@/data/components";
import { isoArchetypeOf, isoTintOf } from "@/lib/iso";
import { INSTANCE_CARD_STEP } from "@/components/canvas/instanceGraph";
import { TEXT_NODE_SIZE } from "@/lib/placement";
import { STORE_VERSION } from "@/store/persistVersion";
import { clickEmptyPane, connectSync, open, openTab, quickAdd } from "./helpers";

// Redesign phase 2, slice 1 (specs/2026-11-28-redesign-fase-2.md, criteria 1-4, 6-9): the
// isometric ghost, the instance cards' model with its halo, and the paper note.

const TOGGLE = "Toggle color theme";

async function setTheme(page: Page, theme: Theme) {
  const isDark = () => page.evaluate(() => document.documentElement.classList.contains("dark"));
  if ((await isDark()) !== (theme === "dark")) {
    await page.getByRole("button", { name: TOGGLE }).click();
  }
  await expect.poll(isDark).toBe(theme === "dark");
}

/** The stylesheet has applied: dev serves the first paint before its CSS lands. */
async function stylesApplied(page: Page) {
  await expect
    .poll(() =>
      page.evaluate(() =>
        getComputedStyle(document.documentElement).getPropertyValue("--sf-bg").trim(),
      ),
    )
    .not.toBe("");
}

/** How the browser computes a value of a CSS property, given as a `var(--x)` or a literal. */
function computed(page: Page, property: "color" | "backgroundColor" | "boxShadow", value: string) {
  return page.evaluate(
    ([p, v]) => {
      const probe = document.createElement("span");
      (probe.style as unknown as Record<string, string>)[p] = v;
      document.body.appendChild(probe);
      const out = getComputedStyle(probe)[p as "color"];
      probe.remove();
      return out;
    },
    [property, value] as const,
  );
}

/** Zoom of the React Flow viewport: card and model sizes are measured in flow units. */
function viewportScale(page: Page) {
  return page.evaluate(() => {
    const v = document.querySelector(".react-flow__viewport") as HTMLElement;
    return new DOMMatrix(getComputedStyle(v).transform).a;
  });
}

/** The advisor.spec.ts design: a lone SQL DB under reads, so the read-cache fix adds a cache. */
async function previewCacheGhost(page: Page) {
  await open(page, "/");
  await expect(page.locator(".react-flow")).toBeVisible();
  await stylesApplied(page);
  await quickAdd(page, "Client");
  await quickAdd(page, "App Server");
  await quickAdd(page, "SQL Database");
  await connectSync(page, "client", "app-server");
  await connectSync(page, "app-server", "sql-db");
  await openTab(page, /Advisor/);
  const readCache = page.getByTestId("advisor-panel").locator('[data-finding^="read-cache:"]');
  await readCache.getByRole("button", { name: /^Preview/ }).click();
  await expect(page.locator('[data-ghost-node="cache"]')).toBeVisible();
}

const CACHE_LABEL = SYSTEM_COMPONENTS.find((c) => c.id === "cache")!.label;

const ghostFlowNode = (page: Page) =>
  page.locator('.react-flow__node:has([data-ghost-node="cache"])');

test("the ghost is the cache's isometric model, translucent, in a 160 x 120 box with a dashed accent outline", async ({
  page,
}) => {
  await previewCacheGhost(page);
  for (const theme of THEMES) {
    await setTheme(page, theme);
    const ghost = page.locator('[data-ghost-node="cache"]');
    const model = ghost.locator("svg[data-iso-kind]");
    await expect(model, theme).toHaveCount(1);
    await expect(model, theme).toHaveAttribute("data-iso-kind", isoArchetypeOf("cache"));
    await expect(model, theme).toHaveAttribute("data-iso-tint", isoTintOf("cache"));

    const box = await ghostFlowNode(page).evaluate((el) => ({
      w: (el as HTMLElement).offsetWidth,
      h: (el as HTMLElement).offsetHeight,
    }));
    expect(Math.abs(box.w - 160), `${theme} width`).toBeLessThanOrEqual(1);
    expect(Math.abs(box.h - 120), `${theme} height`).toBeLessThanOrEqual(1);

    const opacity = await model.evaluate((svg) =>
      Number(getComputedStyle(svg.parentElement as HTMLElement).opacity),
    );
    expect(opacity, theme).toBeGreaterThanOrEqual(0.4);
    expect(opacity, theme).toBeLessThan(1);

    const outline = ghost.locator("[data-ghost-outline]");
    await expect(outline, theme).toHaveCount(1);
    const style = await outline.evaluate((el) => {
      const s = getComputedStyle(el);
      return { style: s.borderTopStyle, color: s.borderTopColor };
    });
    expect(style.style, theme).toBe("dashed");
    expect(style.color, theme).toBe(await computed(page, "color", "var(--sf-accent)"));

    const pill = ghost.getByText("New", { exact: true });
    await expect(pill, theme).toBeVisible();
    const pillStyle = await pill.evaluate((el) => {
      const s = getComputedStyle(el);
      return { color: s.color, bg: s.backgroundColor };
    });
    expect(pillStyle.color, `${theme} New ink`).toBe(
      await computed(page, "color", "var(--sf-accent-ink)"),
    );
    expect(pillStyle.bg, `${theme} New bg`).toBe(
      await computed(page, "backgroundColor", "var(--sf-accent)"),
    );
    // The name pill reads the component's own label, in ink
    const name = ghost.getByText(CACHE_LABEL, { exact: true });
    await expect(name, theme).toBeVisible();
    expect(await name.evaluate((el) => getComputedStyle(el).color), `${theme} name ink`).toBe(
      await computed(page, "color", "var(--sf-ink)"),
    );
    // Overlays never take the pointer: the model's wrapper and the outline
    expect(
      await model.evaluate(
        (svg) => getComputedStyle(svg.parentElement as HTMLElement).pointerEvents,
      ),
      `${theme} model wrapper`,
    ).toBe("none");
    expect(await outline.evaluate((el) => getComputedStyle(el).pointerEvents), theme).toBe("none");
    // The handles sit at 54% of the 160 x 120 box
    // (all rects read in one go: the viewport may still be settling between two reads)
    const handleY = await ghostFlowNode(page).evaluate((node) => {
      const n = node.getBoundingClientRect();
      const scale = n.height / 120;
      const at = (sel: string) => {
        const r = node.querySelector(sel)!.getBoundingClientRect();
        return (r.y + r.height / 2 - n.y) / scale;
      };
      return {
        ".target": at(".react-flow__handle.target"),
        ".source": at(".react-flow__handle.source"),
      };
    });
    for (const [side, y] of Object.entries(handleY)) {
      expect(Math.abs(y - 0.54 * 120), `${theme} ${side} handle y`).toBeLessThanOrEqual(3);
    }
    const line = ghost.getByText("1 instance", { exact: true });
    await expect(line, theme).toBeVisible();
    // The instance line sits inside the dashed outline, clear of its dashes by at least 4 px
    // (in flow units, both rects read in one go: the viewport may still be settling)
    const gaps = await ghost.evaluate((root) => {
      const o = root.querySelector("[data-ghost-outline]")!.getBoundingClientRect();
      const l = [...root.querySelectorAll("span")]
        .find((s) => s.textContent === "1 instance")!
        .getBoundingClientRect();
      const k = o.width / 160;
      return {
        top: (l.y - o.y) / k,
        bottom: (o.y + o.height - (l.y + l.height)) / k,
        left: (l.x - o.x) / k,
        right: (o.x + o.width - (l.x + l.width)) / k,
      };
    });
    expect(gaps.top, `${theme} line top`).toBeGreaterThanOrEqual(4);
    expect(gaps.bottom, `${theme} line bottom`).toBeGreaterThanOrEqual(4);
    expect(gaps.left, `${theme} line left`).toBeGreaterThanOrEqual(4);
    expect(gaps.right, `${theme} line right`).toBeGreaterThanOrEqual(4);
    await expect(ghost.locator("[data-iso-status]"), theme).toHaveCount(0);
    await expect(ghost.locator("[data-iso-selected]"), theme).toHaveCount(0);
  }
});

test("the ghost's overlays take no pointer by their own class, and its geometry, pills and handles are pinned", async ({
  page,
}) => {
  await previewCacheGhost(page);
  const ghost = page.locator('[data-ghost-node="cache"]');
  const model = ghost.locator("svg[data-iso-kind]");
  const wrapper = model.locator("xpath=..");
  const outline = ghost.locator("[data-ghost-outline]");

  // The node wrapper's inline pointer-events:none is inherited; take it away so the children's own
  // classes are what the computed value reads
  await ghostFlowNode(page).evaluate((el) => ((el as HTMLElement).style.pointerEvents = "auto"));
  expect(await wrapper.evaluate((el) => getComputedStyle(el).pointerEvents)).toBe("none");
  expect(await outline.evaluate((el) => getComputedStyle(el).pointerEvents)).toBe("none");

  // The model: 96 px, 32 px from the left and flush with the top of the 160 x 120 box
  // (layout offsets inside the box, read in one go: the viewport may still be settling)
  const geo = await ghost.evaluate((root) => {
    const svg = root.querySelector("svg[data-iso-kind]") as SVGSVGElement;
    const wrap = svg.parentElement as HTMLElement;
    const pill = [...root.querySelectorAll("span")].find(
      (s) => s.textContent === "New",
    ) as HTMLElement;
    const v = document.querySelector(".react-flow__viewport") as HTMLElement;
    const k = new DOMMatrix(getComputedStyle(v).transform).a;
    const r = svg.getBoundingClientRect();
    return {
      left: wrap.offsetLeft,
      top: wrap.offsetTop,
      w: wrap.offsetWidth,
      h: wrap.offsetHeight,
      svgW: r.width / k,
      svgH: r.height / k,
      pillTop: pill.offsetTop,
    };
  });
  expect(Math.abs(geo.left - 32), "model left").toBeLessThanOrEqual(2);
  expect(Math.abs(geo.top), "model top").toBeLessThanOrEqual(2);
  expect(Math.abs(geo.w - 96), "wrapper width").toBeLessThanOrEqual(2);
  expect(Math.abs(geo.h - 96), "wrapper height").toBeLessThanOrEqual(2);
  expect(Math.abs(geo.svgW - 96), "model width").toBeLessThanOrEqual(2);
  expect(Math.abs(geo.svgH - 96), "model height").toBeLessThanOrEqual(2);
  // The "New" pill straddles the top edge: its top is 10 px above the box
  expect(Math.abs(geo.pillTop + 10), "New pill top").toBeLessThanOrEqual(2);

  // The name pill is a panel-colored chip
  const chip = ghost.getByText(CACHE_LABEL, { exact: true }).locator("xpath=..");
  expect(await chip.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(
    await computed(page, "backgroundColor", "var(--sf-panel)"),
  );

  // The outline: 1.5 px (the browser may snap it to a device pixel) and rounded
  const o = await outline.evaluate((el) => {
    const s = getComputedStyle(el);
    return { width: parseFloat(s.borderTopWidth), radius: parseFloat(s.borderTopLeftRadius) };
  });
  expect(o.width, "outline width").toBeGreaterThanOrEqual(1);
  expect(o.width, "outline width").toBeLessThanOrEqual(2);
  expect(o.radius, "outline radius").toBeGreaterThan(0);

  // Both handles are invisible
  for (const side of [".target", ".source"]) {
    expect(
      await ghostFlowNode(page)
        .locator(`.react-flow__handle${side}`)
        .evaluate((el) => getComputedStyle(el).opacity),
      `${side} handle opacity`,
    ).toBe("0");
  }
});

test("the ghost stays outside the design: not selectable, no connection from its handles, Escape removes it", async ({
  page,
}) => {
  await previewCacheGhost(page);
  const flowNode = ghostFlowNode(page);
  const selectedBefore = await page.locator(".react-flow__node.selected").count();
  const edgesBefore = await page.locator(".react-flow__edge").count();

  const body = page.locator('[data-ghost-node="cache"] svg[data-iso-kind]');
  await body.click({ force: true });
  await expect(flowNode).not.toHaveClass(/\bselected\b/);
  expect(await page.locator(".react-flow__node.selected").count()).toBeLessThanOrEqual(
    selectedBefore,
  );

  // Dragging from the ghost's source handle to a real node's target draws nothing
  const handle = flowNode.locator(".source:not([data-return-handle])");
  const h = (await handle.boundingBox())!;
  const t = (await page
    .locator('.react-flow__node[data-id^="sql-db-"] .target:not([data-return-handle])')
    .boundingBox())!;
  await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2);
  await page.mouse.down();
  await page.mouse.move(t.x + t.width / 2, t.y + t.height / 2, { steps: 6 });
  await page.mouse.up();
  await expect(page.locator(".react-flow__edge")).toHaveCount(edgesBefore);
  await expect(page.locator('.react-flow__node[data-id^="cache-"]')).toHaveCount(0);

  await page.keyboard.press("Escape");
  await expect(page.locator("[data-ghost-node]")).toHaveCount(0);
  await expect(page.locator("[data-ghost-edge]")).toHaveCount(0);
});

test("the ghost's two handles take no pointer by their own class and are not connectable", async ({
  page,
}) => {
  await previewCacheGhost(page);
  // Take away the wrapper's inline pointer-events:none so the handles' own class is what reads
  await ghostFlowNode(page).evaluate((el) => ((el as HTMLElement).style.pointerEvents = "auto"));
  for (const side of [".target", ".source"]) {
    const handle = ghostFlowNode(page).locator(`.react-flow__handle${side}`);
    expect(
      await handle.evaluate((el) => getComputedStyle(el).pointerEvents),
      `${side} handle pointer-events`,
    ).toBe("none");
    await expect(handle, `${side} handle`).not.toHaveClass(/connectionindicator/);
  }
});

test("no drag through the ghost's handles draws a connection line or adds an edge", async ({
  page,
}) => {
  await previewCacheGhost(page);
  const flowNode = ghostFlowNode(page);
  // The user's edges only: the preview's own (ghost) edges mount and unmount on their own
  const edgeCount = () => page.locator(".react-flow__edge:not(:has([data-ghost-edge]))").count();
  await expect(page.locator("[data-ghost-edge]").first()).toBeVisible();
  // Baseline once two consecutive reads match
  let edgesBefore = await edgeCount();
  await expect
    .poll(async () => {
      const now = await edgeCount();
      const stable = now === edgesBefore;
      edgesBefore = now;
      return stable;
    })
    .toBe(true);
  const center = async (loc: Locator) => {
    const b = (await loc.boundingBox())!;
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  };
  const drag = async (from: Locator, to: Locator, line: 0 | 1) => {
    const a = await center(from);
    const z = await center(to);
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    await page.mouse.move(z.x, z.y, { steps: 8 });
    // Mid-gesture: a real source handle draws a line; the ghost's handles draw none
    await expect(page.locator(".react-flow__connectionline")).toHaveCount(line);
    await page.mouse.up();
  };

  // 1. a real node's source handle toward the ghost's target handle: the connection really starts
  //    (a line is drawn) but it cannot land on the ghost, so no edge is added
  const appSource = page.locator(
    '.react-flow__node[data-id^="app-server-"] .source:not([data-return-handle])',
  );
  await appSource.scrollIntoViewIfNeeded();
  await drag(appSource, flowNode.locator(".react-flow__handle.target"), 1);
  await expect(page.locator(".react-flow__connectionline")).toHaveCount(0);
  expect(await edgeCount(), "after drag into the ghost").toBe(edgesBefore);

  // 2. the ghost's source handle to the SQL DB's target handle
  await drag(
    flowNode.locator(".react-flow__handle.source"),
    page.locator('.react-flow__node[data-id^="sql-db-"] .target:not([data-return-handle])'),
    0,
  );
  expect(await edgeCount(), "after drag out of the ghost").toBe(edgesBefore);
  await expect(page.locator(".react-flow__connectionline")).toHaveCount(0);
});

// ---------------------------------------------------------------------------------------------
// Instance cards
// ---------------------------------------------------------------------------------------------

type RuntimeHandle = { getState(): { pushSnapshot(s: unknown): void } };

/** Load the read-only reference and open its app server (×45) into instance cards. */
async function openInstanceCards(page: Page) {
  await open(page, "/?e2e=1");
  await stylesApplied(page);
  await page.getByTitle("Load reference solution").click();
  const app = page.locator('.react-flow__node[data-id^="app-server-"]');
  await expect(app).toBeVisible();
  await app.getByRole("button", { name: "Show the 45 instances" }).click();
  const cards = page.getByTestId("instance-card");
  await expect(cards).toHaveCount(5);
  return cards;
}

/** One snapshot where a node has the given status (the other fields are plausible). */
function pushStatus(page: Page, nodeId: string, status: string) {
  return page.evaluate(
    ([id, st]) => {
      const store = (window as unknown as { __runtimeStore: RuntimeHandle }).__runtimeStore;
      store.getState().pushSnapshot({
        t: 0,
        offeredRps: 1000,
        nodes: {
          [id]: {
            rpsIn: 1234,
            rpsOut: 1234,
            utilization: 0.634,
            queueDepth: 0,
            p50: 5,
            p95: 9,
            p99: 12.4,
            errorRate: 0,
            drops: 0,
            status: st,
          },
        },
        edges: {},
        global: {
          throughput: 1000,
          goodput: 1000,
          errorRate: 0,
          p50: 5,
          p95: 9,
          p99: 12,
          availability: 1,
        },
      });
    },
    [nodeId, status] as const,
  );
}

test("every instance card holds one 48 px model of its component, left of its name, in a 176 x 68 card", async ({
  page,
}) => {
  const cards = await openInstanceCards(page);
  const scale = await viewportScale(page);
  const check = async (label: string) => {
    for (let i = 0; i < 5; i++) {
      const card = cards.nth(i);
      const model = card.locator("svg[data-iso-kind]");
      await expect(model, `${label} card ${i}`).toHaveCount(1);
      await expect(model).toHaveAttribute("data-iso-kind", isoArchetypeOf("app-server"));
      await expect(model).toHaveAttribute("data-iso-tint", isoTintOf("app-server"));
      expect(
        await model.evaluate((el) => getComputedStyle(el).pointerEvents),
        `${label} model ${i} pointer-events`,
      ).toBe("none");
      const m = (await model.boundingBox())!;
      expect(m.width / scale, `${label} model ${i}`).toBeGreaterThanOrEqual(44);
      expect(m.width / scale, `${label} model ${i}`).toBeLessThanOrEqual(52);
      const name = (await card.getByText(/^(App Server #\d+|\+\d+ instances)$/).boundingBox())!;
      expect(m.x + m.width, `${label} model ${i} left of the name`).toBeLessThanOrEqual(name.x + 1);
      const c = await card.evaluate((el) => ({
        w: (el as HTMLElement).offsetWidth,
        h: (el as HTMLElement).offsetHeight,
      }));
      expect(Math.abs(c.w - 176), `${label} card ${i} width`).toBeLessThanOrEqual(1);
      expect(Math.abs(c.h - 68), `${label} card ${i} height`).toBeLessThanOrEqual(1);
      // The text column takes the room the model leaves: it ends at the card's padding (8 px + 1 px border)
      const col = (await model.locator("xpath=following-sibling::div").boundingBox())!;
      const cb = (await card.boundingBox())!;
      expect(
        Math.abs((cb.x + cb.width - (col.x + col.width)) / scale - 9),
        `${label} card ${i} text column right`,
      ).toBeLessThanOrEqual(2);
    }
  };
  await check("no snapshot");

  const nodeId = (await cards.first().getAttribute("data-instance-of"))!;
  await pushStatus(page, nodeId, "ok");
  await expect(cards.first().getByRole("img", { name: "Status: OK" })).toBeAttached();
  await check("snapshot");

  // Two cards next to each other are one step apart, in flow units
  const ys = await page
    .locator(".react-flow__node:has([data-testid=instance-card])")
    .evaluateAll((els) => els.map((el) => new DOMMatrix(getComputedStyle(el).transform).f));
  expect(ys).toHaveLength(5);
  for (let i = 1; i < ys.length; i++) {
    expect(Math.abs(ys[i] - ys[i - 1] - INSTANCE_CARD_STEP), `step ${i}`).toBeLessThanOrEqual(1);
  }
});

test("an instance card of a user-made component takes its tint from the component's category", async ({
  page,
}) => {
  await page.addInitScript(
    ({ version }) => {
      localStorage.setItem(
        "systemsim-canvas",
        JSON.stringify({
          state: {
            nodes: [
              {
                id: "user-vault-1",
                type: "component",
                position: { x: 200, y: 200 },
                data: {
                  componentId: "user-vault",
                  label: "Vault",
                  icon: "Server",
                  category: "messaging",
                  scalable: true,
                  params: { instances: 2 },
                },
              },
            ],
            edges: [],
            tabs: [{ id: "my-design", label: "My Design", nodes: [], edges: [] }],
            activeTabId: "my-design",
          },
          version,
        }),
      );
    },
    { version: STORE_VERSION },
  );
  await open(page, "/");
  await stylesApplied(page);
  await page
    .locator('.react-flow__node[data-id="user-vault-1"]')
    .getByRole("button", { name: "Show the 2 instances" })
    .click();
  const cards = page.getByTestId("instance-card");
  await expect(cards).toHaveCount(2);
  // not in the catalog: the tint can only come from the category
  expect(isoTintOf("user-vault")).not.toBe(isoTintOf("user-vault", "messaging"));
  for (let i = 0; i < 2; i++) {
    await expect(cards.nth(i).locator("svg[data-iso-kind]")).toHaveAttribute(
      "data-iso-tint",
      isoTintOf("user-vault", "messaging"),
    );
  }
});

test("the instance model's halo follows the node's status; none without a snapshot", async ({
  page,
}) => {
  const cards = await openInstanceCards(page);
  await expect(cards.locator("[data-iso-status]")).toHaveCount(0);
  const nodeId = (await cards.first().getAttribute("data-instance-of"))!;
  const cases = [
    ["ok", "ok", "OK"],
    ["warn", "slow", "Warning"],
    ["critical", "err", "Critical"],
  ] as const;
  for (const [status, halo, label] of cases) {
    await pushStatus(page, nodeId, status);
    for (let i = 0; i < 5; i++) {
      await expect(cards.nth(i).locator("[data-iso-status]"), `${status} ${i}`).toHaveAttribute(
        "data-iso-status",
        halo,
      );
      await expect(
        cards.nth(i).getByRole("img", { name: `Status: ${label}` }),
        `${status} ${i} icon`,
      ).toBeAttached();
    }
  }
  // Status is the token's color too
  await pushStatus(page, nodeId, "warn");
  const stroke = await cards
    .first()
    .locator("[data-iso-status]")
    .evaluate((g) => getComputedStyle(g).stroke);
  expect(stroke).toBe(await computed(page, "color", "var(--sf-slow)"));
});

test("a card whose instances a fault took down shows the err halo", async ({ page }) => {
  await open(page, "/?e2e=1");
  await stylesApplied(page);
  await page.getByTitle("Load reference solution").click();
  const app = page.locator('.react-flow__node[data-id^="app-server-"]');
  await app.getByRole("button", { name: "Show the 45 instances" }).click();
  const cards = page.getByTestId("instance-card");
  await expect(cards).toHaveCount(5);

  await openTab(page, "Simulate");
  const live = page.getByRole("region", { name: "Live traffic" });
  await live.getByRole("button", { name: "Speed 20×" }).click();
  await live.getByRole("button", { name: "Play live traffic" }).click();
  await expect(live.getByRole("button", { name: "Pause live traffic" })).toBeVisible();
  await openTab(page, /Chaos/);
  const panel = page.getByTestId("chaos-panel");
  await panel.getByRole("button", { name: "Kill node" }).click();
  await panel.getByTestId("chaos-target").selectOption({ label: "App Server" });
  await panel.getByRole("checkbox", { name: "Heal automatically" }).uncheck();
  const inject = panel.getByTestId("chaos-inject");
  await inject.evaluate((el) => el.scrollIntoView({ block: "center" }));
  await inject.click();

  for (let i = 0; i < 5; i++) {
    await expect(cards.nth(i)).toHaveAttribute("data-down", "true");
    // The pill: "down" on an instance's card, "N down" on the stacked one
    const stacked =
      (await cards
        .nth(i)
        .getByText(/^\+\d+ instances$/)
        .count()) > 0;
    await expect(
      cards.nth(i).getByText(stacked ? /^\d+ down$/ : "down", { exact: !stacked }),
      `card ${i} down pill`,
    ).toBeVisible();
    await expect(cards.nth(i).locator("[data-iso-status]")).toHaveAttribute(
      "data-iso-status",
      "err",
    );
  }
});

test("one dead instance of a live node shows the err halo on its own card only", async ({
  page,
}) => {
  await open(page, "/?e2e=1");
  await stylesApplied(page);
  await page.getByTitle("Load reference solution").click();
  const db = page.locator('.react-flow__node[data-id^="nosql-db-"]');
  await db.getByRole("button", { name: "Show the 2 instances" }).click();
  const cards = page.getByTestId("instance-card");
  await expect(cards).toHaveCount(2);

  await openTab(page, "Simulate");
  const live = page.getByRole("region", { name: "Live traffic" });
  await live.getByRole("button", { name: "Speed 20×" }).click();
  await live.getByRole("button", { name: "Play live traffic" }).click();
  await expect(live.getByRole("button", { name: "Pause live traffic" })).toBeVisible();
  await openTab(page, /Chaos/);
  const panel = page.getByTestId("chaos-panel");
  await panel.getByRole("button", { name: "Kill instances" }).click();
  await panel.getByTestId("chaos-target").selectOption({ index: 0 });
  const options = await panel.getByTestId("chaos-target").locator("option").allTextContents();
  const dbLabel = options.find((o) => /NoSQL/i.test(o))!;
  await panel.getByTestId("chaos-target").selectOption({ label: dbLabel });
  await panel.getByRole("checkbox", { name: "Heal automatically" }).uncheck();
  const inject = panel.getByTestId("chaos-inject");
  await inject.evaluate((el) => el.scrollIntoView({ block: "center" }));
  await inject.click();

  await expect(cards.nth(1)).toHaveAttribute("data-down", "true");
  await expect(cards.nth(1).locator("[data-iso-status]")).toHaveAttribute("data-iso-status", "err");
  await expect(cards.nth(0)).not.toHaveAttribute("data-down", "true");
  await expect(cards.nth(1).getByText("down", { exact: true })).toBeVisible();
  await expect(cards.nth(0).getByText(/down/)).toHaveCount(0);
});

// ---------------------------------------------------------------------------------------------
// Paper notes
// ---------------------------------------------------------------------------------------------

const note = (page: Page) => page.locator(".react-flow__node-text");
const noteCard = (page: Page) => page.getByTestId("text-note");

async function addNote(page: Page) {
  await open(page, "/");
  await stylesApplied(page);
  await page.getByRole("button", { name: "Add Note" }).click();
  await expect(note(page)).toHaveCount(1);
  await clickEmptyPane(page);
  await expect(note(page)).not.toHaveClass(/\bselected\b/);
  await page.mouse.move(2, 2);
}

test("a note is a slip of paper: tokens for the card, fold and ink, in both themes", async ({
  page,
}) => {
  await addNote(page);
  for (const theme of THEMES) {
    await setTheme(page, theme);
    const card = noteCard(page);
    // (the card eases its colors for 150 ms after a theme switch)
    await expect
      .poll(() => card.evaluate((el) => getComputedStyle(el).backgroundColor), `${theme} bg`)
      .toBe(await computed(page, "backgroundColor", "var(--sf-note-bg)"));
    const shadow = await card.evaluate((el) => getComputedStyle(el).boxShadow);
    expect(shadow, `${theme} shadow`).not.toBe("none");
    expect(shadow, `${theme} shadow`).toBe(
      await computed(page, "boxShadow", "var(--sf-note-shadow)"),
    );

    const fold = card.locator("[data-note-fold]");
    await expect(fold, theme).toHaveCount(1);
    await expect(fold, theme).toHaveAttribute("aria-hidden", "true");
    const fb = (await fold.boundingBox())!;
    const cb = (await card.boundingBox())!;
    expect(
      Math.abs(fb.x + fb.width - (cb.x + cb.width)),
      `${theme} fold right`,
    ).toBeLessThanOrEqual(2);
    expect(Math.abs(fb.y - cb.y), `${theme} fold top`).toBeLessThanOrEqual(2);
    expect(Math.abs(fb.width - 14), `${theme} fold width`).toBeLessThanOrEqual(1);
    expect(Math.abs(fb.height - 14), `${theme} fold height`).toBeLessThanOrEqual(1);
    expect(await fold.evaluate((el) => getComputedStyle(el).backgroundColor), theme).toBe(
      await computed(page, "backgroundColor", "var(--sf-note-fold)"),
    );

    // Unselected it has no outline; selected, the dashed outline stays
    await expect
      .poll(() => card.evaluate((el) => getComputedStyle(el).borderTopStyle), `${theme} idle`)
      .toBe("solid");
    await expect
      .poll(() => card.evaluate((el) => getComputedStyle(el).borderTopColor), `${theme} idle`)
      .toBe("rgba(0, 0, 0, 0)");
    await note(page).click();
    await expect(note(page), theme).toHaveClass(/\bselected\b/);
    await expect
      .poll(() => card.evaluate((el) => getComputedStyle(el).borderTopStyle), `${theme} selected`)
      .toBe("dashed");
    await expect
      .poll(() => card.evaluate((el) => getComputedStyle(el).borderTopColor), `${theme} selected`)
      .toBe(await computed(page, "color", "var(--sf-soft)"));
    await clickEmptyPane(page);
    await page.mouse.move(2, 2);
    await expect(note(page), theme).not.toHaveClass(/\bselected\b/);

    // An empty note shows the placeholder, in muted
    const pre = card.locator("pre");
    const font = await pre.evaluate((el) => getComputedStyle(el).fontFamily);
    expect(font, theme).toContain("IBM Plex Mono");
    expect(await pre.evaluate((el) => getComputedStyle(el).color), `${theme} placeholder`).toBe(
      await computed(page, "color", "var(--sf-muted)"),
    );
  }

  // Typed text is ink; so is the textarea while editing, and its placeholder is muted
  await note(page).dblclick();
  await noteCard(page).locator("textarea").fill("API: POST /shorten");
  await clickEmptyPane(page);
  const pre = noteCard(page).locator("pre");
  await expect(pre).toHaveText("API: POST /shorten");
  for (const theme of THEMES) {
    await setTheme(page, theme);
    expect(await pre.evaluate((el) => getComputedStyle(el).color), `${theme} text`).toBe(
      await computed(page, "color", "var(--sf-ink)"),
    );
    await note(page).dblclick();
    const area = noteCard(page).locator("textarea");
    await expect(area, theme).toBeVisible();
    const style = await area.evaluate((el) => {
      // (the editor has no placeholder text of its own: give it one to read the ::placeholder color)
      el.setAttribute("placeholder", "x");
      const c = getComputedStyle(el);
      return {
        font: c.fontFamily,
        color: c.color,
        placeholder: getComputedStyle(el, "::placeholder").color,
      };
    });
    expect(style.font, theme).toContain("IBM Plex Mono");
    expect(style.color, theme).toBe(await computed(page, "color", "var(--sf-ink)"));
    expect(style.placeholder, theme).toBe(await computed(page, "color", "var(--sf-muted)"));
    await page.keyboard.press("Escape");
    await expect(area, theme).toHaveCount(0);
  }
});

test("notes behave as before: 272 x 48, double-click edits, blur commits once, Escape reverts, 140 x 48 minimum", async ({
  page,
}) => {
  await addNote(page);
  const size = () =>
    note(page).evaluate((el) => ({
      w: (el as HTMLElement).offsetWidth,
      h: (el as HTMLElement).offsetHeight,
    }));
  const s0 = await size();
  // (sized by its content, the placeholder line, so the width follows the font: the guarantee is
  // the 140 minimum the note sets, and that it stays near the 272 estimate, not an exact width)
  expect(s0.w, `width ${s0.w}`).toBeGreaterThanOrEqual(140);
  expect(Math.abs(s0.w - TEXT_NODE_SIZE.width), `width ${s0.w}`).toBeLessThanOrEqual(40);
  expect(Math.abs(s0.h - TEXT_NODE_SIZE.height), `height ${s0.h}`).toBeLessThanOrEqual(1);

  await page.evaluate(() => {
    const w = window as unknown as { __updates: number };
    w.__updates = 0;
    window.addEventListener("textnode:update", () => (w.__updates += 1));
  });
  const updates = () => page.evaluate(() => (window as unknown as { __updates: number }).__updates);

  // Typing then blurring commits one change
  await note(page).dblclick();
  const area = noteCard(page).locator("textarea");
  await expect(area).toBeFocused();
  await area.fill("keep me");
  await clickEmptyPane(page);
  await expect(noteCard(page).locator("pre")).toHaveText("keep me");
  expect(await updates()).toBe(1);

  // Escape reverts: nothing more is committed
  await note(page).dblclick();
  await noteCard(page).locator("textarea").fill("discard me");
  await page.keyboard.press("Escape");
  await expect(noteCard(page).locator("textarea")).toHaveCount(0);
  await expect(noteCard(page).locator("pre")).toHaveText("keep me");
  expect(await updates()).toBe(1);

  // The resizer stops at 140 x 48
  await note(page).click();
  const handle = note(page).locator(".react-flow__resize-control.handle.bottom.right");
  await expect(handle).toBeVisible();
  const hb = (await handle.boundingBox())!;
  await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
  await page.mouse.down();
  await page.mouse.move(hb.x - 400, hb.y - 200, { steps: 8 });
  await page.mouse.up();
  const s1 = await size();
  expect(Math.abs(s1.w - 140)).toBeLessThanOrEqual(1);
  expect(Math.abs(s1.h - 48)).toBeLessThanOrEqual(1);
});

// ---------------------------------------------------------------------------------------------
// The read-only note
// ---------------------------------------------------------------------------------------------

const NOTE_ID = "text-seeded";

/** A persisted canvas whose active tab holds one note, read-only or not (no UI path makes one). */
async function openSeededNote(page: Page, readOnly: boolean) {
  await page.addInitScript(
    ({ id, ro, version }) => {
      localStorage.setItem(
        "systemsim-canvas",
        JSON.stringify({
          state: {
            nodes: [
              {
                id,
                type: "text",
                position: { x: 200, y: 200 },
                data: { text: "Seeded note" },
                connectable: false,
                width: 272,
                height: 48,
              },
            ],
            edges: [],
            tabs: [{ id: "my-design", label: "My Design", nodes: [], edges: [], readOnly: ro }],
            activeTabId: "my-design",
          },
          version,
        }),
      );
    },
    { id: NOTE_ID, ro: readOnly, version: STORE_VERSION },
  );
  await open(page, "/");
  await stylesApplied(page);
  await expect(note(page)).toHaveCount(1);
  await expect(noteCard(page).locator("pre")).toHaveText("Seeded note");
}

const requestEdit = (page: Page) =>
  page.evaluate(
    (id) => window.dispatchEvent(new CustomEvent("textnode:edit", { detail: { id } })),
    NOTE_ID,
  );

test("control: on an editable tab the seeded note opens its editor and has resize handles", async ({
  page,
}) => {
  await openSeededNote(page, false);
  await note(page).dblclick();
  await expect(noteCard(page).locator("textarea")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(noteCard(page).locator("textarea")).toHaveCount(0);
  await requestEdit(page);
  await expect(noteCard(page).locator("textarea")).toBeVisible();
  await page.keyboard.press("Escape");
  await note(page).click();
  await expect(note(page).locator(".react-flow__resize-control")).not.toHaveCount(0);
});

test("on a read-only tab a double-click on a note opens no editor and it has no resize handles", async ({
  page,
}) => {
  await openSeededNote(page, true);
  await note(page).dblclick();
  await expect(noteCard(page).locator("textarea")).toHaveCount(0);
  await note(page).click();
  await expect(note(page)).toHaveClass(/\bselected\b/);
  await expect(page.locator(".react-flow__resize-control")).toHaveCount(0);
  await expect(noteCard(page).locator("pre")).toHaveText("Seeded note");
});

test("on a read-only tab a textnode:edit event opens no editor", async ({ page }) => {
  await openSeededNote(page, true);
  await requestEdit(page);
  await page.waitForTimeout(200);
  await expect(noteCard(page).locator("textarea")).toHaveCount(0);
  await expect(noteCard(page).locator("pre")).toHaveText("Seeded note");
});

test.describe("coarse pointer", () => {
  test.use({ viewport: { width: 1280, height: 800 }, hasTouch: true });

  test("on a read-only tab a tap on a selected note opens no editor", async ({ page }) => {
    await openSeededNote(page, true);
    await note(page).tap();
    await expect(note(page)).toHaveClass(/\bselected\b/);
    await note(page).tap();
    await page.waitForTimeout(200);
    await expect(noteCard(page).locator("textarea")).toHaveCount(0);
    await expect(noteCard(page).locator("pre")).toHaveText("Seeded note");
  });

  test("control: on an editable tab a tap on a selected note opens the editor", async ({
    page,
  }) => {
    await openSeededNote(page, false);
    await note(page).tap();
    await expect(note(page)).toHaveClass(/\bselected\b/);
    await note(page).tap();
    await expect(noteCard(page).locator("textarea")).toBeVisible();
  });
});

// ---------------------------------------------------------------------------------------------
// Reduced motion
// ---------------------------------------------------------------------------------------------

/** The animation names of an element and everything inside it. */
function animationNames(root: Locator) {
  return root.evaluate((el) =>
    [el, ...el.querySelectorAll("*")].map((e) => getComputedStyle(e).animationName),
  );
}

test("reduced motion: the ghost, the instance models and the notes run no animation", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await previewCacheGhost(page);
  const ghost = await animationNames(page.locator('[data-ghost-node="cache"]'));
  expect(ghost.length).toBeGreaterThan(3);
  expect(ghost.filter((n) => n !== "none")).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(page.locator("[data-ghost-node]")).toHaveCount(0);

  await page.getByRole("button", { name: "Add Note" }).click();
  await expect(note(page)).toHaveCount(1);
  const notes = await animationNames(note(page));
  expect(notes.length).toBeGreaterThan(3);
  expect(notes.filter((n) => n !== "none")).toEqual([]);
});

test("reduced motion: the instance cards, with a halo, add no running animation", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const cards = await openInstanceCards(page);
  const nodeId = (await cards.first().getAttribute("data-instance-of"))!;
  await pushStatus(page, nodeId, "critical");
  await expect(cards.first().locator("[data-iso-status]")).toBeVisible();
  for (let i = 0; i < 5; i++) {
    const names = await animationNames(cards.nth(i));
    expect(names.length).toBeGreaterThan(3);
    expect(
      names.filter((n) => n !== "none"),
      `card ${i}`,
    ).toEqual([]);
  }
});
