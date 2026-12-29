import { expect } from "vitest";
import type { Draft } from "@dibs/split-math";
import type { FastifyInstance } from "fastify";
import type { CreateSessionResponse, Snapshot } from "../src/sessions.js";

/**
 * A receipt that passes every confirm check. Its units: Nachos 1400, Beer 667 / 667 / 666.
 * Subtotal 3400, tax 302, tip 18% = 612, grand total 4314.
 */
export const receipt: Draft = {
  lines: [
    { name: "Nachos", quantity: 1, lineTotalCents: 1400, unreadable: false },
    { name: "Beer", quantity: 3, lineTotalCents: 2000, unreadable: false },
  ],
  taxCents: 302,
  serviceCents: null,
  printedSubtotalCents: 3400,
  printedTotalCents: 3702,
  tip: { mode: "percent", bps: 1800 },
};
export const RECEIPT_GRAND_TOTAL = 4314;

/**
 * An open session, opened the real way (draft saved, then confirmed), because an open bill
 * always has units: the snapshot's split depends on it.
 */
export async function openSession(app: FastifyInstance, displayName = "Rahul"): Promise<CreateSessionResponse> {
  const created = await app.inject({ method: "POST", url: "/api/sessions", payload: { displayName } });
  const session = created.json<CreateSessionResponse>();
  const auth = { authorization: `Bearer ${session.hostToken}` };
  const put = await app.inject({
    method: "PUT",
    url: `/api/sessions/${session.sessionId}/draft`,
    headers: auth,
    payload: receipt,
  });
  const confirmed = await app.inject({
    method: "POST",
    url: `/api/sessions/${session.sessionId}/confirm`,
    headers: auth,
    payload: { version: put.json<Snapshot>().version },
  });
  expect(confirmed.statusCode).toBe(200);
  return session;
}
