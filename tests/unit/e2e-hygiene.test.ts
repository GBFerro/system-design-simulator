import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// a156ffb: 8 E2E clicks used dispatchEvent("click"), which skips Playwright's
// actionability checks and hid a top bar where controls covered each other.
// Click like a user (`.click()`) so an overlap fails the test instead.

const dir = fileURLToPath(new URL("../e2e/", import.meta.url));

describe("E2E hygiene", () => {
  it("no spec dispatches synthetic events past the actionability checks", () => {
    const offenders = readdirSync(dir)
      .filter((f) => f.endsWith(".ts"))
      .filter((f) => /\.dispatchEvent\(/.test(readFileSync(dir + f, "utf8")));
    expect(offenders, "use .click() instead of dispatchEvent()").toEqual([]);
  });
});
