import { expect, test, type Locator, type Page } from "@playwright/test";
import { THEMES, type Theme } from "../theme-expected";
import { SYSTEM_COMPONENTS } from "@/data/components";
import { getConceptByComponentId } from "@/data/conceptLibrary";
import { LESSONS, type LessonMetric } from "@/data/lessons";
import { PROBLEMS } from "@/data/problems";
import { isoArchetypeOf, isoTintOf } from "@/lib/iso";
import { formatLessonMetric, formatSloTarget, lessonMetricLabel } from "@/lib/lessonFormat";
import { INSTANCE_CARD_STEP } from "@/components/canvas/instanceGraph";
import { CARD_FIT_MARGIN, TEXT_NODE_SIZE } from "@/lib/placement";
import { cardInsets } from "@/lib/stageLayout";
import { problemSlo } from "@/slo/slo";
import { APP_STORAGE_KEY, STORE_VERSION } from "@/store/persistVersion";
import { NO_ENTRY_WARNING } from "@/engine/constants";
import {
  center,
  clickEmptyPane,
  connectSync,
  MOD,
  currentStep,
  edgePoint,
  goToStep,
  open,
  openTab,
  quickAdd,
} from "./helpers";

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

// =============================================================================================
// Slice 2: the trace card (criteria 10-20)
// =============================================================================================

const traceToggle = (page: Page) => page.getByTestId("trace-toggle");
const traceCard = (page: Page) => page.getByTestId("trace-card");
const traceRowEls = (page: Page) => traceCard(page).locator("[data-trace-row]");
const nodesOf = (page: Page) => page.locator(".react-flow__node");
/** The engine's worker loads lazily (a cold chunk in dev): the first trace takes a while. */
const COLD = { timeout: 30_000 };
const CACHE_NAME = "Cache / Redis";

/** The card's row as the user reads it. */
interface CardRow {
  kind: string | null;
  n: string | null;
  at: string | null;
  hit: string | null;
  title: string | null;
  route: string;
  result: string;
  time: string;
}

const cardRows = (page: Page): Promise<CardRow[]> =>
  traceRowEls(page).evaluateAll((els) =>
    els.map((el) => ({
      kind: el.getAttribute("data-kind"),
      n: el.getAttribute("data-n"),
      at: el.getAttribute("data-at"),
      hit: el.getAttribute("data-hit"),
      title: el.getAttribute("title"),
      route: el.querySelector("[data-trace-route]")!.textContent!,
      result: el.querySelector("[data-trace-result]")!.textContent!,
      time: el.querySelector("[data-trace-time]")!.textContent!,
    })),
  );

/** The Flow tab's arrows for the request it shows, with the round trip of each call. */
const flowArrows = (panel: Locator) =>
  panel.locator("[data-arrow]").evaluateAll((els) =>
    els.map((el) => ({
      kind: el.getAttribute("data-arrow"),
      n: el.getAttribute("data-n"),
      at: el.getAttribute("data-at"),
      from: el.getAttribute("data-from-label"),
      to: el.getAttribute("data-to-label"),
      ms: el.querySelector("[data-ms]")?.textContent ?? null,
    })),
  );

/** Ms as the Flow tab writes them (restated here, not imported, so the test does not trust the code it checks). */
const fmt = (ms: number) => (ms < 10 ? `${ms.toFixed(1)} ms` : `${Math.round(ms)} ms`);

/** Analyze with the engine's worker cold. */
async function analyzeCold(page: Page) {
  await openTab(page, "Simulate");
  await page.getByRole("button", { name: "Analyze", exact: true }).click();
  await expect(page.getByText("Analysis complete!")).toBeVisible(COLD);
}

/** The URL Shortener reference (a read-only tab), analyzed: a snapshot exists. */
async function analyzedReference(page: Page) {
  await page.getByTitle("Load reference solution").click();
  await expect(nodesOf(page).first()).toBeVisible();
  await analyzeCold(page);
}

/** The reference, running live: the snapshot comes from the run. */
async function playReference(page: Page) {
  await page.getByTitle("Load reference solution").click();
  await expect(nodesOf(page).first()).toBeVisible();
  await openTab(page, "Simulate");
  const live = page.getByRole("region", { name: "Live traffic" });
  await live.getByRole("button", { name: "Play live traffic" }).click();
  await expect(live.getByRole("button", { name: "Pause live traffic" })).toBeVisible();
}

/** Kill the cache of the running reference: a fault of the run (it shows in the chaos timeline). */
async function killCache(page: Page) {
  await nodesOf(page).filter({ hasText: CACHE_NAME }).click({ button: "right" });
  await page.getByRole("menuitem", { name: /Kill node/ }).click();
  await expect(page.getByTestId("chaos-timeline")).toBeVisible();
}

async function openTraceCard(page: Page) {
  await traceToggle(page).click();
  await expect(traceCard(page)).toBeVisible();
}

/** The card's rows have drawn (the first trace is in). */
async function traced(page: Page) {
  await expect(traceCard(page).getByTestId("trace-total")).toBeVisible(COLD);
  await expect(traceRowEls(page).first()).toBeVisible();
}

const tracesOf = async (page: Page) => Number(await traceCard(page).getAttribute("data-traces"));

test("the toggle sits right after the minimap toggle, opens and closes the card, and a reload closes it (10)", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, "/");
  await stylesApplied(page);
  const toggle = traceToggle(page);
  await expect(toggle).toBeVisible();
  await expect(toggle).toHaveText("Show trace");
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(traceCard(page)).toHaveCount(0);

  // right after the minimap toggle: the next element in the same group, on the same row
  const minimap = page.getByTestId("minimap-toggle");
  expect(await minimap.evaluate((el) => el.nextElementSibling?.getAttribute("data-testid"))).toBe(
    "trace-toggle",
  );
  const [m, t] = await Promise.all([minimap.boundingBox(), toggle.boundingBox()]);
  expect(t!.x).toBeGreaterThanOrEqual(m!.x + m!.width);
  expect(Math.abs(t!.y + t!.height / 2 - (m!.y + m!.height / 2))).toBeLessThan(2);
  // 6 px apart, centered, and dressed exactly like its neighbour
  expect(Math.abs(t!.x - (m!.x + m!.width) - 6)).toBeLessThan(1);
  expect(t!.height).toBe(m!.height);
  const group = await styleOf(minimap.locator(".."), ["display", "align-items", "column-gap"]);
  expect(group).toEqual({ display: "flex", "align-items": "center", "column-gap": "6px" });
  const dress = [
    "padding-left",
    "padding-right",
    "padding-top",
    "padding-bottom",
    "font-size",
    "font-weight",
    "border-top-left-radius",
    "border-top-width",
    "border-top-color",
    "background-color",
    "color",
    "box-shadow",
  ];
  expect(await styleOf(toggle, dress)).toEqual(await styleOf(minimap, dress));

  await toggle.click();
  await expect(toggle).toHaveText("Hide trace");
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(traceCard(page)).toBeVisible();
  // aria-controls names the card
  const controls = await toggle.getAttribute("aria-controls");
  expect(controls).toBeTruthy();
  expect(await traceCard(page).getAttribute("id")).toBe(controls);

  await toggle.click();
  await expect(traceCard(page)).toHaveCount(0);
  await expect(toggle).toHaveText("Show trace");
  await expect(toggle).toHaveAttribute("aria-expanded", "false");

  // open, then reload: closed again, and the persisted app state holds no trace field
  await toggle.click();
  await expect(traceCard(page)).toBeVisible();
  const persisted = await page.evaluate(() => {
    const raw = Object.entries(localStorage).map(([k, v]) => `${k}=${v}`);
    return raw.join("\n");
  });
  expect(persisted.toLowerCase()).not.toContain("trace");
  await page.reload();
  await expect(page.locator(".react-flow")).toBeVisible();
  await expect(traceToggle(page)).toHaveText("Show trace");
  await expect(traceCard(page)).toHaveCount(0);
});

test("below 768 px neither the toggle nor the card is rendered, open or not (10)", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, "/");
  await openTraceCard(page);
  await page.setViewportSize({ width: 767, height: 900 });
  await expect(traceCard(page)).toHaveCount(0);
  await expect(traceToggle(page)).toHaveCount(0);
  // 768 px is the first width that has them
  await page.setViewportSize({ width: 768, height: 900 });
  await expect(traceToggle(page)).toBeVisible();
  await expect(traceCard(page)).toBeVisible();
});

test("the open card is a region named Traced request: a stage card, 14 px radius, 1.5 px border, rows only (11)", async ({
  page,
}) => {
  await open(page, "/?e2e");
  await analyzedReference(page);
  await openTraceCard(page);
  await traced(page);
  const region = page.getByRole("region", { name: "Traced request" });
  await expect(region).toHaveCount(1);
  expect(await region.getAttribute("data-testid")).toBe("trace-card");
  await expect(region).toHaveAttribute("data-stage-card", "");
  const style = await region.evaluate((el) => {
    const s = getComputedStyle(el);
    return {
      // the card reads the theme's tokens (what the author wrote), and the browser draws them
      authoredWidth: (el as HTMLElement).style.borderWidth,
      authoredRadius: (el as HTMLElement).style.borderRadius,
      radius: s.borderTopLeftRadius,
      width: parseFloat(s.borderTopWidth),
      style: s.borderTopStyle,
    };
  });
  expect(style.authoredWidth).toBe("var(--sf-border-w)");
  expect(style.authoredRadius).toBe("var(--sf-radius)");
  expect(style.radius).toBe("14px");
  // Chromium floors a border to whole device pixels at 1x: 1 px drawn for 1.5 px written.
  expect(style.width).toBeGreaterThanOrEqual(1);
  expect(style.width).toBeLessThanOrEqual(1.5);
  expect(style.style).toBe("solid");
  expect((await region.innerText()).trim()).toMatch(/^Traced request/);
  await expect(region.locator("canvas, svg")).toHaveCount(0);
  expect(await traceRowEls(page).count()).toBeGreaterThan(3);
});

/** Computed values of some CSS properties of the element a locator resolves to. */
function styleOf(target: Locator, props: readonly string[]) {
  return target.evaluate((el, names) => {
    const s = getComputedStyle(el);
    const out: Record<string, string> = {};
    for (const n of names) out[n] = s.getPropertyValue(n);
    return out;
  }, props);
}

/** The width and height of the box a locator resolves to. */
const sizeOf = (target: Locator) =>
  target.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { width: r.width, height: r.height, left: r.left, right: r.right };
  });

test("the card's structure: a 320 px flex column that clips, a header, a scrolling list and rows, down to their sizes and type (11)", async ({
  page,
}, testInfo) => {
  testInfo.setTimeout(90_000);
  await open(page, "/?e2e");
  await stylesApplied(page);
  await analyzedReference(page);
  await openTraceCard(page);
  await traced(page);
  const card = traceCard(page);
  // a request that hits the cache, so a HIT row exists
  for (let i = 0; i < 9 && (await card.locator('[data-hit="true"]').count()) === 0; i++) {
    const before = await tracesOf(page);
    await card.getByRole("button", { name: "Next request" }).click();
    await expect.poll(() => tracesOf(page)).toBe(before + 1);
    await traced(page);
    await page.waitForTimeout(300);
  }
  await expect(card.locator('[data-hit="true"]')).toHaveCount(1);
  const line = await computed(page, "color", "var(--sf-line)");
  const mono = /IBM Plex Mono/;
  const soft = expect.soft;

  // the card
  const box = await sizeOf(card);
  soft(box.width, "card width").toBe(320);
  const host = await sizeOf(page.locator("[data-canvas-drop]"));
  const cs = await styleOf(card, [
    "position",
    "z-index",
    "display",
    "flex-direction",
    "overflow-x",
    "overflow-y",
    "max-width",
  ]);
  soft(cs.position, "card position").toBe("absolute");
  soft(cs["z-index"], "card z-index").toBe("10");
  soft(cs.display, "card display").toBe("flex");
  soft(cs["flex-direction"], "card direction").toBe("column");
  soft(cs["overflow-x"], "card overflow-x").toBe("hidden");
  soft(cs["overflow-y"], "card overflow-y").toBe("hidden");
  // it never grows past the canvas minus 30 px (a limit no window from 768 px up can reach)
  soft(cs["max-width"], "card max-width").toBe("calc(100% - 30px)");
  soft(host.width, "the canvas is wider than the card's limit").toBeGreaterThan(350);
  // nothing of the canvas shows through its corner: the card is what is on top at its middle
  const onTop = await card.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return !!hit && el.contains(hit);
  });
  soft(onTop, "the card is above the canvas").toBe(true);

  // the header
  const header = card.locator(":scope > div").first();
  const hs = await styleOf(header, [
    "display",
    "align-items",
    "flex-shrink",
    "column-gap",
    "padding-left",
    "padding-right",
    "padding-top",
    "padding-bottom",
    "border-bottom-width",
    "border-bottom-style",
    "border-bottom-color",
  ]);
  soft(hs.display, "header display").toBe("flex");
  soft(hs["align-items"], "header align").toBe("center");
  soft(hs["flex-shrink"], "header shrink").toBe("0");
  soft(hs["column-gap"], "header gap").toBe("8px");
  soft(hs["padding-left"], "header padding-left").toBe("12px");
  soft(hs["padding-right"], "header padding-right").toBe("12px");
  soft(hs["padding-top"], "header padding-top").toBe("8px");
  soft(hs["padding-bottom"], "header padding-bottom").toBe("8px");
  soft(parseFloat(hs["border-bottom-width"]), "header border").toBeGreaterThanOrEqual(1);
  soft(hs["border-bottom-style"], "header border style").toBe("solid");
  soft(hs["border-bottom-color"], "header border color").toBe(line);
  const title = await styleOf(header.getByText("Traced request", { exact: true }), [
    "font-size",
    "font-weight",
  ]);
  soft(title["font-size"], "title size").toBe("12px");
  soft(title["font-weight"], "title weight").toBe("600");
  const total = await styleOf(card.getByTestId("trace-total"), ["font-size", "font-family"]);
  soft(total["font-size"], "total size").toBe("11px");
  soft(total["font-family"], "total font").toMatch(mono);

  // the ‹ n/N › group sits at the header's right padding
  const group = card.getByRole("group", { name: "Request number" });
  const headerBox = await sizeOf(header);
  const groupBox = await sizeOf(group);
  soft(Math.abs(headerBox.right - 12 - groupBox.right), "group at the right padding").toBeLessThan(
    1,
  );
  const gs = await styleOf(group, ["display", "align-items", "column-gap"]);
  soft(gs.display, "group display").toBe("flex");
  soft(gs["align-items"], "group align").toBe("center");
  soft(gs["column-gap"], "group gap").toBe("4px");
  const index = await styleOf(card.getByTestId("trace-index"), [
    "min-width",
    "text-align",
    "font-size",
    "font-family",
    "font-variant-numeric",
  ]);
  soft(index["min-width"], "index min-width").toBe("34px");
  soft(index["text-align"], "index align").toBe("center");
  soft(index["font-size"], "index size").toBe("11px");
  soft(index["font-family"], "index font").toMatch(mono);
  soft(index["font-variant-numeric"], "index digits").toContain("tabular-nums");
  const arrow = card.getByRole("button", { name: "Previous request" });
  await expect(arrow).toHaveText("‹");
  await expect(card.getByRole("button", { name: "Next request" })).toHaveText("›");
  const arrowBox = await sizeOf(arrow);
  soft([arrowBox.width, arrowBox.height], "arrow size").toEqual([24, 24]);
  const arrowStyle = await styleOf(arrow, [
    "display",
    "align-items",
    "justify-content",
    "font-size",
    "line-height",
    "border-top-left-radius",
    "opacity",
  ]);
  soft(arrowStyle.display, "arrow display").toBe("flex");
  soft(arrowStyle["align-items"], "arrow align").toBe("center");
  soft(arrowStyle["justify-content"], "arrow justify").toBe("center");
  soft(arrowStyle["font-size"], "arrow glyph size").toBe("14px");
  soft(arrowStyle["line-height"], "arrow line height").toBe("14px");
  soft(parseFloat(arrowStyle["border-top-left-radius"]), "arrow radius").toBeGreaterThan(0);
  // disabled (‹ at 1/10 or wherever it is not 1): dimmed
  await expect(card.getByTestId("trace-index")).toBeVisible();
  const prevDisabled = await arrow.isDisabled();
  soft(parseFloat(arrowStyle.opacity), "arrow opacity").toBe(prevDisabled ? 0.4 : 1);

  // the list
  const list = card.getByTestId("trace-rows");
  await expect(card.getByRole("list", { name: "Hops of the request" })).toHaveCount(1);
  const ls = await styleOf(list, [
    "overflow-y",
    "flex-grow",
    "min-height",
    "padding-top",
    "padding-bottom",
  ]);
  soft(ls["overflow-y"], "list overflow").toBe("auto");
  soft(ls["flex-grow"], "list grow").toBe("1");
  soft(ls["min-height"], "list min-height").toBe("0px");
  soft(ls["padding-top"], "list padding-top").toBe("4px");
  soft(ls["padding-bottom"], "list padding-bottom").toBe("4px");

  // a row: the first (neutral) and the hit one
  for (const which of ["first", "hit"] as const) {
    const row = which === "first" ? traceRowEls(page).first() : card.locator('[data-hit="true"]');
    const rs = await styleOf(row, [
      "display",
      "align-items",
      "column-gap",
      "padding-left",
      "padding-right",
      "padding-top",
      "padding-bottom",
      "font-size",
    ]);
    soft(rs.display, `${which} row display`).toBe("flex");
    soft(rs["align-items"], `${which} row align`).toBe("center");
    soft(rs["column-gap"], `${which} row gap`).toBe("8px");
    soft(rs["padding-left"], `${which} row padding-left`).toBe("12px");
    soft(rs["padding-right"], `${which} row padding-right`).toBe("12px");
    soft(rs["padding-top"], `${which} row padding-top`).toBe("4px");
    soft(rs["padding-bottom"], `${which} row padding-bottom`).toBe("4px");
    soft(rs["font-size"], `${which} row size`).toBe("11px");

    const circle = row.locator("[data-trace-circle]");
    const cb = await sizeOf(circle);
    soft([cb.width, cb.height], `${which} circle size`).toEqual([20, 20]);
    const cc = await styleOf(circle, [
      "display",
      "align-items",
      "justify-content",
      "flex-shrink",
      "border-top-left-radius",
      "font-size",
      "font-weight",
      "font-family",
    ]);
    soft(cc.display, `${which} circle display`).toBe("flex");
    soft(cc["align-items"], `${which} circle align`).toBe("center");
    soft(cc["justify-content"], `${which} circle justify`).toBe("center");
    soft(cc["flex-shrink"], `${which} circle shrink`).toBe("0");
    soft(parseFloat(cc["border-top-left-radius"]), `${which} circle round`).toBeGreaterThanOrEqual(
      10,
    );
    soft(cc["font-size"], `${which} circle size`).toBe("10px");
    soft(cc["font-weight"], `${which} circle weight`).toBe("600");
    soft(cc["font-family"], `${which} circle font`).toMatch(mono);

    const rt = await styleOf(row.locator("[data-trace-route]"), [
      "min-width",
      "flex-grow",
      "overflow-x",
      "text-overflow",
      "white-space",
    ]);
    soft(rt["min-width"], `${which} route min-width`).toBe("0px");
    soft(rt["flex-grow"], `${which} route grow`).toBe("1");
    soft(rt["overflow-x"], `${which} route overflow`).toBe("hidden");
    soft(rt["text-overflow"], `${which} route ellipsis`).toBe("ellipsis");
    soft(rt["white-space"], `${which} route wrap`).toBe("nowrap");

    const rr = await styleOf(row.locator("[data-trace-result]"), [
      "flex-shrink",
      "font-size",
      "font-family",
      "font-weight",
    ]);
    soft(rr["flex-shrink"], `${which} result shrink`).toBe("0");
    soft(rr["font-size"], `${which} result size`).toBe("10px");
    soft(rr["font-family"], `${which} result font`).toMatch(mono);
    // the highlighted label is bold; a plain READ is not
    soft(rr["font-weight"], `${which} result weight`).toBe(which === "hit" ? "600" : "400");

    const tm = row.locator("[data-trace-time]");
    const tb = await sizeOf(tm);
    soft(tb.width, `${which} time width`).toBe(52);
    const ts = await styleOf(tm, ["flex-shrink", "text-align", "font-size", "font-family"]);
    soft(ts["flex-shrink"], `${which} time shrink`).toBe("0");
    soft(ts["text-align"], `${which} time align`).toBe("right");
    soft(ts["font-size"], `${which} time size`).toBe("10px");
    soft(ts["font-family"], `${which} time font`).toMatch(mono);
  }
});

