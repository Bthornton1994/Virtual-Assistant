import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/domain";
import { AuthzError, DomainError } from "@/lib/domain";
import { createFakeDb, type FakeDb } from "./fake-supabase";

let db: FakeDb | null;
vi.mock("next/headers", () => ({ cookies: async () => ({ getAll: () => [], set: () => {} }) }));
vi.mock("@/lib/supabase/server", () => ({ supabaseServer: async () => db }));

import { recordSupplierSourcingGauntletReview } from "@/lib/supplier-sourcing-run";

const ORG = "11111111-1111-4111-8111-111111111111";
const RUN_ID = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const CYCLE_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SPEC_ID = "ffffffff-ffff-4fff-8fff-ffffffffffff";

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

describe("recordSupplierSourcingGauntletReview fail-closed gates", () => {
  it("refuses clients before writing the Gauntlet review", async () => {
    db = createFakeDb({ workstream_runs: [runRow("awaiting_verification")] });
    await expect(recordSupplierSourcingGauntletReview(owner, RUN_ID)).rejects.toBeInstanceOf(AuthzError);
    expect(db.inserts).toEqual([]);
  });

  it("refuses operators; the deterministic review is manager-only", async () => {
    db = createFakeDb({ workstream_runs: [runRow("awaiting_verification")] });
    await expect(recordSupplierSourcingGauntletReview(operator, RUN_ID)).rejects.toBeInstanceOf(AuthzError);
    expect(db.inserts).toEqual([]);
  });

  it("refuses demo managers before any Supabase call", async () => {
    db = createFakeDb({ workstream_runs: [runRow("awaiting_verification")] });
    await expect(recordSupplierSourcingGauntletReview(demoManager, RUN_ID)).rejects.toThrow(DomainError);
    await expect(recordSupplierSourcingGauntletReview(demoManager, RUN_ID)).rejects.toThrow(
      /persistent Supabase workspace/,
    );
    expect(db.inserts).toEqual([]);
  });

  it("lets managers past the role gate, then fails closed without a Supabase client", async () => {
    db = null;
    await expect(recordSupplierSourcingGauntletReview(manager, RUN_ID)).rejects.toThrow(/requires Supabase/);
  });

  it("refuses recording before the run is submitted for verification", async () => {
    db = createFakeDb({ workstream_runs: [runRow("running")] });
    await expect(recordSupplierSourcingGauntletReview(manager, RUN_ID)).rejects.toThrow(
      /Submit the supplier-sourcing run before recording its deterministic Gauntlet review/,
    );
    expect(db.inserts).toEqual([]);
  });

  it("refuses a submitted run that is not attached to a Gauntlet cycle", async () => {
    db = createFakeDb({ workstream_runs: [runRow("awaiting_verification", null)] });
    await expect(recordSupplierSourcingGauntletReview(manager, RUN_ID)).rejects.toThrow(
      /Supplier sourcing attempt is not attached to a Gauntlet cycle/,
    );
    expect(db.inserts).toEqual([]);
  });
});
