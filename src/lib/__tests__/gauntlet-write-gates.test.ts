import { beforeEach, describe, expect, it, vi } from "vitest";
import { AuthzError, type Actor } from "@/lib/domain";
import { DEFAULT_AUTONOMY_POLICY } from "@/lib/gauntlet-policy";
import { createFakeDb, type FakeDb } from "./fake-supabase";

let db: FakeDb | null;
vi.mock("@/lib/supabase/server", () => ({ supabaseServer: async () => db }));

import {
  addGauntletObservation,
  applyAutonomyDecision,
  createGauntletCycle,
  evaluateGauntletAutonomy,
  updateAutonomyPolicy,
} from "@/lib/gauntlet";

const ORG = "11111111-1111-4111-8111-111111111111";
const SPEC_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const WORKSTREAM_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const CYCLE_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const DECISION_ID = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const PROFILE_ID = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const NOW = "2026-01-01T00:00:00.000Z";

function actor(overrides: Partial<Actor> = {}): Actor {
  return {
    id: "33333333-3333-4333-8333-333333333333",
    email: "ops@example.com",
    name: "Ops",
    role: "ops_manager",
    organizationId: ORG,
    operatorId: null,
    source: "supabase",
    ...overrides,
  };
}

function cycleRow(overrides: Record<string, unknown> = {}) {
  return {
    id: CYCLE_ID,
    organization_id: ORG,
    workstream_id: WORKSTREAM_ID,
    delegation_spec_id: SPEC_ID,
    sequence: 1,
    status: "observing",
    recurrence_mode: "manual",
    trigger_kind: "manual",
    trigger_ref: null,
    objective_snapshot: "Prove the workstream under the Gauntlet",
    hypothesis: "",
    parent_cycle_id: null,
    reentry_reason: "",
    created_by: null,
    started_at: NOW,
    ended_at: null,
    created_at: NOW,
    updated_at: NOW,
    ...overrides,
  };
}

beforeEach(() => {
  db = createFakeDb({
    delegation_specs: [
      {
        id: SPEC_ID,
        organization_id: ORG,
        workstream_id: WORKSTREAM_ID,
        objective: "Prove the workstream under the Gauntlet",
        status: "active",
      },
    ],
    gauntlet_cycles: [cycleRow()],
    gauntlet_observations: [],
    autonomy_decisions: [
      {
        id: DECISION_ID,
        organization_id: ORG,
        workstream_id: WORKSTREAM_ID,
        cycle_id: CYCLE_ID,
        decision: "hold",
        to_level: 0,
        status: "applied",
      },
    ],
    workstream_autonomy_profiles: [
      {
        id: PROFILE_ID,
        organization_id: ORG,
        workstream_id: WORKSTREAM_ID,
        current_level: 0,
        max_level: 4,
        state: "active",
        policy: DEFAULT_AUTONOMY_POLICY,
        policy_version: 1,
      },
    ],
  });
});

describe("Gauntlet write fail-closed gates", () => {
  it("refuses operators, clients, and demo sessions from creating cycles or changing autonomy", async () => {
    const input = { delegationSpecId: SPEC_ID, recurrenceMode: "manual" as const };
    await expect(createGauntletCycle(actor({ role: "operator" }), input)).rejects.toThrow(AuthzError);
    await expect(createGauntletCycle(actor({ role: "client_admin" }), input)).rejects.toThrow(
      /Only operations managers/,
    );
    await expect(createGauntletCycle(actor({ source: "demo" }), input)).rejects.toThrow(
      /persistent Supabase workspace/,
    );
    await expect(evaluateGauntletAutonomy(actor({ role: "operator" }), CYCLE_ID)).rejects.toThrow(AuthzError);
    await expect(applyAutonomyDecision(actor({ role: "client_admin" }), DECISION_ID)).rejects.toThrow(AuthzError);
    await expect(updateAutonomyPolicy(actor({ role: "operator" }), PROFILE_ID, DEFAULT_AUTONOMY_POLICY)).rejects.toThrow(
      AuthzError,
    );
    expect(db?.inserts).toEqual([]);
  });

  it("refuses a cycle against a spec that is not active", async () => {
    db = createFakeDb({
      delegation_specs: [{ id: SPEC_ID, organization_id: ORG, workstream_id: WORKSTREAM_ID, status: "draft" }],
      gauntlet_cycles: [],
    });
    await expect(
      createGauntletCycle(actor(), { delegationSpecId: SPEC_ID, recurrenceMode: "manual" }),
    ).rejects.toThrow(/active Delegation Spec/);
    expect(db?.tables.gauntlet_cycles).toEqual([]);
  });

  it("lets operators add observations only while the cycle is observing, and never from a client or empty summary", async () => {
    await expect(
      addGauntletObservation(actor({ role: "client_admin" }), CYCLE_ID, {
        signalType: "intake",
        summary: "Customer restated the objective.",
      }),
    ).rejects.toThrow(/Only operations staff/);

    await expect(
      addGauntletObservation(actor(), CYCLE_ID, { signalType: "intake", summary: "   " }),
    ).rejects.toThrow(/signal type and summary/);

    db = createFakeDb({ gauntlet_cycles: [cycleRow({ status: "executing" })], gauntlet_observations: [] });
    await expect(
      addGauntletObservation(actor({ role: "operator", operatorId: "op_maya" }), CYCLE_ID, {
        signalType: "intake",
        summary: "Customer restated the objective.",
      }),
    ).rejects.toThrow(/while the cycle is observing/);
    expect(db?.inserts).toEqual([]);
  });

  it("refuses autonomy review outside that stage and will not apply a decision that is not proposed", async () => {
    await expect(evaluateGauntletAutonomy(actor(), CYCLE_ID)).rejects.toThrow(/not ready for autonomy review/);
    await expect(applyAutonomyDecision(actor(), DECISION_ID)).rejects.toThrow(/Only proposed autonomy decisions/);
    expect(db?.inserts).toEqual([]);
  });
});