/** The boxes (viewport coordinates) the open card must not touch, by selector. */
const KEEP_CLEAR = [
  ".react-flow__controls",
  ".react-flow__minimap",
  '[data-testid="chaos-timeline"]',
  '[data-testid="stage-dock"]',
  '[data-testid="stage-rail"]',
  '[data-testid="stage-panel"]',
  '[data-testid="stage-topbar"]',
  '[data-testid="minimap-toggle"]',
  '[data-testid="trace-toggle"]',
] as const;

/** Where the card sits, against everything around it. */
async function cardGeometry(page: Page) {
  return page.evaluate((selectors) => {
    const box = (sel: string) => {
      const r = document.querySelector(sel)?.getBoundingClientRect();
      return r && r.width > 0 && r.height > 0
        ? { left: r.left, top: r.top, right: r.right, bottom: r.bottom }
        : null;
    };
    const card = box('[data-testid="trace-card"]')!;
    const others = Object.fromEntries(selectors.map((s) => [s, box(s)]));
    const list = document.querySelector('[data-testid="trace-rows"]') as HTMLElement | null;
    return {
      card,
      others,
      overflowY: list ? getComputedStyle(list).overflowY : null,
      listHeight: list?.clientHeight ?? 0,
      listScrollHeight: list?.scrollHeight ?? 0,
      rows: list?.children.length ?? 0,
    };
  }, KEEP_CLEAR);
}

/** The geometry, once two reads 200 ms apart agree (the observers have placed the card). */
async function settledGeometry(page: Page) {
  let last = JSON.stringify(await cardGeometry(page));
  for (let i = 0; i < 30; i++) {
    await page.waitForTimeout(200);
    const now = await cardGeometry(page);
    if (JSON.stringify(now) === last) return now;
    last = JSON.stringify(now);
  }
  throw new Error("the card never settled");
}

function expectClear(g: Awaited<ReturnType<typeof cardGeometry>>, where: string) {
  const { card } = g;
  for (const [sel, other] of Object.entries(g.others)) {
    if (!other) continue;
    const hit =
      card.left < other.right &&
      other.left < card.right &&
      card.top < other.bottom &&
      other.top < card.bottom;
    expect(hit, `${where}: the card meets ${sel}`).toBe(false);
  }
  const controls = g.others[".react-flow__controls"]!;
  expect(Math.abs(card.left - controls.left), `${where}: left edge`).toBeLessThanOrEqual(1);
  // 12 px above the highest of the zoom controls, the minimap and the chaos timeline
  const tops = [".react-flow__controls", ".react-flow__minimap", '[data-testid="chaos-timeline"]']
    .map((s) => g.others[s]?.top)
    .filter((v): v is number => v !== undefined);
  expect(
    Math.abs(card.bottom - (Math.min(...tops) - 12)),
    `${where}: bottom edge`,
  ).toBeLessThanOrEqual(1);
  // at least 12 px under the rail
  expect(card.top, `${where}: top edge`).toBeGreaterThanOrEqual(
    g.others['[data-testid="stage-rail"]']!.bottom + 11,
  );
  expect(g.overflowY, `${where}: the rows scroll`).toBe("auto");
}

for (const [width, height] of [
  [1440, 900],
  [1280, 800],
  [1024, 768],
] as const) {
  for (const chaos of [false, true]) {
    test(`the open card clears the controls, minimap, timeline, dock and cards at ${width}x${height}, ${chaos ? "with" : "without"} the chaos timeline, minimap shown or hidden (12)`, async ({
      page,
    }, testInfo) => {
      testInfo.setTimeout(120_000);
      await open(page, "/?e2e");
      await stylesApplied(page);
      // (the reference button lives in the wide top bar: load it there, then go to the size)
      if (chaos) {
        await playReference(page);
        await killCache(page);
      } else {
        await analyzedReference(page);
      }
      await page.setViewportSize({ width, height });
      await goToStep(page, "design"); // the dock is the Design step's
      await expect(page.getByTestId("stage-dock")).toBeVisible();
      await openTraceCard(page);
      await traced(page);
      for (const minimap of [false, true]) {
        const shown = (await page.locator(".react-flow__minimap").count()) > 0;
        if (shown !== minimap) await page.getByTestId("minimap-toggle").click();
        await expect(page.locator(".react-flow__minimap")).toHaveCount(minimap ? 1 : 0);
        const g = await settledGeometry(page);
        expect(g.others['[data-testid="chaos-timeline"]'] !== null, "timeline shown").toBe(chaos);
        expect(g.others[".react-flow__minimap"] !== null, "minimap shown").toBe(minimap);
        expectClear(g, `${width}x${height} chaos=${chaos} minimap=${minimap}`);
      }
    });
  }
}

test("the card's row list scrolls when its rows do not fit, and the card stays inside what is free (12)", async ({
  page,
}) => {
  await open(page, "/?e2e");
  await analyzedReference(page);
  // the canvas does not start at the window's top: the card's `top` and `max-height` are relative to it
  // (nor end at its bottom: the controls, and the card above them, rise with it)
  await page.locator("[data-canvas-drop]").evaluate((el) => {
    el.style.marginTop = "30px";
    el.style.marginBottom = "20px";
  });
  await page.getByTestId("minimap-toggle").click(); // the minimap leaves the card the least room
  await openTraceCard(page);
  await traced(page);
  expectClear(await settledGeometry(page), "1280x720");
  // (the reference button lives in the wide top bar: it is loaded; the card follows the window as it
  // goes short and narrow, the rail collapsing to icons)
  await page.setViewportSize({ width: 1024, height: 768 });
  const g = await settledGeometry(page);
  expect(g.rows).toBeGreaterThan(8);
  expect(g.listScrollHeight, "more rows than fit").toBeGreaterThan(g.listHeight);
  expectClear(g, "1024x768 minimap");
  // the card is no taller than what is free: its top is the rail's bottom plus 12 px
  const rail = g.others['[data-testid="stage-rail"]']!;
  expect(Math.abs(g.card.top - (rail.bottom + 12))).toBeLessThanOrEqual(1);
  // the last row is reachable by scrolling the list, and is out of sight until then
  const list = page.getByTestId("trace-rows");
  const last = traceRowEls(page).last();
  const inList = () =>
    last.evaluate((row) => {
      const l = row.parentElement!.getBoundingClientRect();
      const r = row.getBoundingClientRect();
      return r.top >= l.top - 0.5 && r.bottom <= l.bottom + 0.5;
    });
  expect(await inList()).toBe(false);
  await list.evaluate((el) => el.scrollTo({ top: el.scrollHeight }));
  await expect.poll(inList).toBe(true);

  // a window that only gets shorter (the rail keeps its size): the card shrinks with it
  await page.setViewportSize({ width: 1024, height: 700 });
  const shorter = await settledGeometry(page);
  expectClear(shorter, "1024x700 minimap");
  const railNow = shorter.others['[data-testid="stage-rail"]']!;
  expect(Math.abs(shorter.card.top - (railNow.bottom + 12))).toBeLessThanOrEqual(1);
  expect(shorter.card.bottom - shorter.card.top).toBeLessThan(g.card.bottom - g.card.top);

  // the rail alone changes size (the window does not): expanded, it is shorter, and the card follows
  await page.getByRole("button", { name: "Expand steps" }).click();
  await expect
    .poll(async () => (await cardGeometry(page)).others['[data-testid="stage-rail"]']!.bottom)
    .not.toBe(railNow.bottom);
  const expanded = await settledGeometry(page);
  expectClear(expanded, "1024x700 rail expanded");
  const railOpen = expanded.others['[data-testid="stage-rail"]']!;
  expect(Math.abs(expanded.card.top - (railOpen.bottom + 12))).toBeLessThanOrEqual(1);
});

test("the card follows the chaos timeline when it moves without resizing: the dock closing sends it down (12)", async ({
  page,
}, testInfo) => {
  testInfo.setTimeout(120_000);
  await open(page, "/?e2e");
  await playReference(page);
  await killCache(page);
  await goToStep(page, "design");
  await expect(page.getByTestId("stage-dock")).toBeVisible();
  await openTraceCard(page);
  await traced(page);
  const before = await settledGeometry(page);
  expectClear(before, "dock open");
  const timeline = '[data-testid="chaos-timeline"]';
  const timelineTop = before.others[timeline]!.top;

  // The dock's toggle in the top bar: the timeline drops to the canvas's bottom, same size
  await page.getByRole("button", { name: "Toggle sidebar" }).click();
  await expect(page.getByTestId("stage-dock")).toBeHidden();
  const after = await settledGeometry(page);
  expect(after.others[timeline]!.top, "the timeline moved down").toBeGreaterThan(timelineTop + 50);
  expectClear(after, "dock closed");
  expect(after.card.bottom).toBeGreaterThan(before.card.bottom + 50);
});

/** Every node box on screen against the card's: none meets it. */
async function nodesMeetingCard(page: Page) {
  return page.evaluate(() => {
    const card = document.querySelector('[data-testid="trace-card"]')!.getBoundingClientRect();
    return [...document.querySelectorAll(".react-flow__node")]
      .filter((el) => {
        const r = el.getBoundingClientRect();
        return (
          r.left < card.right && card.left < r.right && r.top < card.bottom && card.top < r.bottom
        );
      })
      .map((el) => el.getAttribute("data-id"));
  });
}

async function dragFromTo(
  page: Page,
  from: { x: number; y: number },
  to: { x: number; y: number },
) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 10, from.y - 10, { steps: 3 });
  await page.mouse.move(to.x, to.y, { steps: 10 });
  await page.mouse.up();
}

test("the open card is a floating card: ten tap-adds never land under it, a drop on it adds nothing, Fit View clears it (13)", async ({
  page,
}, testInfo) => {
  testInfo.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, "/?e2e");
  await stylesApplied(page);
  await quickAdd(page, "Client");
  await quickAdd(page, "App Server");
  await connectSync(page, "client", "app-server");
  await analyzeCold(page);
  await goToStep(page, "design");
  await openTraceCard(page);
  await traced(page);
  const card = traceCard(page);

  // a drop on the card adds nothing
  const tile = page.getByTestId("stage-dock").getByRole("button", {
    name: "Add App Server to canvas",
    exact: true,
  });
  const before = await nodesOf(page).count();
  await dragFromTo(page, await center(tile), await center(card));
  await page.waitForTimeout(150);
  await expect(nodesOf(page)).toHaveCount(before);

  // ten tap-adds: each new node clear of the card
  for (let i = 0; i < 10; i++) {
    await quickAdd(page, "App Server");
    await expect(nodesOf(page)).toHaveCount(before + i + 1);
    expect(await nodesMeetingCard(page), `after tap-add ${i + 1}`).toEqual([]);
  }

  // Fit View: nothing under the card afterwards
  await page.getByRole("button", { name: "Fit View" }).click();
  const viewport = () =>
    page.locator(".react-flow__viewport").evaluate((el) => (el as HTMLElement).style.transform);
  await expect
    .poll(async () => {
      const a = await viewport();
      await page.waitForTimeout(400);
      return a === (await viewport());
    })
    .toBe(true);
  expect(await nodesMeetingCard(page), "after Fit View").toEqual([]);
});

test("without a snapshot the card shows its empty state, no rows, and requests no trace (14)", async ({
  page,
}) => {
  await open(page, "/");
  await quickAdd(page, "Client");
  await quickAdd(page, "App Server");
  await connectSync(page, "client", "app-server");
  await openTraceCard(page);
  const card = traceCard(page);
  await expect(card.getByTestId("trace-empty")).toHaveText(
    "Run the simulation or Analyze to see a traced request",
  );
  await expect(card.locator("[data-trace-row]")).toHaveCount(0);
  await expect(card.getByTestId("trace-total")).toHaveCount(0);
  await expect(card).toHaveAttribute("data-traces", "0");
  // the controls have nothing to walk
  await expect(card.getByRole("button", { name: "Next request" })).toBeDisabled();
  // an edit of the design does not ask for one either
  await quickAdd(page, "Cache / Redis");
  await page.waitForTimeout(1_500);
  await expect(card).toHaveAttribute("data-traces", "0");
  await expect(card.getByTestId("trace-index")).toHaveText("1/10");

  // a snapshot appears while the card is open: the card traces, once, and shows the rows
  await analyzeCold(page);
  await expect(card.getByTestId("trace-total")).toBeVisible(COLD);
  await expect(card.getByTestId("trace-empty")).toHaveCount(0);
  await expect(card.locator("[data-trace-row]").first()).toBeVisible();
  expect(await tracesOf(page)).toBe(1);
  await expect(card.getByRole("button", { name: "Next request" })).toBeEnabled();
});

test("with a snapshot and no entry point the card says so (14)", async ({ page }) => {
  await open(page, "/?e2e");
  await quickAdd(page, "App Server");
  await analyzeCold(page);
  await openTraceCard(page);
  const card = traceCard(page);
  await expect(card.getByText(NO_ENTRY_WARNING)).toBeVisible(COLD);
  await expect(card.getByTestId("trace-no-entry")).toHaveText(
    "No entry point: connect a Client or an entry node",
  );
  await expect(card.locator("[data-trace-row]")).toHaveCount(0);
  await expect(card.getByTestId("trace-empty")).toHaveCount(0);
  await expect(card.getByTestId("trace-total")).toHaveCount(0);
  // there is no other request to walk to
  await expect(card.getByRole("button", { name: "Previous request" })).toBeDisabled();
  await expect(card.getByRole("button", { name: "Next request" })).toBeDisabled();
});

test("deleting the entry point while on request 2/10 says so, and neither arrow walks anywhere (14)", async ({
  page,
}, testInfo) => {
  testInfo.setTimeout(90_000);
  await open(page, "/?e2e");
  await quickAdd(page, "Client");
  await quickAdd(page, "App Server");
  await connectSync(page, "client", "app-server");
  await analyzeCold(page);
  await openTraceCard(page);
  await traced(page);
  const card = traceCard(page);
  const prev = card.getByRole("button", { name: "Previous request" });
  const next = card.getByRole("button", { name: "Next request" });
  await next.click();
  await expect(card.getByTestId("trace-index")).toHaveText("2/10");
  await expect(prev).toBeEnabled();
  await traced(page);

  // without the client the app server has no edges: nothing enters the design
  await page.locator('.react-flow__node[data-id^="client-"]').click();
  await page.keyboard.press("Delete");
  await expect(nodesOf(page)).toHaveCount(1);
  await expect(card.getByText(NO_ENTRY_WARNING)).toBeVisible(COLD);
  await expect(card.getByTestId("trace-index")).toHaveText("2/10");
  await expect(prev).toBeDisabled();
  await expect(next).toBeDisabled();
});

test("the card's left edge follows the zoom controls' wherever they are (12)", async ({ page }) => {
  await open(page, "/?e2e");
  await stylesApplied(page);
  await page.addStyleTag({ content: ".react-flow__controls { margin-left: 25px !important; }" });
  await analyzedReference(page);
  // and the canvas itself is not at the window's edge: the card's `left` is relative to it
  await page.locator("[data-canvas-drop]").evaluate((el) => (el.style.marginLeft = "40px"));
  await openTraceCard(page);
  await traced(page);
  const g = await settledGeometry(page);
  const controls = g.others[".react-flow__controls"]!;
  // (the style moved the controls off React Flow's 15 px, and the margin moved the canvas by 40)
  expect(Math.abs(controls.left - (25 + 40))).toBeLessThanOrEqual(1);
  expect(Math.abs(g.card.left - controls.left)).toBeLessThanOrEqual(1);
});

