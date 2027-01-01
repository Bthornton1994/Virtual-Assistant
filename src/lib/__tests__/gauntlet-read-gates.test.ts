import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthzError, DomainError, type Actor } from "@/lib/domain";
import { createFakeDb, type FakeDb } from "./fake-supabase";

let db: FakeDb | null;
vi.mock("next/headers", () => ({ cookies: async () => ({ getAll: () => [], set: () => {} }) }));
vi.mock("@/lib/supabase/server", () => ({ supabaseServer: async () => db }));

import { getGauntletCycleBundle, listAutonomyProfiles, listGauntletCycles } from "@/lib/gauntlet";

const ORG = "11111111-1111-4111-8111-111111111111";
const OTHER_ORG = "99999999-9999-4999-8999-999999999999";
const CYCLE_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const NOW = "2026-12-31T10:00:00.000Z";

function actor(overrides: Partial<Actor> = {}): Actor {
  return {
    id: "mgr-1",
    email: "mgr@example.com",
    name: "Manager",
    role: "ops_manager",
    organizationId: ORG,
    operatorId: "mgr-1",
    source: "supabase",
    ...overrides,
  };
}

const owner = actor({ id: "owner-1", email: "owner@example.com", name: "Owner", role: "client_admin", operatorId: null });
const otherOwner = actor({
  id: "other-owner",
  email: "other@example.com",
  name: "Other",
  role: "client_admin",
  organizationId: OTHER_ORG,
  operatorId: null,
});
const demoManager = actor({ id: "demo-mgr", source: "demo" });

function cycleRow(overrides: Record<string, unknown> = {}) {
  return {
    id: CYCLE_ID,
    organization_id: ORG,
    workstream_id: "ws-1",
    delegation_spec_id: "spec-1",
    sequence: 1,
    status: "executing",
    recurrence_mode: "manual",
    trigger_kind: "manual",
    trigger_ref: null,
    objective_snapshot: "Prove the catalog packet.",
    hypothesis: "Frozen IDs hold.",
    parent_cycle_id: null,
    reentry_reason: "",
    created_by: "mgr-1",
    started_at: NOW,
    ended_at: null,
    created_at: NOW,
    updated_at: NOW,
    ...overrides,
  };
}

beforeEach(() => {
  db = createFakeDb({ gauntlet_cycles: [cycleRow()] });
});
afterEach(() => {
  db = null;
});

describe("Gauntlet cycle and profile read gates", () => {
  it("refuses demo sessions before opening a Gauntlet read", async () => {
    await expect(listGauntletCycles(demoManager)).rejects.toThrow(DomainError);
    await expect(listGauntletCycles(demoManager)).rejects.toThrow(/persistent Supabase workspace/);
    await expect(listAutonomyProfiles(demoManager)).rejects.toThrow(/persistent Supabase workspace/);
    await expect(getGauntletCycleBundle(demoManager, CYCLE_ID)).rejects.toThrow(/persistent Supabase workspace/);
  });

  it("lets operators past the demo gate, then fails closed without a Supabase client", async () => {
    db = null;
    const operator = actor({ id: "op-1", role: "operator", operatorId: "op-1" });
    await expect(listGauntletCycles(operator)).rejects.toThrow(/requires Supabase/);
    await expect(listAutonomyProfiles(operator)).rejects.toThrow(/requires Supabase/);
    await expect(getGauntletCycleBundle(operator, CYCLE_ID)).rejects.toThrow(/requires Supabase/);
  });

  it("keeps a customer from listing another organization's cycles", async () => {
    await expect(listGauntletCycles(otherOwner, ORG)).rejects.toBeInstanceOf(AuthzError);
    await expect(listGauntletCycles(otherOwner, ORG)).rejects.toThrow(/Cross-tenant access denied/);
  });

  it("lets a customer list their own tenant's cycles and keeps the Harbor cycle off that list", async () => {
    db = createFakeDb({
      gauntlet_cycles: [
        cycleRow(),
        cycleRow({ id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", organization_id: OTHER_ORG }),
      ],
    });
    const listed = await listGauntletCycles(owner, ORG);
    expect(listed.map((row) => row.id)).toEqual([CYCLE_ID]);
    expect(listed.every((row) => row.organizationId === ORG)).toBe(true);
  });

  it("refuses a missing cycle before loading observations or reviews", async () => {
    db = createFakeDb({ gauntlet_cycles: [] });
    await expect(getGauntletCycleBundle(owner, CYCLE_ID)).rejects.toThrow(/Gauntlet cycle not found/);
  });

  it("keeps a customer from opening another organization's cycle bundle", async () => {
    await expect(getGauntletCycleBundle(otherOwner, CYCLE_ID)).rejects.toBeInstanceOf(AuthzError);
    await expect(getGauntletCycleBundle(otherOwner, CYCLE_ID)).rejects.toThrow(/Cross-tenant access denied/);
  });

  it("returns the cycle plus empty related collections for an authorized operator", async () => {
    const bundle = await getGauntletCycleBundle(actor({ role: "operator", operatorId: "op-1" }), CYCLE_ID);
    expect(bundle.cycle.id).toBe(CYCLE_ID);
    expect(bundle.cycle.organizationId).toBe(ORG);
    expect(bundle.observations).toEqual([]);
    expect(bundle.reviews).toEqual([]);
    expect(bundle.failures).toEqual([]);
    expect(bundle.decisions).toEqual([]);
    expect(bundle.executorAssignments).toEqual([]);
    expect(bundle.diagnosis).toBeNull();
    expect(bundle.impact).toBeNull();
    expect(bundle.profile).toBeNull();
  });
});
