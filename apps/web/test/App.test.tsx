import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../src/App";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("App", () => {
  it("shows what the API read from Postgres", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        Response.json({
          status: "ok",
          database: { serverVersion: "16.9", latestMigration: "1796700467899_init" },
        }),
      ),
    );

    render(<App />);

    expect(await screen.findByText("16.9")).toBeTruthy();
    expect(screen.getByText("1796700467899_init")).toBeTruthy();
  });

  it("shows an error when the API is unreachable", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 502 })));

    render(<App />);

    expect((await screen.findByRole("alert")).textContent).toContain("HTTP 502");
  });
});