for (const [name, css] of [
  ["display: none", { display: "none" }],
  ["no width", { width: "0px", "border-width": "0px", padding: "0px" }],
  ["no height", { height: "0px", "border-width": "0px", padding: "0px" }],
] as const) {
  test(`a neighbour with ${name} takes no room: it is not measured as a box (12)`, async ({
    page,
  }) => {
    await open(page, "/?e2e");
    await stylesApplied(page);
    await analyzedReference(page);
    await page.getByTestId("minimap-toggle").click();
    await expect(page.locator(".react-flow__minimap")).toHaveCount(1);
    // (inline and important: the minimap's own `md:!block` is layered and would win over a style tag)
    const raw = await page.locator(".react-flow__minimap").evaluate((el, props) => {
      for (const [p, v] of Object.entries(props))
        (el as HTMLElement).style.setProperty(p, v, "important");
      const r = el.getBoundingClientRect();
      return { width: r.width, height: r.height };
    }, css);
    // exactly one dimension is empty (or both, for display: none)
    expect(raw.width === 0 || raw.height === 0, `${name}: ${JSON.stringify(raw)}`).toBe(true);
    if (name === "no width") expect(raw.height).toBeGreaterThan(0);
    if (name === "no height") expect(raw.width).toBeGreaterThan(0);
    await openTraceCard(page);
    await traced(page);
    const g = await settledGeometry(page);
    expect(g.others[".react-flow__minimap"], "no box: it takes no room").toBeNull();
    expectClear(g, `minimap with ${name}`);
    // as tall as with no minimap at all: the card's bottom is 12 px above the zoom controls
    expect(g.card.bottom - g.card.top).toBeGreaterThan(100);
  });
}

test("a request that makes no calls says so", async ({ page }) => {
  await open(page, "/?e2e");
  await quickAdd(page, "Client");
  await analyzeCold(page);
  await openTraceCard(page);
  const card = traceCard(page);
  await expect(card.getByText("This request makes no calls.")).toBeVisible(COLD);
  await expect(card.locator("[data-trace-row]")).toHaveCount(0);
});

/** A point on the request edge into a node (a response is the other way and has no rule of its own). */
function edgePointInto(page: Page, target: string) {
  return edgePoint(
    page,
    page.locator(`.react-flow__edge:not([data-id^="ret:"])[data-id*="${target}-"]`).first(),
  );
}

/** client -> app server -> cache (reads) and database (writes, reads after a miss), analyzed. */
async function analyzedLookAside(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, "/?e2e");
  await stylesApplied(page);
  await quickAdd(page, "Client");
  await quickAdd(page, "App Server");
  await quickAdd(page, "Cache / Redis");
  await quickAdd(page, "SQL Database");
  await connectSync(page, "client", "app-server");
  await connectSync(page, "app-server", "cache");
  await connectSync(page, "app-server", "sql-db");
  // sized for the problem's peak, or the app server drops the request and the trace stops at it
  for (const node of ["app-server", "cache", "sql-db"]) {
    await page.locator(`.react-flow__node[data-id^="${node}-"]`).click();
    const field = page.getByLabel("Instances", { exact: true });
    await field.fill("1000");
    await field.press("Enter");
    await expect(field).toHaveValue("1000");
  }
  await analyzeCold(page);
}

test("the card's total and rows equal the Flow tab's for read request #1: kind, number, time, route, round trip (15, 16)", async ({
  page,
}, testInfo) => {
  testInfo.setTimeout(120_000);
  await analyzedLookAside(page);
  await openTab(page, "Flow");
  const panel = page.getByTestId("flow-panel");
  await expect(panel.getByTestId("flow-request")).toHaveText("Request #1");
  await expect(panel.getByRole("button", { name: "Read" })).toHaveAttribute("aria-pressed", "true");
  const flowTotal = panel.getByTestId("flow-total");
  await expect(flowTotal).toBeVisible(COLD);

  await openTraceCard(page);
  await traced(page);
  const total = traceCard(page).getByTestId("trace-total");
  const ms = Number(await flowTotal.getAttribute("data-total-ms"));
  expect(ms).toBeGreaterThan(0);
  await expect(total).toHaveAttribute("data-total-ms", String(ms));
  await expect(total).toHaveText(await flowTotal.innerText());
  await expect(total).toHaveText(fmt(ms));

  const arrows = await flowArrows(panel);
  const rows = await cardRows(page);
  // at least the client's call to the app server and the app server's to the cache, and their responses
  expect(arrows.length).toBeGreaterThanOrEqual(4);
  expect(arrows.some((a) => a.kind === "call" && a.to === CACHE_NAME)).toBe(true);
  expect(rows).toHaveLength(arrows.length);
  const calls = arrows.filter((a) => a.kind === "call");
  let call = 0;
  for (const [i, arrow] of arrows.entries()) {
    const row = rows[i];
    expect(row.kind, `row ${i} kind`).toBe(arrow.kind);
    expect(row.n, `row ${i} n`).toBe(arrow.n);
    expect(row.at, `row ${i} at`).toBe(arrow.at);
    expect(row.route, `row ${i} route`).toBe(`${arrow.from} → ${arrow.to}`);
    expect(row.time, `row ${i} time`).toBe(fmt(Number(arrow.at)));
    // a call's title is the round trip the Flow tab shows over its arrow; no other row has one
    if (arrow.kind === "call") expect(row.title, `row ${i} title`).toBe(calls[call++].ms);
    else expect(row.title, `row ${i} title`).toBeNull();
  }
  // the cumulative times end at the total, and number the calls in start order
  const entryBack = rows.filter((r) => r.kind === "response").at(-1)!;
  expect(Number(entryBack.at)).toBeCloseTo(ms, 6);
  expect(rows[0].n).toBe("1");
});

test("a call into the cache is HIT or MISS, a hit row is highlighted and no other is, colors by token, in both themes (17)", async ({
  page,
}, testInfo) => {
  testInfo.setTimeout(120_000);
  await open(page, "/?e2e");
  await stylesApplied(page);
  await analyzedReference(page);
  await openTraceCard(page);
  await traced(page);
  const next = traceCard(page).getByRole("button", { name: "Next request" });
  // the seeded sequence: walk to a request that hits the cache
  for (
    let i = 0;
    i < 9 && (await traceCard(page).locator('[data-hit="true"]').count()) === 0;
    i++
  ) {
    const before = await tracesOf(page);
    await next.click();
    await expect.poll(() => tracesOf(page)).toBe(before + 1);
    await traced(page);
    await page.waitForTimeout(300);
  }
  const hits = traceCard(page).locator('[data-hit="true"]');
  await expect(hits).toHaveCount(1);
  const rows = await cardRows(page);
  const hitRow = rows.find((r) => r.hit === "true")!;
  expect(hitRow.result).toBe("HIT");
  expect(hitRow.kind).toBe("call");
  expect(hitRow.route.endsWith(`→ ${CACHE_NAME}`)).toBe(true);
  // every call row reads HIT, MISS or READ; the others OK, ASYNC
  for (const r of rows) {
    if (r.kind === "response") expect(["OK", "ERROR"]).toContain(r.result);
    else if (r.kind === "async") expect(r.result).toBe("ASYNC");
    else expect(r.result).toMatch(/^(HIT|MISS|READ)(, retry \d+)?$/);
  }
  expect(rows.some((r) => r.result === "ASYNC")).toBe(true);

  for (const theme of THEMES) {
    await setTheme(page, theme);
    const soft = await computed(page, "backgroundColor", "var(--sf-accent-soft)");
    const req = await computed(page, "backgroundColor", "var(--sf-req)");
    const resp = await computed(page, "backgroundColor", "var(--sf-resp)");
    const paint = await traceRowEls(page).evaluateAll((els) =>
      els.map((el) => ({
        kind: el.getAttribute("data-kind"),
        hit: el.getAttribute("data-hit"),
        bg: getComputedStyle(el).backgroundColor,
        circle: getComputedStyle(el.querySelector("[data-trace-circle]")!).backgroundColor,
        circleInk: getComputedStyle(el.querySelector("[data-trace-circle]")!).color,
      })),
    );
    expect(paint.length, theme).toBe(rows.length);
    const accentInk = await computed(page, "color", "var(--sf-accent-ink)");
    for (const p of paint) {
      if (p.hit === "true") expect(p.bg, `${theme} hit row`).toBe(soft);
      else expect(p.bg, `${theme} ${p.kind} row`).not.toBe(soft);
      expect(p.circle, `${theme} ${p.kind} circle`).toBe(p.kind === "response" ? resp : req);
      // the number on the circle is the ink that reads on the accent, not the page's ink
      expect(p.circleInk, `${theme} ${p.kind} number`).toBe(accentInk);
    }
    // only the hit row carries data-hit at all
    expect(
      rows.filter((r) => r.hit !== null).map((r) => r.hit),
      `${theme} data-hit`,
    ).toEqual(["true"]);
    expect(paint.filter((p) => p.hit === "true")).toHaveLength(1);
    // no result of a request that went well is painted as an error
    const err = await computed(page, "color", "var(--sf-err)");
    const colors = await traceRowEls(page).evaluateAll((els) =>
      els.map((el) => getComputedStyle(el.querySelector("[data-trace-result]")!).color),
    );
    for (const c of colors) expect(c, `${theme} result color`).not.toBe(err);
    // the HIT label is in ink, as the highlighted row's text; the other labels of this request
    // are muted (it has no MISS row: the next test pins that label's color)
    const ink = await computed(page, "color", "var(--sf-ink)");
    const muted = await computed(page, "color", "var(--sf-muted)");
    const labels = await traceRowEls(page).evaluateAll((els) =>
      els.map((el) => {
        const label = el.querySelector("[data-trace-result]")!;
        return { text: label.textContent, color: getComputedStyle(label).color };
      }),
    );
    for (const l of labels) {
      expect(l.color, `${theme} ${l.text} label`).toBe(l.text === "HIT" ? ink : muted);
    }
    for (const text of ["HIT", "OK", "ASYNC"]) {
      expect(
        labels.some((l) => l.text === text),
        `${theme} has a ${text} label`,
      ).toBe(true);
    }
  }
});

test("a call into a cache that never hits is MISS, in the muted token, in both themes (17)", async ({
  page,
}, testInfo) => {
  testInfo.setTimeout(120_000);
  // the reference is read-only: a design of our own, its cache set to a hit rate of 0
  await analyzedLookAside(page);
  await page.locator('.react-flow__node[data-id^="cache-"]').click();
  await openTab(page, "Props");
  const hitRate = page.getByLabel("Hit rate", { exact: true });
  await hitRate.fill("0");
  await hitRate.press("Enter");
  await expect(hitRate).toHaveValue("0");
  await openTraceCard(page);
  await traced(page);
  const missLabels = traceCard(page).locator("[data-trace-result]", { hasText: /^MISS$/ });
  // a MISS row is really there (and no hit), before its colour is read
  await expect(missLabels).toHaveCount(1, COLD);
  await expect(traceCard(page).locator('[data-hit="true"]')).toHaveCount(0);
  const missRow = (await cardRows(page)).filter((r) => r.result === "MISS");
  expect(missRow).toHaveLength(1);
  expect(missRow[0].kind).toBe("call");
  expect(missRow[0].route.endsWith(`→ ${CACHE_NAME}`)).toBe(true);
  for (const theme of THEMES) {
    await setTheme(page, theme);
    const muted = await computed(page, "color", "var(--sf-muted)");
    const ink = await computed(page, "color", "var(--sf-ink)");
    expect(muted, `${theme} muted differs from ink`).not.toBe(ink);
    const colors = await missLabels.evaluateAll((els) =>
      els.map((el) => getComputedStyle(el).color),
    );
    expect(colors, `${theme} MISS label`).toEqual([muted]);
  }
});

test("‹ n/N › walks ten read requests, one trace each, and the same index gives the same rows (18)", async ({
  page,
}, testInfo) => {
  testInfo.setTimeout(120_000);
  await open(page, "/?e2e");
  await analyzedReference(page);
  await openTraceCard(page);
  await traced(page);
  const card = traceCard(page);
  const prev = card.getByRole("button", { name: "Previous request" });
  const next = card.getByRole("button", { name: "Next request" });
  const index = card.getByTestId("trace-index");
  await expect(index).toHaveText("1/10");
  await expect(prev).toBeDisabled();
  await expect(next).toBeEnabled();

  const total = card.getByTestId("trace-total");
  const first = { rows: await cardRows(page), ms: await total.getAttribute("data-total-ms") };
  const traces = await tracesOf(page);

  await next.click();
  await expect(index).toHaveText("2/10");
  await expect(prev).toBeEnabled();
  await expect.poll(() => tracesOf(page)).toBe(traces + 1);
  await traced(page);
  await page.waitForTimeout(500);
  expect(await tracesOf(page), "exactly one trace for one click").toBe(traces + 1);

  for (let i = 3; i <= 10; i++) {
    await next.click();
    await expect(index).toHaveText(`${i}/10`);
  }
  await expect(next).toBeDisabled();
  await expect(prev).toBeEnabled();
  await expect.poll(() => tracesOf(page)).toBe(traces + 9);

  for (let i = 9; i >= 1; i--) {
    await prev.click();
    await expect(index).toHaveText(`${i}/10`);
  }
  await expect(prev).toBeDisabled();
  await expect.poll(() => tracesOf(page)).toBe(traces + 18);
  // the same design, seed and index: the same trace
  await expect(total).toHaveAttribute("data-total-ms", first.ms!);
  await expect.poll(() => cardRows(page)).toEqual(first.rows);

  // closing and opening the card starts again at 1/10
  await next.click();
  await expect(index).toHaveText("2/10");
  await traceToggle(page).click();
  await traceToggle(page).click();
  await expect(card.getByTestId("trace-index")).toHaveText("1/10");
});

test("a change to the design asks for one new trace (a param, a node, an edge's rule), moving a node asks for none (18)", async ({
  page,
}, testInfo) => {
  testInfo.setTimeout(120_000);
  await analyzedLookAside(page);
  await goToStep(page, "design");
  // (a step change opens the Lesson tab first: the params below are the Props tab's)
  await page.getByRole("tab", { name: "Props", exact: true }).click();
  await openTraceCard(page);
  await traced(page);
  // (an Analyze can leave the load past its step: wait until a count holds for a second)
  let seen = await tracesOf(page);
  for (let i = 0; i < 10; i++) {
    await page.waitForTimeout(1_000);
    const now = await tracesOf(page);
    if (now === seen) break;
    seen = now;
  }
  const expectOneMore = async (what: string) => {
    seen += 1;
    await expect.poll(() => tracesOf(page), { message: what, ...COLD }).toBe(seen);
    await page.waitForTimeout(1_000);
    expect(await tracesOf(page), `${what}: exactly one`).toBe(seen);
  };

  // moving a node: positions are not what the trace depends on
  const client = nodesOf(page).filter({ hasText: "Client" });
  const at = await center(client);
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await page.mouse.move(at.x + 48, at.y + 32, { steps: 6 });
  await page.mouse.up();
  await page.waitForTimeout(1_500);
  expect(await tracesOf(page), "after moving a node").toBe(seen);

  // a param that is not in the structure's signature (the instance count is)
  await page.locator('.react-flow__node[data-id^="app-server-"]').click();
  const service = page.getByLabel("Service time", { exact: true });
  await service.fill("7");
  await service.press("Enter");
  await expect(service).toHaveValue("7");
  await expectOneMore("a param");

  // the structure's signature: the instance count (the selected node's metrics card is out of the way first)
  await clickEmptyPane(page);
  await page.locator('.react-flow__node[data-id^="cache-"]').click();
  const instances = page.getByLabel("Instances", { exact: true });
  await instances.fill("999");
  await instances.press("Enter");
  await expect(instances).toHaveValue("999");
  await expectOneMore("the instance count");

  // a node (the structure)
  await quickAdd(page, "Load Balancer");
  await expect(nodesOf(page)).toHaveCount(5);
  await expectOneMore("a node");

  // an edge's rule
  const point = await edgePointInto(page, "app-server");
  await page.mouse.click(point.x, point.y);
  await page.getByLabel("Call rule").selectOption("fraction");
  await expectOneMore("an edge's rule");

  // only the wiring: the call goes async (its response is deleted); no param or rule changes
  const onEdge = await edgePointInto(page, "app-server");
  await page.mouse.click(onEdge.x, onEdge.y, { button: "right" });
  const menu = page.getByRole("menu", { name: "Canvas actions" });
  await expect(menu).toBeVisible();
  await menu.getByRole("menuitemradio", { name: "Async", exact: true }).click();
  await expect(page.locator('.react-flow__edge[data-id^="ret:"]')).toHaveCount(2); // of 3
  await expectOneMore("a call made async");

  // only the structure's signature: a new component, then its name (no param, edge or rule moves)
  await quickAdd(page, "Custom Component");
  const custom = page.locator('.react-flow__node[data-id^="custom-"]');
  await expect(custom).toHaveCount(1);
  await expectOneMore("a custom component");
  await custom.getByText("Custom Component", { exact: true }).dblclick();
  const name = custom.locator("input");
  await expect(name).toBeFocused();
  await name.fill("Embeddings Store");
  await name.press("Enter");
  await expect(custom.getByText("Embeddings Store", { exact: true })).toBeVisible();
  await expectOneMore("a rename");
});

