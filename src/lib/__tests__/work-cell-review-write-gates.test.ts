import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/domain";
import { AuthzError, DomainError } from "@/lib/domain";
import { createFakeDb, type FakeDb } from "./fake-supabase";

let db: FakeDb | null;
vi.mock("next/headers", () => ({ cookies: async () => ({ getAll: () => [], set: () => {} }) }));
vi.mock("@/lib/supabase/server", () => ({ supabaseServer: async () => db }));

import { ingestCatalogEvidenceReview, recordWorkCellGauntletReviews } from "@/lib/work-cell";

const ORG = "11111111-1111-4111-8111-111111111111";
const RUN_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const CYCLE_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SPEC_ID = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

const owner: Actor = {
  id: "owner-1",
  email: "owner@example.com",
  name: "Owner",
  role: "client_admin",
  organizationId: ORG,
  operatorId: null,
  source: "supabase",
};
const operator: Actor = {
  id: "op-1",
  email: "op@example.com",
  name: "Operator",
  role: "operator",
  organizationId: ORG,
  operatorId: "op-1",
  source: "supabase",
};
const manager: Actor = {
  id: "mgr-1",
  email: "mgr@example.com",
  name: "Manager",
  role: "ops_manager",
  organizationId: ORG,
  operatorId: "mgr-1",
  source: "supabase",
};
const demoManager: Actor = { ...manager, id: "demo-mgr", source: "demo" };

function runRow(status: string, gauntletCycleId: string | null = CYCLE_ID) {
  return {
    id: RUN_ID,
    organization_id: ORG,
    status,
    gauntlet_cycle_id: gauntletCycleId,
    delegation_spec_id: SPEC_ID,
  };
}

beforeEach(() => {
  db = createFakeDb();
});
afterEach(() => {
  db = null;
});

describe("ingestCatalogEvidenceReview fail-closed gates", () => {
  it("refuses clients before any Supabase call", async () => {
    db = createFakeDb({ workstream_runs: [runRow("running")] });
    await expect(ingestCatalogEvidenceReview(owner, RUN_ID, { raw: "{}" })).rejects.toBeInstanceOf(AuthzError);
    expect(db.inserts).toEqual([]);
  });

  it("refuses operators; independent review ingest is manager-only", async () => {
    db = createFakeDb({ workstream_runs: [runRow("running")] });
    await expect(ingestCatalogEvidenceReview(operator, RUN_ID, { raw: "{}" })).rejects.toBeInstanceOf(AuthzError);
    expect(db.inserts).toEqual([]);
  });

  it("refuses demo managers before any Supabase call", async () => {
    db = createFakeDb({ workstream_runs: [runRow("running")] });
    await expect(ingestCatalogEvidenceReview(demoManager, RUN_ID, { raw: "{}" })).rejects.toThrow(DomainError);
    await expect(ingestCatalogEvidenceReview(demoManager, RUN_ID, { raw: "{}" })).rejects.toThrow(
      /persistent Supabase workspace/,
    );
    expect(db.inserts).toEqual([]);
  });

  it("lets managers past the role gate, then fails closed without a Supabase client", async () => {
    db = null;
    await expect(ingestCatalogEvidenceReview(manager, RUN_ID, { raw: "{}" })).rejects.toThrow(/requires Supabase/);
  });

  it("refuses ingest once the run is no longer in progress", async () => {
    db = createFakeDb({ workstream_runs: [runRow("awaiting_verification")] });
    await expect(ingestCatalogEvidenceReview(manager, RUN_ID, { raw: "{}" })).rejects.toThrow(
      /Work-cell evidence can only be ingested while the run is in progress/,
    );
    expect(db.inserts).toEqual([]);
  });
});

describe("recordWorkCellGauntletReviews fail-closed gates", () => {
  it("refuses clients before writing the single review slot", async () => {
    db = createFakeDb({ workstream_runs: [runRow("awaiting_verification")] });
    await expect(recordWorkCellGauntletReviews(owner, RUN_ID)).rejects.toBeInstanceOf(AuthzError);
    expect(db.inserts).toEqual([]);
  });

  it("refuses operators; the deterministic verdict is manager-only", async () => {
    db = createFakeDb({ workstream_runs: [runRow("awaiting_verification")] });
    await expect(recordWorkCellGauntletReviews(operator, RUN_ID)).rejects.toBeInstanceOf(AuthzError);
    expect(db.inserts).toEqual([]);
  });

  it("refuses demo managers before any Supabase call", async () => {
    db = createFakeDb({ workstream_runs: [runRow("awaiting_verification")] });
    await expect(recordWorkCellGauntletReviews(demoManager, RUN_ID)).rejects.toThrow(/persistent Supabase workspace/);
    expect(db.inserts).toEqual([]);
  });

  it("lets managers past the role gate, then fails closed without a Supabase client", async () => {
    db = null;
    await expect(recordWorkCellGauntletReviews(manager, RUN_ID)).rejects.toThrow(/requires Supabase/);
  });

  it("refuses a run that is not attached to a Gauntlet cycle", async () => {
    db = createFakeDb({ workstream_runs: [runRow("awaiting_verification", null)] });
    await expect(recordWorkCellGauntletReviews(manager, RUN_ID)).rejects.toThrow(
      /This run is not attached to a Gauntlet cycle/,
    );
    expect(db.inserts).toEqual([]);
  });

  it("refuses recording while the run is still in progress", async () => {
    db = createFakeDb({ workstream_runs: [runRow("running")] });
    await expect(recordWorkCellGauntletReviews(manager, RUN_ID)).rejects.toThrow(
      /Work-cell verdicts are recorded once the run has been submitted for verification/,
    );
    expect(db.inserts).toEqual([]);
  });
});