test("during a live run the card asks for no trace from ticks, and injecting a fault asks for exactly one (19)", async ({
  page,
}, testInfo) => {
  testInfo.setTimeout(120_000);
  await open(page, "/?e2e");
  await stylesApplied(page);
  await playReference(page);
  await goToStep(page, "design"); // the dock puts the timeline above the zoom controls
  await openTraceCard(page);
  await traced(page);
  const card = traceCard(page);
  const settledTraces = async () => {
    // (the first ticks may still move the load past the 1.25 step: wait until a count holds for 1.5 s)
    let last = await tracesOf(page);
    for (let i = 0; i < 20; i++) {
      await page.waitForTimeout(1_500);
      const now = await tracesOf(page);
      if (now === last) return now;
      last = now;
    }
    throw new Error("the trace count never settled");
  };
  const before = await settledTraces();
  const t0 = await page.evaluate(
    () =>
      (
        window as unknown as { __runtimeStore: { getState(): { latest: { t: number } } } }
      ).__runtimeStore.getState().latest.t,
  );
  await page.waitForTimeout(3_000);
  const t1 = await page.evaluate(
    () =>
      (
        window as unknown as { __runtimeStore: { getState(): { latest: { t: number } } } }
      ).__runtimeStore.getState().latest.t,
  );
  expect(t1, "the run kept going").toBeGreaterThan(t0 + 1);
  expect(await tracesOf(page), "no trace from 3 s of ticks").toBe(before);

  // inject: one new trace, and the cache's response fails
  await killCache(page);
  // (the chaos timeline appeared under the open card: the card made room for it)
  const withTimeline = await settledGeometry(page);
  expect(withTimeline.others['[data-testid="chaos-timeline"]']).not.toBeNull();
  expectClear(withTimeline, "timeline after the card");
  await expect.poll(() => tracesOf(page), COLD).toBe(before + 1);
  await page.waitForTimeout(1_500);
  expect(await tracesOf(page), "one trace for one fault").toBe(before + 1);
  const failed = card.locator('[data-kind="response"]', { hasText: "ERROR" });
  await expect(failed.first()).toBeVisible();
  expect(await failed.first().locator("[data-trace-route]").innerText()).toMatch(
    new RegExp(`^${CACHE_NAME} →`),
  );
  // ERROR is the error token, in both themes; the other results are not
  for (const theme of THEMES) {
    await setTheme(page, theme);
    const err = await computed(page, "color", "var(--sf-err)");
    const colors = await traceRowEls(page).evaluateAll((els) =>
      els.map((el) => ({
        result: el.querySelector("[data-trace-result]")!.textContent,
        color: getComputedStyle(el.querySelector("[data-trace-result]")!).color,
        weight: getComputedStyle(el.querySelector("[data-trace-result]")!).fontWeight,
      })),
    );
    expect(
      colors.some((c) => c.result === "ERROR"),
      theme,
    ).toBe(true);
    for (const c of colors) {
      if (c.result === "ERROR") expect(c.color, `${theme} ERROR`).toBe(err);
      else expect(c.color, `${theme} ${c.result}`).not.toBe(err);
      // an ERROR is bold like a HIT; MISS and the plain labels are not
      expect(c.weight, `${theme} ${c.result} weight`).toBe(
        c.result === "ERROR" || c.result === "HIT" ? "600" : "400",
      );
    }
  }

  // the run stops and its snapshot goes: the card is empty again, with no total and no rows, and
  // on request 2/10 neither arrow has a trace to walk to
  await card.getByRole("button", { name: "Next request" }).click();
  await expect(card.getByTestId("trace-index")).toHaveText("2/10");
  await openTab(page, "Simulate");
  await page
    .getByRole("region", { name: "Live traffic" })
    .getByRole("button", { name: "Stop simulation" })
    .click();
  await expect(card.getByTestId("trace-empty")).toBeVisible();
  await expect(card.getByTestId("trace-total")).toHaveCount(0);
  await expect(card.locator("[data-trace-row]")).toHaveCount(0);
  await expect(card.getByRole("button", { name: "Previous request" })).toBeDisabled();
  await expect(card.getByRole("button", { name: "Next request" })).toBeDisabled();
});

test("on a read-only reference tab the card shows the reference's rows (20)", async ({ page }) => {
  await open(page, "/?e2e");
  await analyzedReference(page);
  await expect(page.getByTestId("readonly-hint")).toBeVisible();
  await openTab(page, "Flow");
  const panel = page.getByTestId("flow-panel");
  await expect(panel.getByTestId("flow-total")).toBeVisible(COLD);
  await openTraceCard(page);
  await traced(page);
  const arrows = await flowArrows(panel);
  const rows = await cardRows(page);
  expect(rows.length).toBeGreaterThan(5);
  expect(rows.map((r) => r.route)).toEqual(arrows.map((a) => `${a.from} → ${a.to}`));
  expect(rows[0].route.startsWith("DNS →")).toBe(true);
  expect(rows.every((r) => r.at !== null)).toBe(true);
});

// ---------------------------------------------------------------------------------------------
// Slice 3: the lesson card (criteria 21-30)
// ---------------------------------------------------------------------------------------------

const LESSON = LESSONS["url-shortener"];
const URL_SHORTENER = PROBLEMS.find((p) => p.id === "url-shortener")!;
const TWITTER = PROBLEMS.find((p) => p.id === "twitter-feed")!;
const label = (componentId: string) => SYSTEM_COMPONENTS.find((c) => c.id === componentId)!.label;

test.describe("the lesson card", () => {
  test.use({ viewport: { width: 1440, height: 900 } });
  test.describe.configure({ timeout: 60_000 });

  const card = (page: Page) => page.getByTestId("lesson-card");
  const metricLines = (page: Page) => card(page).locator('[data-lesson-change="metric"]');
  /** The lesson is measured in the engine worker, which a loaded dev server is slow to start. */
  const MEASURED = { timeout: 30_000 };
  const back = (page: Page) => card(page).locator("[data-lesson-back]");
  const next = (page: Page) => card(page).locator("[data-lesson-next]");
  /**
   * One text tone: the element is on screen (exactly one match), and its colour is the design's
   * `--z-<token>` in the theme on show. Soft, so one run names every tone that is wrong.
   */
  async function tone(page: Page, name: string, el: Locator, token: string) {
    await expect.soft(el, `${name} is on screen`).toBeVisible();
    const want = await computed(page, "color", `var(--z-${token})`);
    await expect.soft(el, `${name} tone --z-${token}`).toHaveCSS("color", want);
  }

  const flowNode = (page: Page, componentId: string) =>
    page.locator(`.react-flow__node[data-id^="${componentId}-"]`);

  /** The Lesson tab of the right panel, with the lesson measured (the numbers are on screen). */
  async function openLesson(page: Page, { reference = false } = {}) {
    await open(page, "/");
    await stylesApplied(page);
    if (reference) {
      await page.getByTitle("Load reference solution").click();
      await expect(page.locator(".react-flow__node").first()).toBeVisible();
    }
    await page.getByRole("tab", { name: "Lesson" }).click();
    await expect(card(page)).toBeVisible();
    await expect(metricLines(page).first()).toBeVisible(MEASURED);
  }

  interface Line {
    metric: string;
    before?: number;
    after: number;
    text: string;
  }

  const lines = (page: Page): Promise<Line[]> =>
    metricLines(page).evaluateAll((els) =>
      els.map((el) => ({
        metric: el.getAttribute("data-metric")!,
        before: el.hasAttribute("data-before") ? Number(el.getAttribute("data-before")) : undefined,
        after: Number(el.getAttribute("data-after")),
        text: (el.textContent ?? "").replace(/\s+/g, " ").trim(),
      })),
    );

  /** Every step's metric lines, walking Next to the last step. */
  async function walk(page: Page): Promise<Line[][]> {
    const all: Line[][] = [];
    for (let i = 0; i < LESSON.steps.length; i++) {
      await expect(card(page)).toContainText(`Step ${i + 1} of 5`);
      await expect(metricLines(page).first()).toBeVisible(MEASURED);
      all.push(await lines(page));
      if (i < LESSON.steps.length - 1) await next(page).click();
    }
    return all;
  }

  const byMetric = (ls: Line[]) => new Map(ls.map((l) => [l.metric, l]));

  // -----------------------------------------------------------------------------------------
  // Criteria 22 and 23: the card
  // -----------------------------------------------------------------------------------------

  test("with the URL Shortener the card shows step 1 of 5, its anatomy and Back and Next", async ({
    page,
  }) => {
    await openLesson(page);
    await expect(card(page)).toContainText("Step 1 of 5");
    const track = card(page).getByRole("list", { name: "Lesson steps" });
    await expect(track.getByRole("listitem")).toHaveText([
      "Problem",
      "Technique",
      "Technique",
      "Failure",
      "Summary",
    ]);
    await expect(back(page)).toBeDisabled();

    for (let i = 0; i < LESSON.steps.length; i++) {
      const step = LESSON.steps[i];
      await expect(card(page)).toContainText(`Step ${i + 1} of 5`);
      // exactly the current item is `aria-current="step"`
      await expect(track.locator('[aria-current="step"]')).toHaveCount(1);
      await expect(track.getByRole("listitem").nth(i)).toHaveAttribute("aria-current", "step");
      // the track is filled up to the current step
      await expect(track.locator('[data-reached="true"]')).toHaveCount(i + 1);
      await expect(track.locator("[data-reached]")).toHaveCount(LESSON.steps.length);
      // ... and drawn so: the bars up to the current step share one colour, the rest another;
      // the current kind is the bold one; the five kinds sit in one row, in order
      const look = await track.getByRole("listitem").evaluateAll((items) =>
        items.map((item) => {
          const bar = item.querySelector("[data-reached]")!;
          const box = item.getBoundingClientRect();
          return {
            bar: getComputedStyle(bar).backgroundColor,
            weight: getComputedStyle(item).fontWeight,
            left: box.left,
            top: Math.round(box.top),
          };
        }),
      );
      expect(look).toHaveLength(LESSON.steps.length);
      const reachedBars = new Set(look.slice(0, i + 1).map((l) => l.bar));
      expect(reachedBars.size).toBe(1);
      const restBars = new Set(look.slice(i + 1).map((l) => l.bar));
      expect(restBars.size).toBe(i < LESSON.steps.length - 1 ? 1 : 0);
      for (const bar of restBars) expect(reachedBars.has(bar)).toBe(false);
      expect(look.map((l) => l.weight === look[i].weight)).toEqual(
        look.map((_, k) => k === i), // only the current kind has its weight
      );
      expect(Number(look[i].weight)).toBeGreaterThan(Number(look[(i + 1) % 5].weight));
      expect(new Set(look.map((l) => l.top)).size).toBe(1);
      expect(look.map((l) => l.left)).toEqual(look.map((l) => l.left).sort((a, b) => a - b));
      expect(new Set(look.map((l) => l.left)).size).toBe(LESSON.steps.length);
      await expect(card(page).locator("[data-lesson-title]")).toHaveText(step.title);
      await expect(card(page).locator("[data-lesson-narrative]")).toHaveText(step.narrative);
      await expect(card(page).locator("[data-lesson-key-idea]")).toContainText(step.keyIdea);
      await expect(card(page).getByText("What changed", { exact: true })).toBeVisible();
      await expect(card(page).getByText("In the interview, say", { exact: true })).toBeVisible();
      await expect(card(page).getByRole("checkbox")).toHaveCount(step.say.length);
      for (let k = 0; k < step.say.length; k++)
        await expect(card(page).getByRole("checkbox").nth(k)).toHaveAccessibleName(step.say[k]);
      await expect(card(page).locator("[data-lesson-mistake]")).toHaveCount(step.mistake ? 1 : 0);
      if (step.mistake)
        await expect(card(page).locator("[data-lesson-mistake]")).toContainText(step.mistake);
      if (i > 0) await expect(back(page)).toBeEnabled();
      // Back and Next stay inside the card, side by side, whatever the next title's length
      const [cardBox, backBox, nextBox, labelBox] = await Promise.all([
        card(page).boundingBox(),
        back(page).boundingBox(),
        next(page).boundingBox(),
        next(page).locator("span").boundingBox(),
      ]);
      // (the label is cut with an ellipsis inside the button, never drawn past it)
      expect(labelBox!.x + labelBox!.width).toBeLessThanOrEqual(nextBox!.x + nextBox!.width);
      expect(backBox!.x).toBeGreaterThanOrEqual(cardBox!.x - 1);
      expect(nextBox!.x + nextBox!.width).toBeLessThanOrEqual(cardBox!.x + cardBox!.width + 1);
      expect(nextBox!.x).toBeGreaterThanOrEqual(backBox!.x + backBox!.width);
      if (i < LESSON.steps.length - 1) {
        await expect(next(page)).toBeEnabled();
        await expect(next(page)).toHaveAccessibleName(`Next: ${LESSON.steps[i + 1].title}`);
        await next(page).click();
      } else {
        await expect(next(page)).toBeDisabled();
        await expect(next(page)).toHaveAccessibleName("Next");
      }
    }
    // Back moves one step, all the way
    for (let i = LESSON.steps.length - 1; i > 0; i--) {
      await back(page).click();
      await expect(card(page)).toContainText(`Step ${i} of 5`);
    }
    await expect(back(page)).toBeDisabled();
  });

  test("while the tab's code loads, the tab says Loading and then shows the card", async ({
    page,
  }) => {
    await open(page, "/");
    await expect(page.getByRole("tab", { name: "Props" })).toHaveAttribute("aria-selected", "true");
    // hold every script the page asks for from here on (the Lesson tab's code is fetched on demand)
    // (held until the test lets go, not for a fixed time: a slow run cannot outlast the hold)
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    await page.route(/\.js(\?|$)/, async (route) => {
      await released;
      await route.continue();
    });
    await page.getByRole("tab", { name: "Lesson" }).click();
    await expect(page.getByText("Loading…", { exact: true })).toBeVisible();
    // the placeholder is in the muted tone, in both themes
    for (const theme of THEMES) {
      await setTheme(page, theme);
      await tone(page, `${theme} Loading`, page.getByText("Loading…", { exact: true }), "400");
    }
    // the code arrives only now, and the card replaces the placeholder
    release();
    await expect(card(page)).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText("Loading…", { exact: true })).toHaveCount(0);
  });

  test("the card is taller than the panel and scrolls inside it: the wheel reaches Next", async ({
    page,
  }) => {
    await openLesson(page);
    const view = card(page).locator('xpath=ancestor::*[@data-slot="scroll-area-viewport"][1]');
    const measure = () =>
      view.evaluate((el) => ({
        scrollTop: el.scrollTop,
        scrollable: el.scrollHeight - el.clientHeight,
        bottom: el.getBoundingClientRect().bottom,
        innerHeight: window.innerHeight,
      }));
    const before = await measure();
    // the tab's content fills the panel below the tabs, shrinks to it and clips what overflows it
    const content = card(page).locator('xpath=ancestor::*[@role="tabpanel"][1]');
    await expect(content).toHaveCSS("flex-grow", "1");
    await expect(content).toHaveCSS("min-height", "0px");
    await expect(content).toHaveCSS("overflow", "hidden");
    // the viewport is the panel's own height (inside the window), and the card overflows it
    expect(before.bottom).toBeLessThanOrEqual(before.innerHeight);
    expect(before.scrollable).toBeGreaterThan(40);
    expect(before.scrollTop).toBe(0);
    const box = (await card(page).boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + 60);
    await page.mouse.wheel(0, 600);
    await expect.poll(async () => (await measure()).scrollTop).toBeGreaterThan(40);
    // scrolled to the end, Next is on screen
    await expect
      .poll(async () => (await next(page).boundingBox())!.y)
      .toBeLessThan(before.innerHeight);
  });

  test("while the lesson is measured the list says Measuring", async ({ page }) => {
    // hold every message to the engine worker back, so the measurement cannot finish at once
    await page.addInitScript(() => {
      const post = Worker.prototype.postMessage as (this: Worker, ...args: unknown[]) => void;
      Worker.prototype.postMessage = function (this: Worker, ...args: unknown[]) {
        setTimeout(() => post.apply(this, args), 1500);
      } as Worker["postMessage"];
    });
    await open(page, "/");
    await page.getByRole("tab", { name: "Lesson" }).click();
    await expect(card(page).getByText("Measuring…")).toBeVisible();
    await expect(metricLines(page)).toHaveCount(0);
    await expect(metricLines(page).first()).toBeVisible({ timeout: 30_000 });
    await expect(card(page).getByText("Measuring…")).toHaveCount(0);
  });

  test("a measurement that fails says so and shows no numbers; a failed measurement is tried again the next time the lesson opens", async ({
    page,
  }) => {
    // While the flag is on, the engine worker answers every analysis with a bare null (a reply the
    // client takes as an answer, so there is no in-thread fallback): the lesson reads none of it.
    await page.addInitScript(() => {
      const w = window as unknown as { __failAnalysis: boolean };
      w.__failAnalysis = false;
      const Real = window.Worker;
      window.Worker = class extends Real {
        postMessage(message: unknown, ...rest: unknown[]) {
          const call = message as { id?: string; type?: string; path?: string[] };
          const analysis = call.path?.[0]?.startsWith("analyzeGraph");
          if (w.__failAnalysis && call.type === "APPLY" && analysis) {
            queueMicrotask(() =>
              this.dispatchEvent(
                new MessageEvent("message", { data: { id: call.id, type: "RAW", value: null } }),
              ),
            );
            return;
          }
          (super.postMessage as (...a: unknown[]) => void)(message, ...rest);
        }
      };
    });
    const setFailing = (on: boolean) =>
      page.evaluate((v) => {
        (window as unknown as { __failAnalysis: boolean }).__failAnalysis = v;
      }, on);
    await open(page, "/");
    await setFailing(true);
    await page.getByRole("tab", { name: "Lesson" }).click();
    await expect(card(page)).toBeVisible();
    await expect(card(page).getByRole("alert")).toHaveText(
      "This lesson could not be measured. Close the tab and open it again.",
    );
    await expect(card(page).getByText("Measuring…")).toHaveCount(0);
    await expect(metricLines(page)).toHaveCount(0);
    // the alert is in the error tone, in both themes (and not in the card's own ink)
    for (const theme of THEMES) {
      await setTheme(page, theme);
      const err = await computed(page, "color", "var(--sf-err)");
      const ink = await computed(page, "color", "var(--sf-ink)");
      expect(err, `${theme} tokens`).not.toBe(ink);
      await expect(card(page).getByRole("alert")).toHaveCSS("color", err);
    }
    // the card around the failure still works
    await next(page).click();
    await expect(card(page)).toContainText("Step 2 of 5");
    await expect(card(page).getByRole("alert")).toBeVisible();
    await expect(metricLines(page)).toHaveCount(0);

    // the engine answers again: leaving the tab and coming back measures the lesson once more
    await setFailing(false);
    await page.getByRole("tab", { name: "Props" }).click();
    await page.getByRole("tab", { name: "Lesson" }).click();
    await expect(metricLines(page).first()).toBeVisible({ timeout: 30_000 });
    await expect(card(page).getByRole("alert")).toHaveCount(0);
  });

  test("each metric line carries its before and after, formatted, and chains from step to step", async ({
    page,
  }) => {
    await openLesson(page);
    const all = await walk(page);
    const slo = problemSlo(URL_SHORTENER.requirements).latency.thresholdMs;

    for (let i = 0; i < all.length; i++) {
      // the step's own metrics, in its order
      expect(all[i].map((l) => l.metric)).toEqual(LESSON.steps[i].metrics);
      for (const l of all[i]) {
        expect(Number.isFinite(l.after)).toBe(true);
        // the line is named, and the focus load after the component the step looks at
        expect(l.text).toContain(
          lessonMetricLabel(l.metric as LessonMetric, label(LESSON.steps[i].focus)),
        );
        expect(l.text).toContain(formatLessonMetric(l.metric as LessonMetric, l.after, "USD"));
        if (l.before !== undefined) {
          expect(Number.isFinite(l.before)).toBe(true);
          expect(l.text).toContain(formatLessonMetric(l.metric as LessonMetric, l.before, "USD"));
        }
        // only the p99 line shows the problem's target
        if (l.metric === "p99") expect(l.text).toContain(formatSloTarget(slo));
        else expect(l.text).not.toContain("SLO target");
      }
    }

    // step 1 has nothing to compare with
    expect(all[0].every((l) => l.before === undefined)).toBe(true);

    // steps 2, 3 and 4 read against the step before: what was after is now before
    for (const i of [1, 2, 3]) {
      const prev = byMetric(all[i - 1]);
      for (const l of all[i]) {
        const was = prev.get(l.metric);
        if (!was) continue; // (the steps list different metrics: only what both show is chained)
        expect(l.before, `step ${i + 1} ${l.metric}`).toBe(was.after);
      }
    }
    // at least the latency, the errors and the throughput were chained on every one of them
    for (const i of [1, 2, 3])
      for (const m of ["p99", "errorRate", "throughput"])
        expect(byMetric(all[i]).get(m)?.before, `step ${i + 1} ${m}`).toBeDefined();
    // step 4 is the same graph as step 3, broken: the database takes more
    const flushed = byMetric(all[3]).get("focusRps")!;
    expect(flushed.after).toBeGreaterThan(flushed.before!);
    expect(flushed.before).toBe(byMetric(all[2]).get("focusRps")!.after);

    // step 5: before is step 1, after is step 3
    const first = byMetric(all[0]);
    const third = byMetric(all[2]);
    for (const l of all[4]) {
      if (first.has(l.metric))
        expect(l.before, `step 5 ${l.metric}`).toBe(first.get(l.metric)!.after);
      if (third.has(l.metric))
        expect(l.after, `step 5 ${l.metric}`).toBe(third.get(l.metric)!.after);
    }
    expect(byMetric(all[4]).get("costMonthly")!.before).toBeDefined();
  });

  test("the structure lines name what a step adds, removes and resizes", async ({ page }) => {
    await openLesson(page);
    const structural = (kind: string) => card(page).locator(`[data-lesson-change="${kind}"]`);
    // step 1: nothing to compare with
    await expect(structural("added")).toHaveCount(0);
    await expect(structural("removed")).toHaveCount(0);
    await expect(structural("instances")).toHaveCount(0);
    // step 2 adds the load balancer and resizes the app and database tiers
    await next(page).click();
    await expect(structural("added")).toHaveText([`Added ${label("load-balancer")}, 2 instances`]);
    await expect(structural("removed")).toHaveCount(0);
    await expect(structural("instances")).toHaveText([
      `${label("app-server")}: 1 → 45 instances`,
      `${label("nosql-db")}: 1 → 2 instances`,
    ]);
    // each line names its component's id, for anything that reads the card
    await expect(structural("added")).toHaveAttribute("data-component", "load-balancer");
    await expect(structural("instances").nth(0)).toHaveAttribute("data-component", "app-server");
    await expect(structural("instances").nth(1)).toHaveAttribute("data-component", "nosql-db");
    // step 3 adds what the reference adds around them
    await next(page).click();
    await expect(structural("added")).toHaveCount(5);
    await expect(structural("added").filter({ hasText: label("cache") })).toHaveCount(1);
    await expect(structural("instances")).toHaveCount(0);
    // step 4 breaks the same graph: nothing is added or removed
    await next(page).click();
    await expect(structural("added")).toHaveCount(0);
    await expect(structural("instances")).toHaveCount(0);
    // step 5 is read against step 1
    await next(page).click();
    await expect(structural("added")).toHaveCount(6);
    await expect(structural("instances")).toHaveCount(2);
  });

  test("the arrow between a before and an after is hidden from assistive technology; the tick boxes do not shrink", async ({
    page,
  }) => {
    await openLesson(page);
    // step 1 has no before, so no arrow
    await expect(metricLines(page).locator("span", { hasText: "→" })).toHaveCount(0);
    await next(page).click();
    await expect(card(page)).toContainText("Step 2 of 5");
    await expect(metricLines(page).first()).toBeVisible(MEASURED);
    // one arrow on every line that has a before, and each is decorative
    const withBefore = await metricLines(page).evaluateAll(
      (els) => els.filter((el) => el.hasAttribute("data-before")).length,
    );
    expect(withBefore).toBeGreaterThan(0);
    const arrows = metricLines(page).locator("span", { hasText: /^→$/ });
    await expect(arrows).toHaveCount(withBefore);
    for (const arrow of await arrows.all())
      await expect(arrow).toHaveAttribute("aria-hidden", "true");
    // the tick boxes keep their size when the line beside them is long
    const boxes = card(page).getByRole("checkbox");
    expect(await boxes.count()).toBeGreaterThan(0);
    for (const box of await boxes.all()) await expect(box).toHaveCSS("flex-shrink", "0");
  });

  test("the boxes and buttons are worded as the design words them", async ({ page }) => {
    await openLesson(page);
    await expect(card(page).locator("[data-lesson-key-idea] p").first()).toHaveText("Key idea");
    await expect(card(page).locator("[data-lesson-mistake] p").first()).toHaveText(
      "Common mistake",
    );
    await expect(back(page)).toHaveAccessibleName("Back");
    await expect(card(page).locator("[data-lesson-focus]")).toHaveAccessibleName("Show on canvas");
  });

  test("the Lesson tab is dressed like the other tabs of the panel", async ({ page }) => {
    await openLesson(page);
    const lesson = page.getByRole("tab", { name: "Lesson" });
    const props = page.getByRole("tab", { name: "Props" });
    await expect(lesson).toHaveAttribute("aria-selected", "true");
    const read = (tab: Locator) =>
      tab.evaluate((el) => {
        const s = getComputedStyle(el);
        return {
          height: s.height,
          fontSize: s.fontSize,
          paddingLeft: s.paddingLeft,
          paddingRight: s.paddingRight,
          background: s.backgroundColor,
          color: s.color,
        };
      });
    /** The tab's style once its colours have stopped easing (two reads 100 ms apart agree). */
    const dress = async (tab: Locator) => {
      let previous = JSON.stringify(await read(tab));
      for (let i = 0; i < 30; i++) {
        await page.waitForTimeout(100);
        const now = JSON.stringify(await read(tab));
        if (now === previous) return JSON.parse(now) as Awaited<ReturnType<typeof read>>;
        previous = now;
      }
      throw new Error("the tab's style never settled");
    };
    // both selected, one after the other: the same size, spacing, fill and tone
    const selectedLesson = await dress(lesson);
    await props.click();
    await expect(props).toHaveAttribute("aria-selected", "true");
    await expect(lesson).toHaveAttribute("aria-selected", "false");
    expect(selectedLesson).toEqual(await dress(props));
    expect(selectedLesson.height).toBe("28px");
    // the selected tab is lit: its fill is not the unselected tab's
    const unselectedLesson = await dress(lesson);
    expect(selectedLesson.background).not.toBe(unselectedLesson.background);
    // and the unselected Lesson tab is dressed as the unselected Props tab is
    await lesson.click();
    await expect(lesson).toHaveAttribute("aria-selected", "true");
    expect(unselectedLesson).toEqual(await dress(props));
  });

  test("the card's fills, borders, cursors and rows are the design's, in both themes", async ({
    page,
  }) => {
    await openLesson(page);
    const root = card(page);
    const soft = expect.soft;
    /** What the browser computes for a property of an element with these classes. */
    const probe = (classes: string, prop: string) =>
      page.evaluate(
        ([c, p]) => {
          const el = document.createElement("span");
          el.className = c;
          document.body.appendChild(el);
          const out = getComputedStyle(el).getPropertyValue(p);
          el.remove();
          return out;
        },
        [classes, prop],
      );
    const style = (el: Locator, prop: string) =>
      el.evaluate((node, p) => getComputedStyle(node).getPropertyValue(p), prop);
    // (step 1 carries a common mistake, so everything below is on screen at once)
    expect(LESSON.steps[0].mistake).toBeTruthy();

    for (const theme of THEMES) {
      await setTheme(page, theme);
      await expect(root).toContainText("Step 1 of 5");
      const at = (what: string) => `${theme} ${what}`;

      // the track: a block bar, orange up to the step and grey after it, hidden from assistive tech
      const bars = root.locator("[data-reached]");
      await expect(bars).toHaveCount(LESSON.steps.length);
      const orange = await probe("bg-orange-500", "background-color");
      const grey = await probe("bg-zinc-700", "background-color");
      for (let i = 0; i < LESSON.steps.length; i++) {
        const bar = bars.nth(i);
        await soft(bar, at(`bar ${i} is decorative`)).toHaveAttribute("aria-hidden", "true");
        soft(await style(bar, "display"), at(`bar ${i} display`)).toBe("block");
        soft((await bar.boundingBox())!.height, at(`bar ${i} height`)).toBeGreaterThan(2);
        soft(await style(bar, "background-color"), at(`bar ${i} fill`)).toBe(
          i === 0 ? orange : grey,
        );
      }

      // the key idea: a box with an orange rule on its left
      const idea = root.locator("[data-lesson-key-idea]");
      soft(await style(idea, "background-color"), at("key idea fill")).toBe(
        await probe("bg-zinc-800", "background-color"),
      );
      soft(await style(idea, "border-top-color"), at("key idea border")).toBe(
        await probe("border-zinc-700", "border-top-color"),
      );
      soft(await style(idea, "border-top-width"), at("key idea border width")).toBe("1px");
      soft(await style(idea, "border-left-color"), at("key idea rule")).toBe(orange);
      soft(await style(idea, "border-left-width"), at("key idea rule width")).toBe("2px");

      // a metric line wraps, on the text baseline
      const line = metricLines(page).first();
      soft(await style(line, "display"), at("metric line display")).toBe("flex");
      soft(await style(line, "flex-wrap"), at("metric line wrap")).toBe("wrap");
      soft(await style(line, "align-items"), at("metric line align")).toBe("baseline");
      // the p99 line names its target in parentheses
      await soft(root.locator('[data-metric="p99"] span').last(), at("p99 target")).toHaveText(
        `(${formatSloTarget(problemSlo(URL_SHORTENER.requirements).latency.thresholdMs)})`,
      );

      // an "In the interview, say" item: the label is clickable, the box sits on the first line
      const say = root.locator("label").first();
      soft(await style(say, "display"), at("say display")).toBe("flex");
      soft(await style(say, "cursor"), at("say cursor")).toBe("pointer");
      soft(await style(say, "align-items"), at("say align")).toBe("flex-start");

      // "Show on canvas": its row wraps; the button is outlined, as Back is
      const focus = root.locator("[data-lesson-focus]");
      const focusRow = focus.locator("xpath=..");
      soft(await style(focusRow, "flex-wrap"), at("focus row wrap")).toBe("wrap");
      soft(await style(focusRow, "align-items"), at("focus row align")).toBe("center");
      const nav = back(page).locator("xpath=..");
      soft(await style(nav, "justify-content"), at("nav spread")).toBe("space-between");
      soft(await style(nav, "align-items"), at("nav align")).toBe("center");
      for (const [name, button] of [
        ["Show on canvas", focus],
        ["Back", back(page)],
      ] as const) {
        const border = await style(button, "border-top-color");
        soft(border, at(`${name} is outlined`)).not.toBe("rgba(0, 0, 0, 0)");
        soft(border, at(`${name} is outlined`)).not.toBe("transparent");
      }

      // the mistake box: an amber wash and rule
      const mistake = root.locator("[data-lesson-mistake]");
      await expect(mistake).toBeVisible();
      soft(await style(mistake, "background-color"), at("mistake fill")).toBe(
        await probe("bg-amber-500/10", "background-color"),
      );
      soft(await style(mistake, "border-top-color"), at("mistake border")).toBe(
        await probe("border-amber-500/40", "border-top-color"),
      );
      soft(await style(mistake, "border-top-width"), at("mistake border width")).toBe("1px");
      // Back is outlined, Next is the filled button
      soft(await style(back(page), "background-color"), at("Back is not Next's fill")).not.toBe(
        await style(next(page), "background-color"),
      );
    }
  });

  test("the cost line follows the display currency", async ({ page }) => {
    await page.addInitScript(
      ({ key, version }) => {
        if (!localStorage.getItem(key))
          localStorage.setItem(
            key,
            JSON.stringify({ state: { step: "design", currency: "BRL" }, version }),
          );
      },
      { key: APP_STORAGE_KEY, version: STORE_VERSION },
    );
    await openLesson(page);
    const cost = byMetric(await lines(page)).get("costMonthly")!;
    expect(cost.text).toContain(formatLessonMetric("costMonthly", cost.after, "BRL"));
    expect(cost.text).toContain("R$");
    // the summary reads the cost against step 1: both figures are in the currency
    for (let i = 0; i < 4; i++) await next(page).click();
    await expect(card(page)).toContainText("Step 5 of 5");
    const summary = byMetric(await lines(page)).get("costMonthly")!;
    expect(summary.before).toBeDefined();
    expect(summary.text).toContain(formatLessonMetric("costMonthly", summary.before!, "BRL"));
    expect(summary.text).toContain(formatLessonMetric("costMonthly", summary.after, "BRL"));
    expect(summary.text).not.toMatch(/(^|[^R])\$\d/); // no dollar figure
  });

  // -----------------------------------------------------------------------------------------
  // Criterion 21: the tab and where it opens
  // -----------------------------------------------------------------------------------------

  test("a step change opens the Lesson tab first in Design, Simulate and Failures, a page load keeps Props", async ({
    page,
  }) => {
    await open(page, "/", "problem");
    for (const step of ["design", "simulate", "failures"] as const) {
      await goToStep(page, step);
      await expect(page.locator('[role="tab"][aria-selected="true"]').first()).toHaveText(
        /^Lesson/,
      );
      await expect(card(page)).toBeVisible();
      // it is also the first one on screen (the tabs' order is visual, set by CSS)
      const lefts = await page
        .getByRole("tablist")
        .filter({ has: page.getByRole("tab", { name: "Lesson" }) })
        .getByRole("tab")
        .evaluateAll((tabs) =>
          tabs.map((t) => ({ name: t.textContent, left: t.getBoundingClientRect().left })),
        );
      expect(lefts.length).toBeGreaterThan(2);
      const lesson = lefts.find((t) => t.name === "Lesson")!;
      for (const other of lefts.filter((t) => t !== lesson))
        expect(lesson.left, `${step}: Lesson before ${other.name}`).toBeLessThan(other.left);
    }
    await goToStep(page, "evaluate");
    await expect(page.getByRole("tab", { name: "Lesson" })).toHaveCount(0);
    // Back from Evaluate opens it again
    await goToStep(page, "failures");
    await expect(page.getByRole("tab", { name: "Lesson" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    // a reload keeps today's opening tab
    await page.reload();
    await expect(page.locator(".react-flow")).toBeVisible();
    expect(await currentStep(page)).toBe("failures");
    await expect(page.locator('[role="tab"][aria-selected="true"]').first()).toHaveText(/^Props/);
  });

  // -----------------------------------------------------------------------------------------
  // Criteria 26 and 28: changing step changes only what is visible; nothing is persisted
  // -----------------------------------------------------------------------------------------

  const storage = (page: Page) =>
    page.evaluate(() => JSON.stringify(Object.entries(localStorage).sort()));

  test("going through every step changes no graph, undo entry, saved data, fault or live run", async ({
    page,
  }) => {
    // (?e2e exposes the runtime store in a production build too, as CI runs it)
    await open(page, "/?e2e");
    await quickAdd(page, "Client");
    await quickAdd(page, "App Server");
    const nodes = page.locator(".react-flow__node");
    await expect(nodes).toHaveCount(2);
    const undo = page.getByRole("button", { name: "Undo", exact: true });
    await expect(undo).toBeEnabled();

    // a live run with a fault in it
    await goToStep(page, "simulate");
    await page.getByRole("button", { name: "Simulate", exact: true }).first().click();
    const live = page.getByRole("group", { name: "Live simulation" });
    await expect(live.getByRole("button", { name: "Pause live traffic" })).toBeVisible();
    await goToStep(page, "failures");
    await openTab(page, /Chaos/);
    const panel = page.getByTestId("chaos-panel");
    await panel.getByRole("button", { name: "Kill node" }).click();
    await panel.getByTestId("chaos-target").selectOption({ label: "App Server" });
    await panel.getByRole("checkbox", { name: "Heal automatically" }).uncheck();
    const inject = panel.getByTestId("chaos-inject");
    await inject.evaluate((el) => el.scrollIntoView({ block: "center" }));
    await inject.click();
    await expect(
      panel.getByTestId("chaos-active").getByText("Kill node · App Server"),
    ).toBeVisible();
    const faults = () => page.getByTestId("chaos-timeline").getByText("Kill node · App Server");
    await expect(faults()).toHaveCount(1);

    await page.getByRole("tab", { name: "Lesson" }).click();
    await expect(metricLines(page).first()).toBeVisible(MEASURED);
    const clock = () =>
      page.evaluate(() => {
        const s = (
          window as unknown as {
            __runtimeStore: { getState: () => { simTimeSec: number; playback: string } };
          }
        ).__runtimeStore.getState();
        return { t: s.simTimeSec, playback: s.playback };
      });
    const before = { storage: await storage(page), run: await clock() };
    expect(before.run.playback).toBe("running");

    for (let i = 0; i < 4; i++) await next(page).click();
    await expect(card(page)).toContainText("Step 5 of 5");
    for (let i = 0; i < 4; i++) await back(page).click();
    await expect(card(page)).toContainText("Step 1 of 5");

    // the failure step's fault was measured off the canvas: the run still holds the one fault
    await expect(faults()).toHaveCount(1);
    await expect(page.getByRole("tab", { name: /Chaos/ })).toContainText("1");
    expect(await storage(page)).toBe(before.storage);
    const after = await clock();
    expect(after.playback).toBe("running"); // not paused, stopped or reset
    expect(after.t).toBeGreaterThanOrEqual(before.run.t);
    await expect(nodes).toHaveCount(2);
    // exactly the two adds are on the undo stack: two undos empty it, a third entry would remain
    await undo.click();
    await undo.click();
    await expect(nodes).toHaveCount(0);
    await expect(undo).toBeDisabled();
  });

  test("the step and the ticks are not persisted: a reload, or another problem, starts at step 1", async ({
    page,
  }) => {
    await openLesson(page);
    const stored = await storage(page);
    await card(page).getByRole("checkbox").first().check();
    await next(page).click();
    await next(page).click();
    await card(page).getByRole("checkbox").nth(1).check();
    await expect(card(page)).toContainText("Step 3 of 5");
    expect(await storage(page)).toBe(stored);

    // a tab switch inside the panel keeps the step
    await page.getByRole("tab", { name: "Props" }).click();
    await page.getByRole("tab", { name: "Lesson" }).click();
    await expect(card(page)).toContainText("Step 3 of 5");
    await expect(card(page).getByRole("checkbox").nth(1)).toBeChecked();

    // another problem and back
    await chooseProblem(page, TWITTER.title);
    await expect(page.getByTestId("lesson-fallback")).toBeVisible();
    await chooseProblem(page, URL_SHORTENER.title);
    await expect(card(page)).toContainText("Step 1 of 5");
    await expect(card(page).getByRole("checkbox").first()).not.toBeChecked();
    await next(page).click();
    await next(page).click();
    await expect(card(page).getByRole("checkbox").nth(1)).not.toBeChecked();

    // a reload
    await page.reload();
    await expect(page.locator(".react-flow")).toBeVisible();
    await page.getByRole("tab", { name: "Lesson" }).click();
    await expect(card(page)).toContainText("Step 1 of 5");
    for (const box of await card(page).getByRole("checkbox").all())
      await expect(box).not.toBeChecked();
  });

  test("ticks stay with their step while the lesson moves", async ({ page }) => {
    await openLesson(page);
    await card(page).getByRole("checkbox").first().check();
    await next(page).click();
    await expect(card(page).getByRole("checkbox").first()).not.toBeChecked();
    // a tick of the second step is that step's, and shows there
    await card(page).getByRole("checkbox").nth(2).check();
    await back(page).click();
    await expect(card(page).getByRole("checkbox").first()).toBeChecked();
    await expect(card(page).getByRole("checkbox").nth(1)).not.toBeChecked();
    await expect(card(page).getByRole("checkbox").nth(2)).not.toBeChecked();
    await next(page).click();
    await expect(card(page).getByRole("checkbox").nth(2)).toBeChecked();
    await expect(card(page).getByRole("checkbox").first()).not.toBeChecked();
    await back(page).click();
    // a tick can be taken back
    await card(page).getByRole("checkbox").first().uncheck();
    await expect(card(page).getByRole("checkbox").first()).not.toBeChecked();
  });

  test("the measurement is kept for the open problem: reopening the tab asks the worker nothing", async ({
    page,
  }) => {
    await page.addInitScript(() => {
      const post = Worker.prototype.postMessage as (this: Worker, ...args: unknown[]) => void;
      (window as unknown as { __posts: number }).__posts = 0;
      Worker.prototype.postMessage = function (this: Worker, ...args: unknown[]) {
        (window as unknown as { __posts: number }).__posts++;
        post.apply(this, args);
      } as Worker["postMessage"];
    });
    await openLesson(page);
    const posts = () => page.evaluate(() => (window as unknown as { __posts: number }).__posts);
    const measured = await posts();
    expect(measured).toBeGreaterThan(0);
    await page.getByRole("tab", { name: "Props" }).click();
    await expect(card(page)).toHaveCount(0);
    // watch the page for a "Measuring…" showing, even for one frame
    await page.evaluate(() => {
      const seen = window as unknown as { __measuringSeen: boolean };
      seen.__measuringSeen = false;
      new MutationObserver(() => {
        if (document.body.textContent?.includes("Measuring…")) seen.__measuringSeen = true;
      }).observe(document.body, { childList: true, subtree: true, characterData: true });
    });
    await page.getByRole("tab", { name: "Lesson" }).click();
    // the numbers are there at once, with no second measuring
    await expect(metricLines(page).first()).toBeVisible({ timeout: 250 });
    expect(
      await page.evaluate(
        () => (window as unknown as { __measuringSeen: boolean }).__measuringSeen,
      ),
    ).toBe(false);
    await next(page).click();
    await expect(metricLines(page).first()).toBeVisible();
    expect(await posts()).toBe(measured);
  });

  // -----------------------------------------------------------------------------------------
  // Criterion 27: Show on canvas
  // -----------------------------------------------------------------------------------------

  const focusButton = (page: Page) => card(page).locator("[data-lesson-focus]");

  /** Where the canvas is not covered: no stage card over the node's box, all of it inside the canvas. */
  const clearOfCards = (page: Page, selector: string) =>
    page.evaluate((sel) => {
      const box = document.querySelector(sel)!.getBoundingClientRect();
      const canvas = document.querySelector(".react-flow")!.getBoundingClientRect();
      const inside =
        box.left >= canvas.left &&
        box.right <= canvas.right &&
        box.top >= canvas.top &&
        box.bottom <= canvas.bottom;
      const covered = [...document.querySelectorAll("[data-stage-card]")].some((c) => {
        const r = c.getBoundingClientRect();
        return (
          r.width > 0 &&
          r.height > 0 &&
          box.left < r.right &&
          box.right > r.left &&
          box.top < r.bottom &&
          box.bottom > r.top
        );
      });
      return inside && !covered;
    }, selector);

  const viewportTransform = (page: Page) =>
    page.evaluate(() => {
      const m = new DOMMatrix(
        getComputedStyle(document.querySelector(".react-flow__viewport")!).transform,
      );
      return { x: m.e, y: m.f, zoom: m.a };
    });

  const nodeSelector = (componentId: string) => `.react-flow__node[data-id^="${componentId}-"]`;

  /** The part of the canvas the floating cards leave, in screen px (`framedViewport`'s free part). */
  async function freeArea(page: Page) {
    const read = await page.evaluate(() => {
      const box = (el: Element) => {
        const r = el.getBoundingClientRect();
        return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
      };
      return {
        canvas: box(document.querySelector(".react-flow")!),
        stage: [...document.querySelectorAll("[data-stage-card]")]
          .map(box)
          .filter((r) => r.right > r.left && r.bottom > r.top),
      };
    });
    const inset = cardInsets(read.canvas, read.stage);
    return {
      left: read.canvas.left + inset.left,
      top: read.canvas.top + inset.top,
      right: read.canvas.right - inset.right,
      bottom: read.canvas.bottom - inset.bottom,
    };
  }

  /**
   * Click Show on canvas and read the viewport on every frame that follows, all inside the page (a
   * round trip to the test would take longer than the glide itself).
   */
  const clickAndWatchViewport = (page: Page, span = 600) =>
    page.evaluate(
      (span) =>
        new Promise<{
          start: { x: number; y: number; zoom: number };
          frames: { t: number; x: number; y: number; zoom: number }[];
        }>((resolve) => {
          const read = () => {
            const m = new DOMMatrix(
              getComputedStyle(document.querySelector(".react-flow__viewport")!).transform,
            );
            return { x: m.e, y: m.f, zoom: m.a };
          };
          const start = read();
          (document.querySelector("[data-lesson-focus]") as HTMLElement).click();
          const frames: { t: number; x: number; y: number; zoom: number }[] = [];
          const t0 = performance.now();
          const tick = () => {
            frames.push({ t: performance.now() - t0, ...read() });
            if (performance.now() - t0 < span) requestAnimationFrame(tick);
            else resolve({ start, frames });
          };
          requestAnimationFrame(tick);
        }),
      span,
    );

  /** Pan the canvas until the node is off the part of the canvas the cards leave. */
  async function panAway(page: Page, selector: string) {
    for (let drag = 0; drag < 5 && (await clearOfCards(page, selector)); drag++) {
      const spot = await page.evaluate(() => {
        const flow = document.querySelector(".react-flow")!.getBoundingClientRect();
        for (let x = flow.left + 8; x < flow.right; x += 24)
          for (let y = flow.top + 8; y < flow.bottom; y += 24) {
            const hit = document.elementFromPoint(x, y);
            if (hit?.classList.contains("react-flow__pane")) return { x, y };
          }
        return null;
      });
      if (!spot) throw new Error("no empty spot on the canvas pane");
      // (the canvas pans on scroll)
      await page.mouse.move(spot.x, spot.y);
      await page.mouse.wheel(700, -500);
      await page.waitForTimeout(100);
    }
    expect(await clearOfCards(page, selector)).toBe(false);
  }

  test("Show on canvas frames the focus node without a selection or undo change; disabled with a hint when the canvas lacks it", async ({
    page,
  }) => {
    await openLesson(page);
    // an empty canvas has no node of the step's focus component
    await expect(focusButton(page)).toBeDisabled();
    await expect(card(page).getByText("Not on this canvas")).toBeVisible();

    // a canvas with it: the reference holds the app server and the database
    await page.getByTitle("Load reference solution").click();
    await expect(flowNode(page, "app-server")).toBeVisible();
    await expect(focusButton(page)).toBeEnabled();
    await expect(card(page).getByText("Not on this canvas")).toHaveCount(0);
    // the card names the component the button frames
    await expect(
      card(page).getByText(`Focus: ${label("app-server")}`, { exact: true }),
    ).toBeVisible();

    await flowNode(page, "cache").click();
    await expect(flowNode(page, "cache")).toHaveClass(/\bselected\b/);
    const selected = () =>
      page
        .locator(".react-flow__node.selected")
        .evaluateAll((els) => els.map((e) => e.getAttribute("data-id")));
    const undo = page.getByRole("button", { name: "Undo", exact: true });
    const picked = await selected();
    const undoDisabled = await undo.isDisabled();
    const stored = await storage(page);

    const appServer = nodeSelector("app-server");
    await panAway(page, appServer);
    const moved = await viewportTransform(page);
    await focusButton(page).click();
    await expect.poll(() => clearOfCards(page, appServer)).toBe(true);
    expect(await viewportTransform(page)).not.toEqual(moved);
    // one node is framed at 1:1 at most (the canvas's own first fit); the glide takes 300 ms, so
    // the view is polled until it has arrived (a read while it is on its way is a zoom below 1)
    await expect.poll(async () => (await viewportTransform(page)).zoom).toBeCloseTo(1, 2);
    // ... and centred in the part of the canvas the cards leave (the node, not the whole design)
    const offCentre = async () => {
      const framed = (await page.locator(appServer).boundingBox())!;
      const free = await freeArea(page);
      return Math.max(
        Math.abs(framed.x + framed.width / 2 - (free.left + free.right) / 2),
        Math.abs(framed.y + framed.height / 2 - (free.top + free.bottom) / 2),
      );
    };
    await expect.poll(offCentre).toBeLessThan(3);
    expect(await selected()).toEqual(picked);
    expect(await undo.isDisabled()).toBe(undoDisabled);
    expect(await storage(page)).toBe(stored);

    // step 2's focus is the database
    await next(page).click();
    await expect(
      card(page).getByText(`Focus: ${label("nosql-db")}`, { exact: true }),
    ).toBeVisible();
    const database = nodeSelector("nosql-db");
    await panAway(page, database);
    await focusButton(page).click();
    await expect.poll(() => clearOfCards(page, database)).toBe(true);
    expect(await selected()).toEqual(picked);
  });

  test("Show on canvas is disabled when only the focus component is missing", async ({ page }) => {
    await open(page, "/");
    await quickAdd(page, "App Server");
    await page.getByRole("tab", { name: "Lesson" }).click();
    await expect(metricLines(page).first()).toBeVisible(MEASURED);
    // step 1's focus is the app server, step 2's the database
    await expect(focusButton(page)).toBeEnabled();
    await next(page).click();
    await expect(focusButton(page)).toBeDisabled();
    await expect(card(page).getByText("Not on this canvas")).toBeVisible();
    await expect(focusButton(page)).toHaveAccessibleDescription("Not on this canvas");
    await back(page).click();
    await expect(focusButton(page)).toBeEnabled();
    await expect(card(page).getByText("Not on this canvas")).toHaveCount(0);
    // nothing to describe, so no description points at a hint that is not there
    await expect(focusButton(page)).not.toHaveAttribute("aria-describedby", /.*/);
  });

  test("Show on canvas frames all the instance cards of an expanded node", async ({ page }) => {
    await open(page, "/");
    await page.getByTitle("Load reference solution").click();
    await flowNode(page, "app-server")
      .getByRole("button", { name: "Show the 45 instances" })
      .click();
    await expect(page.getByTestId("instance-card")).toHaveCount(5);
    await page.getByRole("tab", { name: "Lesson" }).click();
    await expect(metricLines(page).first()).toBeVisible(MEASURED);
    const firstCard = '.react-flow__node[data-id^="inst:"][data-id$=":0"]';
    const lastCard = '.react-flow__node[data-id^="inst:"][data-id$=":4"]';
    await panAway(page, firstCard);
    await focusButton(page).click();
    await expect.poll(() => clearOfCards(page, firstCard)).toBe(true);
    await expect.poll(() => clearOfCards(page, lastCard)).toBe(true);
  });

  test("Show on canvas zooms out to the zoom that fits all the instance cards in the part the cards leave", async ({
    page,
  }) => {
    // measured: the 5 cards frame at scale 1 at 720 px high, 0.82 at 560 and 0.52 at 440
    await page.setViewportSize({ width: 1280, height: 440 });
    await open(page, "/");
    await page.getByTitle("Load reference solution").click();
    await flowNode(page, "app-server")
      .getByRole("button", { name: "Show the 45 instances" })
      .click();
    await expect(page.getByTestId("instance-card")).toHaveCount(5);
    await page.getByRole("tab", { name: "Lesson" }).click();
    await expect(metricLines(page).first()).toBeVisible(MEASURED);
    const firstCard = '.react-flow__node[data-id^="inst:"][data-id$=":0"]';
    const lastCard = '.react-flow__node[data-id^="inst:"][data-id$=":4"]';
    await panAway(page, firstCard);
    await focusButton(page).click();
    await expect.poll(() => clearOfCards(page, firstCard)).toBe(true);
    await expect.poll(() => clearOfCards(page, lastCard)).toBe(true);
    // settled: the same zoom on two reads 400 ms apart (the glide takes 300 ms)
    let previous = -1;
    await expect
      .poll(async () => {
        const { zoom } = await viewportTransform(page);
        const still = Math.abs(zoom - previous) < 1e-4;
        previous = zoom;
        return still;
      })
      .toBe(true);
    // The zoom that frames the cards `CARD_FIT_MARGIN` px inside the part the stage cards leave,
    // worked out from the DOM as `framedViewport` does: any floor above it holds the view above
    // it, so the cards overflow what is left and the zoom reads higher than this.
    const read = await page.evaluate(() => {
      const box = (el: Element) => {
        const r = el.getBoundingClientRect();
        return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
      };
      const cards = [...document.querySelectorAll('.react-flow__node[data-id^="inst:"]')].map(box);
      return {
        zoom: new DOMMatrix(
          getComputedStyle(document.querySelector(".react-flow__viewport")!).transform,
        ).a,
        canvas: box(document.querySelector(".react-flow")!),
        stage: [...document.querySelectorAll("[data-stage-card]")]
          .map(box)
          .filter((r) => r.right > r.left && r.bottom > r.top),
        instances: {
          left: Math.min(...cards.map((c) => c.left)),
          top: Math.min(...cards.map((c) => c.top)),
          right: Math.max(...cards.map((c) => c.right)),
          bottom: Math.max(...cards.map((c) => c.bottom)),
        },
      };
    });
    const inset = cardInsets(read.canvas, read.stage);
    const free = {
      width: read.canvas.right - read.canvas.left - inset.left - inset.right,
      height: read.canvas.bottom - read.canvas.top - inset.top - inset.bottom,
    };
    // the cards' size in flow space: what is on screen over the zoom it is drawn at
    const flow = {
      width: (read.instances.right - read.instances.left) / read.zoom,
      height: (read.instances.bottom - read.instances.top) / read.zoom,
    };
    const expected = Math.min(
      (free.width - 2 * CARD_FIT_MARGIN) / flow.width,
      (free.height - 2 * CARD_FIT_MARGIN) / flow.height,
    );
    // (the window is short enough for the zoom to fall below 1 and above the floor of 0.2)
    expect(expected).toBeLessThan(0.7);
    expect(expected).toBeGreaterThan(0.2);
    expect(Math.abs(read.zoom - expected)).toBeLessThan(0.003);
    await expect.poll(() => clearOfCards(page, firstCard)).toBe(true);
    await expect.poll(() => clearOfCards(page, lastCard)).toBe(true);
  });

  test("reduced motion: Show on canvas moves the view at once", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await openLesson(page, { reference: true });
    await panAway(page, nodeSelector("app-server"));
    const { start, frames } = await clickAndWatchViewport(page);
    const last = frames[frames.length - 1];
    expect({ x: last.x, y: last.y }).not.toEqual({ x: start.x, y: start.y }); // it moved
    // a glide would be half way 150 ms after the click: the first frame from then on is there
    const later = frames.find((f) => f.t >= 150)!;
    expect(later.x).toBeCloseTo(last.x, 1);
    expect(later.y).toBeCloseTo(last.y, 1);
    expect(later.zoom).toBeCloseTo(last.zoom, 3);
  });

  test("without reduced motion Show on canvas glides there", async ({ page }) => {
    await openLesson(page, { reference: true });
    await panAway(page, nodeSelector("app-server"));
    const { frames } = await clickAndWatchViewport(page, 1500);
    const last = frames[frames.length - 1];
    // a frame 40 ms or more after the click is still on its way (a glide, not a jump)
    const during = frames.find((f) => f.t >= 40)!;
    expect(during.t).toBeLessThan(200);
    expect(Math.abs(during.x - last.x) + Math.abs(during.y - last.y)).toBeGreaterThan(5);
    // The glide's length: the first frame from which the view stays within half a pixel of where
    // it ends. The glide is 300 ms and the view arrives at 290 to 320 ms (measured); the bounds
    // leave room for a busy CI frame yet fail for a jump (a 100 ms glide arrives at about 100 ms)
    // and for a slow drift (a 1000 ms glide arrives at about 950 ms).
    const away = (f: (typeof frames)[number]) =>
      Math.abs(f.x - last.x) > 0.5 ||
      Math.abs(f.y - last.y) > 0.5 ||
      Math.abs(f.zoom - last.zoom) > 0.001;
    const arrived = frames.findIndex((_, i) => !frames.slice(i).some(away));
    const arrival = frames[arrived].t;
    expect(arrival).toBeGreaterThan(200);
    expect(arrival).toBeLessThan(700);
  });

  // On a phone the Lesson tab is in the bottom sheet, which is laid over the lower part of the
  // canvas: what Show on canvas frames must land in the strip the sheet leaves (criterion 27)
  test.describe("on a phone", () => {
    test.use({ hasTouch: true });

    const sheet = (page: Page) => page.locator("[data-bottom-sheet]");
    const PHONES = [
      { width: 375, height: 812 },
      { width: 390, height: 844 },
    ];
    const INSTANCE_CARDS = '.react-flow__node[data-id^="inst:"]';

    /** Go phone-sized and open the Lesson tab in the bottom sheet. */
    async function lessonInSheet(page: Page, size: { width: number; height: number }) {
      await page.setViewportSize(size);
      await page.getByRole("button", { name: "Toggle properties panel" }).click();
      await sheet(page).getByRole("tab", { name: "Lesson" }).click();
      await expect(metricLines(page).first()).toBeVisible(MEASURED);
      // the sheet has slid in: it takes 70% of the height
      await expect
        .poll(async () => (await sheet(page).boundingBox())!.y)
        .toBeLessThan(size.height * 0.3 + 1);
    }

    /** The reference on the canvas (its button lives in the wide top bar: load it first). */
    async function loadReference(page: Page) {
      await open(page, "/?e2e");
      await page.getByTitle("Load reference solution").click();
      await expect(flowNode(page, "app-server")).toBeVisible();
    }

    /**
     * Whether every element of `selector` is whole in the strip of canvas the sheet leaves, below
     * what is laid over the canvas's top (the read-only hint and the pen toolbar).
     */
    const inStrip = (page: Page, selector: string) =>
      page.evaluate((sel) => {
        const box = (el: Element) => el.getBoundingClientRect();
        const canvas = box(document.querySelector(".react-flow")!);
        const covers = ['[data-testid="readonly-hint"]', '[data-testid="pen-toolbar"]'].map(
          (s) => box(document.querySelector(s)!).bottom,
        );
        const top = Math.max(canvas.top, ...covers);
        const bottom = box(document.querySelector("[data-bottom-sheet]")!).top;
        const all = [...document.querySelectorAll(sel)];
        return (
          all.length > 0 &&
          all.every((el) => {
            const r = box(el);
            return (
              r.left >= canvas.left && r.right <= canvas.right && r.top >= top && r.bottom <= bottom
            );
          })
        );
      }, selector);

    for (const size of PHONES) {
      const at = `${size.width}x${size.height}`;

      test(`at ${at} Show on canvas frames the focus node above the sheet, changing no selection, undo entry or graph`, async ({
        page,
      }) => {
        await loadReference(page);
        await flowNode(page, "cache").click();
        await expect(flowNode(page, "cache")).toHaveClass(/\bselected\b/);
        const selected = () =>
          page
            .locator(".react-flow__node.selected")
            .evaluateAll((els) => els.map((e) => e.getAttribute("data-id")));
        const picked = await selected();
        const undo = page.getByRole("button", { name: "Undo", exact: true });
        const undoDisabled = await undo.isDisabled();
        await lessonInSheet(page, size);

        const appServer = nodeSelector("app-server");
        expect(await inStrip(page, appServer)).toBe(false);
        const stored = await storage(page);
        await focusButton(page).tap();
        await expect.poll(() => inStrip(page, appServer)).toBe(true);
        // ... and it is the focus node that is framed: it sits in the middle of the canvas's width
        await expect
          .poll(async () => {
            const node = (await page.locator(appServer).boundingBox())!;
            return Math.abs(node.x + node.width / 2 - size.width / 2);
          })
          .toBeLessThan(3);
        expect(await selected()).toEqual(picked);
        expect(await storage(page)).toBe(stored);

        // step 2's focus is the database
        await next(page).tap();
        await expect(card(page).getByText(`Focus: ${label("nosql-db")}`)).toBeVisible();
        await focusButton(page).tap();
        await expect.poll(() => inStrip(page, nodeSelector("nosql-db"))).toBe(true);
        expect(await selected()).toEqual(picked);

        await page.setViewportSize({ width: 1440, height: 900 });
        expect(await undo.isDisabled()).toBe(undoDisabled);
      });

      test(`at ${at} Show on canvas frames every instance card of an expanded node above the sheet`, async ({
        page,
      }) => {
        await loadReference(page);
        await flowNode(page, "app-server")
          .getByRole("button", { name: "Show the 45 instances" })
          .click();
        await expect(page.getByTestId("instance-card")).toHaveCount(5);
        await lessonInSheet(page, size);

        expect(await inStrip(page, INSTANCE_CARDS)).toBe(false);
        await focusButton(page).tap();
        await expect.poll(() => inStrip(page, INSTANCE_CARDS)).toBe(true);
      });
    }

    // Below 768 px but tall (a tablet held upright in a split view): the strip is roomy
    test("where the strip is roomy one node is framed at 1:1 at most", async ({ page }) => {
      await loadReference(page);
      await lessonInSheet(page, { width: 600, height: 1500 });
      await focusButton(page).tap();
      await expect.poll(() => inStrip(page, nodeSelector("app-server"))).toBe(true);
      await expect.poll(async () => (await viewportTransform(page)).zoom).toBeCloseTo(1, 2);
    });

    test("reduced motion: in the sheet Show on canvas moves the view at once", async ({ page }) => {
      await page.emulateMedia({ reducedMotion: "reduce" });
      await loadReference(page);
      await lessonInSheet(page, PHONES[0]);
      const { start, frames } = await clickAndWatchViewport(page);
      const last = frames[frames.length - 1];
      expect({ x: last.x, y: last.y }).not.toEqual({ x: start.x, y: start.y });
      const later = frames.find((f) => f.t >= 150)!;
      expect(later.x).toBeCloseTo(last.x, 1);
      expect(later.y).toBeCloseTo(last.y, 1);
      expect(later.zoom).toBeCloseTo(last.zoom, 3);
    });

    test("without reduced motion Show on canvas in the sheet glides there", async ({ page }) => {
      await loadReference(page);
      await lessonInSheet(page, PHONES[0]);
      const { frames } = await clickAndWatchViewport(page, 1500);
      const last = frames[frames.length - 1];
      const away = (f: (typeof frames)[number]) =>
        Math.abs(f.x - last.x) > 0.5 ||
        Math.abs(f.y - last.y) > 0.5 ||
        Math.abs(f.zoom - last.zoom) > 0.001;
      const arrival = frames[frames.findIndex((_, i) => !frames.slice(i).some(away))].t;
      // the desktop glide's bounds: 300 ms, neither a jump nor a slow drift
      expect(arrival).toBeGreaterThan(200);
      expect(arrival).toBeLessThan(700);
    });

    /** What sticks out of the card sideways, and whether anything up to the sheet scrolls sideways. */
    const sideways = (page: Page) =>
      card(page).evaluate((root) => {
        const bounds = root.getBoundingClientRect();
        const out = [...root.querySelectorAll("*")]
          .filter((el) => {
            const r = el.getBoundingClientRect();
            return r.width > 0 && (r.left < bounds.left - 0.5 || r.right > bounds.right + 0.5);
          })
          .map((el) => el.outerHTML.slice(0, 80));
        for (let el: Element | null = root; el; el = el.parentElement) {
          if (el.scrollWidth > el.clientWidth) out.push(`scrolls: ${el.outerHTML.slice(0, 80)}`);
          if (el.hasAttribute("data-bottom-sheet")) break;
        }
        if (bounds.left < 0 || bounds.right > window.innerWidth) out.push("card off screen");
        return out;
      });

    test("at 375 px the card fits the sheet on every step, with Back and Next in reach", async ({
      page,
    }) => {
      await loadReference(page);
      await lessonInSheet(page, PHONES[0]);
      for (let i = 0; i < LESSON.steps.length; i++) {
        await expect(card(page)).toContainText(`Step ${i + 1} of 5`);
        await expect(metricLines(page).first()).toBeVisible(MEASURED);
        expect(await sideways(page), `step ${i + 1}`).toEqual([]);
        for (const button of [back(page), next(page)]) {
          await button.scrollIntoViewIfNeeded();
          // (whole, less the fraction of a pixel a scroll position can round away)
          await expect(button).toBeInViewport({ ratio: 0.95 });
          // (a trial tap waits for the button to be the thing under the finger)
          if (await button.isEnabled()) await button.tap({ trial: true });
        }
        if (i < LESSON.steps.length - 1) await next(page).tap();
      }
      await back(page).tap();
      await expect(card(page)).toContainText("Step 4 of 5");
    });

    test("at 375 px a disabled Show on canvas says why, in full", async ({ page }) => {
      // an empty canvas has no node of the step's focus component
      await open(page, "/?e2e");
      await lessonInSheet(page, PHONES[0]);
      await expect(focusButton(page)).toBeDisabled();
      await expect(back(page)).toBeDisabled();
      const hint = card(page).getByText("Not on this canvas");
      await hint.scrollIntoViewIfNeeded();
      // (whole, less the fraction of a pixel a scroll position can round away: 0.994 on Linux)
      await expect(hint).toBeInViewport({ ratio: 0.95 });
      await expect(focusButton(page)).toBeInViewport({ ratio: 0.95 });
      expect(await sideways(page)).toEqual([]);
    });
  });

  // -----------------------------------------------------------------------------------------
  // Criterion 29: the fallback
  // -----------------------------------------------------------------------------------------

  async function chooseProblem(page: Page, title: string) {
    await page.getByTestId("problem-selector").click();
    await page.getByRole("button", { name: title, exact: true }).click();
  }

  const fallback = (page: Page) => page.getByTestId("lesson-fallback");

  /** The items of the list under a heading of the fallback. */
  const listUnder = (page: Page, heading: string) =>
    fallback(page).locator(`section:has(> h4:text-is("${heading}")) li`);

  test("any other problem shows its hints, and the selected component's concept", async ({
    page,
  }) => {
    await open(page, "/");
    await chooseProblem(page, TWITTER.title);
    await page.getByRole("tab", { name: "Lesson" }).click();
    await expect(fallback(page)).toBeVisible();
    await expect(card(page)).toHaveCount(0);
    // nothing selected: the hints and the prompt
    await expect(
      fallback(page).getByText("Select a component to see what to say about it"),
    ).toBeVisible();
    await expect(fallback(page).getByText("When to use", { exact: true })).toHaveCount(0);
    await expect(listUnder(page, "Hints")).toHaveCount(TWITTER.hints.length);
    for (const hint of TWITTER.hints) {
      await expect(fallback(page)).toContainText(hint.title);
      await expect(fallback(page)).toContainText(hint.content);
    }
    await expect(fallback(page).getByText("No hints for this problem yet")).toHaveCount(0);
    await expect(fallback(page)).toContainText(`${TWITTER.title} has no guided lesson yet.`);
    // the two sentences are one paragraph, a space apart
    await expect(fallback(page).locator(":scope > p").first()).toHaveText(
      `${TWITTER.title} has no guided lesson yet. Here is what the app teaches about the component you select, and the problem's hints.`,
    );
    // each hint shows its title first, then its content
    for (const [k, hint] of TWITTER.hints.entries()) {
      const item = listUnder(page, "Hints").nth(k);
      await expect(item.locator("p")).toHaveText([hint.title, hint.content]);
    }

    // a selected component: its concept's three lists
    await quickAdd(page, label("cache"));
    const cacheNode = page.locator(".react-flow__node").first();
    await expect(cacheNode).toBeVisible();
    // a component on the canvas that nothing selected is not the selected component
    await clickEmptyPane(page);
    await expect(cacheNode).not.toHaveClass(/\bselected\b/);
    await expect(
      fallback(page).getByText("Select a component to see what to say about it"),
    ).toBeVisible();
    await expect(fallback(page).getByText("When to use", { exact: true })).toHaveCount(0);
    await cacheNode.click();
    await expect(cacheNode).toHaveClass(/\bselected\b/);
    const concept = getConceptByComponentId("cache")!;
    await expect(fallback(page).getByText(label("cache"), { exact: true })).toBeVisible();
    await expect(listUnder(page, "When to use")).toHaveText(concept.whenToUse);
    await expect(listUnder(page, "Key trade-offs")).toHaveText(concept.keyTradeoffs);
    await expect(listUnder(page, "In the interview, say")).toHaveText(concept.interviewTips);
    // the concept's lists are bulleted
    for (const heading of ["When to use", "Key trade-offs", "In the interview, say"])
      await expect(listUnder(page, heading).first().locator("xpath=..")).toHaveCSS(
        "list-style-type",
        "disc",
      );
    await expect(listUnder(page, "Hints")).toHaveCount(TWITTER.hints.length);
    await expect(
      fallback(page).getByText("Select a component to see what to say about it"),
    ).toHaveCount(0);
  });

  test("a note selected along with a component does not hide the component's concept", async ({
    page,
  }) => {
    await open(page, "/");
    await chooseProblem(page, TWITTER.title);
    await page.getByRole("tab", { name: "Lesson" }).click();
    // the note is the first node of the canvas, the cache the second; select both
    await page.getByRole("button", { name: "Add Note" }).click();
    await expect(page.locator(".react-flow__node-text")).toHaveCount(1);
    await quickAdd(page, label("cache"));
    await expect(page.locator(".react-flow__node")).toHaveCount(2);
    await clickEmptyPane(page);
    await page.keyboard.press(`${MOD}+a`);
    await expect(page.locator(".react-flow__node.selected")).toHaveCount(2);
    await expect(listUnder(page, "When to use")).toHaveText(
      getConceptByComponentId("cache")!.whenToUse,
    );
    // a note alone is not a component: the prompt stays
    await clickEmptyPane(page);
    await page.locator(".react-flow__node-text").click();
    await expect(page.locator(".react-flow__node-text")).toHaveClass(/\bselected\b/);
    await expect(
      fallback(page).getByText("Select a component to see what to say about it"),
    ).toBeVisible();
  });

  test("a selected component without a concept says so, and the hints stay", async ({ page }) => {
    await open(page, "/");
    await chooseProblem(page, TWITTER.title);
    await page.getByRole("tab", { name: "Lesson" }).click();
    await expect(fallback(page)).toContainText(TWITTER.title);
    await quickAdd(page, label("custom"));
    const node = page.locator(".react-flow__node").first();
    await node.click();
    await expect(node).toHaveClass(/\bselected\b/);
    await expect(
      fallback(page).getByText(`There is no concept for ${label("custom")} yet.`),
    ).toBeVisible();
    await expect(fallback(page).getByText("When to use", { exact: true })).toHaveCount(0);
    await expect(listUnder(page, "Hints")).toHaveCount(TWITTER.hints.length);
  });

  test("the fallback works on a read-only reference", async ({ page }) => {
    await open(page, "/");
    await chooseProblem(page, TWITTER.title);
    await page.getByTitle("Load reference solution").click();
    await expect(page.getByText("Read-only reference")).toBeVisible();
    await page.getByRole("tab", { name: "Lesson" }).click();
    await expect(fallback(page)).toBeVisible();
    await flowNode(page, "cache").click();
    await expect(listUnder(page, "When to use")).toHaveText(
      getConceptByComponentId("cache")!.whenToUse,
    );
  });

  test("the lesson works on a read-only reference", async ({ page }) => {
    await openLesson(page, { reference: true });
    await expect(page.getByText("Read-only reference")).toBeVisible();
    await next(page).click();
    await expect(card(page)).toContainText("Step 2 of 5");
    await expect(focusButton(page)).toBeEnabled();
  });

  test("a custom problem has no hints and says so", async ({ page }) => {
    await page.addInitScript(
      ({ app, custom, version }) => {
        localStorage.setItem(
          custom,
          JSON.stringify({
            state: {
              problems: [
                {
                  id: "custom-e2e",
                  title: "My Own Problem",
                  difficulty: "Easy",
                  description: "A problem of my own.",
                  requirements: {
                    readsPerSec: 100,
                    writesPerSec: 10,
                    storageGB: 1,
                    latencyMs: 200,
                    users: "1K",
                  },
                  constraints: [],
                  tags: [],
                  createdAt: "2026-01-01T00:00:00.000Z",
                },
              ],
            },
            version,
          }),
        );
        localStorage.setItem(
          app,
          JSON.stringify({ state: { step: "design", selectedProblemId: "custom-e2e" }, version }),
        );
      },
      { app: APP_STORAGE_KEY, custom: "systemsim-custom-problems", version: STORE_VERSION },
    );
    await open(page, "/");
    await expect(page.getByTestId("problem-selector")).toContainText("My Own Problem");
    await page.getByRole("tab", { name: "Lesson" }).click();
    await expect(fallback(page)).toBeVisible();
    await expect(fallback(page).getByText("No hints for this problem yet")).toBeVisible();
    await expect(listUnder(page, "Hints")).toHaveCount(0);
  });

  // -----------------------------------------------------------------------------------------
  // Criterion 30: reduced motion
  // -----------------------------------------------------------------------------------------

  const motion = (root: Locator) =>
    root.evaluate((el) =>
      [el, ...el.querySelectorAll("*")].map((e) => {
        const s = getComputedStyle(e);
        return { animation: s.animationName, transition: s.transitionDuration };
      }),
    );

  test("reduced motion: changing step plays no transition and no animation", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await openLesson(page);
    for (let round = 0; round < 3; round++) {
      const seen = await motion(card(page));
      expect(seen.length).toBeGreaterThan(20);
      expect(seen.filter((m) => m.animation !== "none")).toEqual([]);
      expect(seen.filter((m) => m.transition.split(",").some((d) => d.trim() !== "0s"))).toEqual(
        [],
      );
      expect(await clickNextAndCountAnimations(page), `step ${round + 2}`).toBe(0);
    }
  });

  /** Press Next in the page and count what the card runs on the next frame. */
  const clickNextAndCountAnimations = (page: Page) =>
    page.evaluate(async () => {
      const card = document.querySelector('[data-testid="lesson-card"]')!;
      (card.querySelector("[data-lesson-next]") as HTMLElement).click();
      await new Promise((resolve) => requestAnimationFrame(resolve));
      return card.getAnimations({ subtree: true }).length;
    });

  test("control: without reduced motion the card does animate a step change", async ({ page }) => {
    await openLesson(page);
    // every step change replays the body's fade-in
    expect(await clickNextAndCountAnimations(page)).toBeGreaterThan(0);
    await expect(card(page)).toContainText("Step 2 of 5");
    await page.waitForTimeout(400);
    expect(await clickNextAndCountAnimations(page)).toBeGreaterThan(0);
    const seen = await motion(card(page));
    expect(seen.some((m) => m.animation !== "none")).toBe(true);
    expect(seen.some((m) => m.transition.split(",").some((d) => d.trim() !== "0s"))).toBe(true);
  });

  /** Press Next and read the body's own running animations on the next frame. */
  const bodyFade = (page: Page) =>
    page.evaluate(async () => {
      const root = document.querySelector('[data-testid="lesson-card"]')!;
      (root.querySelector("[data-lesson-next]") as HTMLElement).click();
      await new Promise((resolve) => requestAnimationFrame(resolve));
      return root
        .querySelector("[data-lesson-body]")!
        .getAnimations()
        .map((a) => {
          const effect = a.effect as KeyframeEffect;
          return {
            name: (a as CSSAnimation).animationName,
            duration: effect.getTiming().duration,
            keyframes: effect.getKeyframes().map((k) => ({
              opacity: k.opacity,
              transform: k.transform,
              easing: k.easing,
            })),
          };
        });
    });

  test("a step change fades the body in: 240 ms, the enter easing, from transparent and 4 px down", async ({
    page,
  }) => {
    await openLesson(page);
    // the enter easing (--sf-ease-enter: cubic-bezier(0.16, 1, 0.3, 1)), as the browser writes it
    const easing = "cubic-bezier(0.16, 1, 0.3, 1)";
    for (let round = 0; round < 2; round++) {
      const fade = await bodyFade(page);
      expect(fade, `step ${round + 2}`).toEqual([
        {
          name: "lesson-step-in",
          duration: 240,
          keyframes: [
            { opacity: "0", transform: "translateY(4px)", easing },
            { opacity: "1", transform: "none", easing },
          ],
        },
      ]);
      await page.waitForTimeout(300);
    }
  });

  test("the card's colours are the design's tokens, in both themes: the progress bars, the key idea, the mistake box", async ({
    page,
  }) => {
    await openLesson(page);
    const paint = () =>
      card(page).evaluate((root) => {
        const style = (el: Element | null) => {
          const s = getComputedStyle(el!);
          return {
            bg: s.backgroundColor,
            top: s.borderTopColor,
            left: s.borderLeftColor,
            topWidth: s.borderTopWidth,
            leftWidth: s.borderLeftWidth,
          };
        };
        return {
          bars: [...root.querySelectorAll("[data-reached]")].map((b) => ({
            reached: b.getAttribute("data-reached"),
            ...style(b),
          })),
          keyIdea: root.querySelectorAll("[data-lesson-key-idea]").length
            ? style(root.querySelector("[data-lesson-key-idea]"))
            : null,
          mistake: root.querySelectorAll("[data-lesson-mistake]").length
            ? style(root.querySelector("[data-lesson-mistake]"))
            : null,
        };
      });
    for (const theme of THEMES) {
      await setTheme(page, theme);
      const accent = await computed(page, "backgroundColor", "var(--sf-accent)");
      const idle = await computed(page, "backgroundColor", "var(--z-700)");
      const raised = await computed(page, "backgroundColor", "var(--z-800)");
      const slow = (pct: number) =>
        computed(
          page,
          "backgroundColor",
          `color-mix(in oklab, var(--sf-slow) ${pct}%, transparent)`,
        );
      // the tokens differ from one another, so a swap or a wrong one shows
      expect(new Set([accent, idle, raised]).size, `${theme} tokens`).toBe(3);

      for (const step of [0, 2]) {
        const seen = await paint();
        // present first: five bars, the key idea and the step's mistake box
        expect(seen.bars, `${theme} step ${step + 1} bars`).toHaveLength(5);
        expect(seen.keyIdea, `${theme} key idea`).not.toBeNull();
        expect(seen.mistake, `${theme} mistake box`).not.toBeNull();
        seen.bars.forEach((bar, i) => {
          const reached = i <= step;
          expect(bar.reached).toBe(String(reached));
          expect(bar.bg, `${theme} step ${step + 1} bar ${i + 1}`).toBe(reached ? accent : idle);
        });
        // the key idea: a raised surface, a 1 px border and a 2 px accent edge on the left
        expect(seen.keyIdea!.bg, `${theme} key idea surface`).toBe(raised);
        expect(seen.keyIdea!.top, `${theme} key idea border`).toBe(idle);
        expect(seen.keyIdea!.topWidth).toBe("1px");
        expect(seen.keyIdea!.left, `${theme} key idea edge`).toBe(accent);
        expect(seen.keyIdea!.leftWidth).toBe("2px");
        // the mistake box: the slow tone, 40 % on its border and 10 % in its fill
        expect(seen.mistake!.bg, `${theme} mistake fill`).toBe(await slow(10));
        expect(seen.mistake!.top, `${theme} mistake border`).toBe(await slow(40));
        expect(seen.mistake!.topWidth).toBe("1px");
        // the ink of each level of the text: title, narrative, the key idea's and the mistake's
        // body, the current step's kind and the others', the tick's accent
        const ink = async (token: string) => computed(page, "color", `var(--z-${token})`);
        const root = card(page);
        const tones: [string, Locator, string][] = [
          ["title", root.locator("[data-lesson-title]"), await ink("100")],
          ["narrative", root.locator("[data-lesson-narrative]"), await ink("300")],
          ["progress", root.locator("[data-lesson-progress]"), await ink("200")],
          ["key idea body", root.locator("[data-lesson-key-idea] p").nth(1), await ink("200")],
          ["mistake body", root.locator("[data-lesson-mistake] p").nth(1), await ink("200")],
          ["current kind", root.locator('li[aria-current="step"]'), await ink("100")],
          ["other kind", root.locator("ol li:not([aria-current])").first(), await ink("400")],
        ];
        for (const [name, el, want] of tones) {
          await expect(el, `${theme} ${name} is on screen`).toHaveCount(1);
          await expect(el, `${theme} ${name}`).toHaveCSS("color", want);
        }
        const tick = root.getByRole("checkbox").first();
        await expect(tick).toHaveCSS("accent-color", accent);
        if (step === 0) {
          await next(page).click();
          await next(page).click();
          await expect(card(page)).toContainText("Step 3 of 5");
        }
      }
      // back to the first step for the other theme
      await back(page).click();
      await back(page).click();
      await expect(card(page)).toContainText("Step 1 of 5");
    }
  });

  test("every other text tone of the card is the design's token, in both themes, on every step", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await openLesson(page);
    const root = card(page);
    let structureLines = 0;
    let beforeLines = 0;
    for (const theme of THEMES) {
      await setTheme(page, theme);
      for (let step = 0; step < LESSON.steps.length; step++) {
        await expect(root).toContainText(`Step ${step + 1} of 5`);
        await expect(metricLines(page).first()).toBeVisible(MEASURED);
        const at = `${theme} step ${step + 1}`;

        // the metric lines: the line's own tone (the before value inherits it), the label, the
        // bold "after" figure and the SLO target
        const metrics = metricLines(page);
        const count = await metrics.count();
        expect(count, `${at} metric lines`).toBe(LESSON.steps[step].metrics.length);
        for (let i = 0; i < count; i++) {
          const line = metrics.nth(i);
          const metric = (await line.getAttribute("data-metric"))!;
          const name = `${at} ${metric}`;
          await tone(page, `${name} line`, line, "300");
          await tone(page, `${name} label`, line.locator("span").first(), "400");
          await tone(page, `${name} after`, line.locator("span.font-semibold"), "100");
          const text = ((await line.textContent()) ?? "").replace(/\s+/g, " ");
          const arrows = text.split("→").length - 1;
          if (await line.getAttribute("data-before")) {
            beforeLines++;
            expect(arrows, `${name} has one arrow`).toBe(1);
            await tone(page, `${name} before`, line.locator("span.font-mono").first(), "300");
          } else {
            // a step without a before shows no before value and no arrow
            expect(arrows, `${name} has no arrow`).toBe(0);
            await expect(line.locator("span.font-mono"), `${name} one figure`).toHaveCount(1);
          }
          if (metric === "p99") {
            await tone(page, `${name} SLO target`, line.locator("span").last(), "400");
            await expect(line.locator("span").last()).toContainText("(");
          } else {
            await expect(line.locator("span.font-semibold + span")).toHaveCount(0);
          }
        }
        if (step === 0) {
          await expect(root.locator("[data-before]"), "step 1 has no before").toHaveCount(0);
          expect(
            await root
              .locator("[data-lesson-change]")
              .evaluateAll((els) => els.some((el) => (el.textContent ?? "").includes("→"))),
          ).toBe(false);
        }

        // the structure lines
        const structure = root.locator('[data-lesson-change]:not([data-lesson-change="metric"])');
        const structureCount = await structure.count();
        structureLines += structureCount;
        for (let i = 0; i < structureCount; i++)
          await tone(page, `${at} structure line ${i + 1}`, structure.nth(i), "300");

        // the headings, the say list, the focus text and its hint
        await tone(page, `${at} What changed`, root.locator("h4").nth(0), "400");
        await tone(page, `${at} say heading`, root.locator("h4").nth(1), "400");
        await tone(
          page,
          `${at} Key idea heading`,
          root.locator("[data-lesson-key-idea] p").first(),
          "400",
        );
        const say = root.locator("label");
        expect(await say.count(), `${at} say items`).toBe(LESSON.steps[step].say.length);
        for (let i = 0; i < LESSON.steps[step].say.length; i++)
          await tone(page, `${at} say ${i + 1}`, say.nth(i), "300");
        const mistake = root.locator("[data-lesson-mistake] p").first();
        if (LESSON.steps[step].mistake)
          await tone(page, `${at} Common mistake heading`, mistake, "400");
        await tone(page, `${at} Focus`, root.locator("[data-lesson-focus] + span"), "400");
        await tone(
          page,
          `${at} not on this canvas`,
          root.locator("[data-lesson-focus] + span + span"),
          "400",
        );

        if (step < LESSON.steps.length - 1) await next(page).click();
      }
      for (let i = 0; i < LESSON.steps.length - 1; i++) await back(page).click();
      await expect(root).toContainText("Step 1 of 5");
    }
    // the lines that carry a before and a structure change were reached, in both themes
    expect(beforeLines).toBeGreaterThan(0);
    expect(structureLines).toBeGreaterThan(0);
  });

  test("the Measuring status is in the muted tone, in both themes", async ({ page }) => {
    await page.addInitScript(() => {
      const post = Worker.prototype.postMessage as (this: Worker, ...args: unknown[]) => void;
      Worker.prototype.postMessage = function (this: Worker, ...args: unknown[]) {
        setTimeout(() => post.apply(this, args), 6000);
      } as Worker["postMessage"];
    });
    await open(page, "/");
    await stylesApplied(page);
    await page.getByRole("tab", { name: "Lesson" }).click();
    for (const theme of THEMES) {
      await setTheme(page, theme);
      await tone(page, `${theme} Measuring`, card(page).getByRole("status"), "400");
    }
    await expect(card(page).getByRole("status")).toBeVisible();
  });

  test("the fallback's text is in the design's tokens, in both themes", async ({ page }) => {
    test.setTimeout(120_000);
    await open(page, "/");
    await stylesApplied(page);
    await chooseProblem(page, TWITTER.title);
    await page.getByRole("tab", { name: "Lesson" }).click();
    await expect(fallback(page)).toBeVisible();
    await quickAdd(page, label("cache"));
    const cacheNode = page.locator(".react-flow__node").first();
    await clickEmptyPane(page);
    for (const theme of THEMES) {
      await setTheme(page, theme);
      const root = fallback(page);
      // nothing selected: the intro, the prompt and the hints
      await expect(cacheNode).not.toHaveClass(/\bselected\b/);
      await tone(page, `${theme} intro`, root.locator("> p").first(), "400");
      await tone(
        page,
        `${theme} prompt`,
        root.getByText("Select a component to see what to say about it"),
        "400",
      );
      await tone(page, `${theme} Hints heading`, root.locator("h4", { hasText: "Hints" }), "400");
      const hints = listUnder(page, "Hints");
      for (let i = 0; i < TWITTER.hints.length; i++) {
        await tone(page, `${theme} hint ${i + 1} title`, hints.nth(i).locator("p").nth(0), "200");
        await tone(page, `${theme} hint ${i + 1} content`, hints.nth(i).locator("p").nth(1), "400");
      }
    }
    // a selected component: its label and the three lists
    await cacheNode.click();
    await expect(cacheNode).toHaveClass(/\bselected\b/);
    for (const theme of THEMES) {
      await setTheme(page, theme);
      const root = fallback(page);
      await tone(
        page,
        `${theme} component label`,
        root.getByText(label("cache"), { exact: true }),
        "100",
      );
      for (const heading of ["When to use", "Key trade-offs", "In the interview, say"]) {
        await tone(
          page,
          `${theme} ${heading} heading`,
          root.locator("h4", { hasText: heading }),
          "400",
        );
        const items = listUnder(page, heading);
        for (let i = 0; i < (await items.count()); i++)
          await tone(page, `${theme} ${heading} item ${i + 1}`, items.nth(i), "300");
      }
    }
  });

  test("the fallback's no-concept line is in the muted tone, in both themes", async ({ page }) => {
    await open(page, "/");
    await stylesApplied(page);
    await chooseProblem(page, TWITTER.title);
    await page.getByRole("tab", { name: "Lesson" }).click();
    await quickAdd(page, label("custom"));
    const node = page.locator(".react-flow__node").first();
    await node.click();
    await expect(node).toHaveClass(/\bselected\b/);
    for (const theme of THEMES) {
      await setTheme(page, theme);
      await tone(
        page,
        `${theme} no concept`,
        fallback(page).getByText(`There is no concept for ${label("custom")} yet.`),
        "400",
      );
    }
  });

  // -----------------------------------------------------------------------------------------
  // Data the open problem or the canvas can hold that the catalog does not know
  // -----------------------------------------------------------------------------------------

  const seedApp = (page: Page, selectedProblemId: string) =>
    page.addInitScript(
      ({ app, version, id }) => {
        localStorage.setItem(
          app,
          JSON.stringify({
            state: { step: "design", selectedProblemId: id },
            version,
          }),
        );
      },
      { app: APP_STORAGE_KEY, version: STORE_VERSION, id: selectedProblemId },
    );

  test("a stale persisted problem id (a custom problem that is gone) gets the fallback with no title and no hints", async ({
    page,
  }) => {
    await seedApp(page, "custom-gone");
    await open(page, "/");
    await page.getByRole("tab", { name: "Lesson" }).click();
    await expect(fallback(page)).toBeVisible();
    await expect(card(page)).toHaveCount(0);
    await expect(fallback(page)).toContainText("This problem has no guided lesson yet.");
    await expect(fallback(page).getByText("No hints for this problem yet")).toBeVisible();
    await expect(listUnder(page, "Hints")).toHaveCount(0);
    for (const theme of THEMES) {
      await setTheme(page, theme);
      await tone(
        page,
        `${theme} no hints`,
        fallback(page).getByText("No hints for this problem yet"),
        "400",
      );
    }
  });

  test("a selected node whose component the catalog does not know is named by its id in the fallback", async ({
    page,
  }) => {
    await seedApp(page, TWITTER.id);
    await page.addInitScript(
      ({ version }) => {
        localStorage.setItem(
          "systemsim-canvas",
          JSON.stringify({
            state: {
              nodes: [
                {
                  id: "ghost-part-1",
                  type: "component",
                  position: { x: 300, y: 300 },
                  data: {
                    componentId: "ghost-part",
                    label: "Ghost",
                    icon: "Server",
                    category: "compute",
                    scalable: false,
                    params: {},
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
    await page.getByRole("tab", { name: "Lesson" }).click();
    await expect(fallback(page)).toBeVisible();
    const node = page.locator(".react-flow__node").first();
    await node.click();
    await expect(node).toHaveClass(/\bselected\b/);
    await expect(fallback(page).getByText("There is no concept for ghost-part yet.")).toBeVisible();
  });
});
