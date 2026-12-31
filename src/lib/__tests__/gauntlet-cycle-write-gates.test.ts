import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/domain";
import { AuthzError, DomainError } from "@/lib/domain";
import { createFakeDb, type FakeDb } from "./fake-supabase";

let db: FakeDb | null;
vi.mock("next/headers", () => ({ cookies: async () => ({ getAll: () => [], set: () => {} }) }));
vi.mock("@/lib/supabase/server", () => ({ supabaseServer: async () => db }));

import {
  addGauntletImpactAssessment,
  classifyGauntletFailure,
  createGauntletAttempt,
  diagnoseGauntletCycle,
  resolveGauntletFailure,
} from "@/lib/gauntlet";

const ORG = "11111111-1111-4111-8111-111111111111";
const CYCLE_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const FAILURE_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const NOW = "2026-12-31T10:00:00.000Z";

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
const demoOperator: Actor = { ...operator, id: "demo-op", source: "demo" };
const demoManager: Actor = { ...manager, id: "demo-mgr", source: "demo" };

const DIAGNOSIS = {
  diagnosis: "The executor dropped identity evidence.",
  bindingConstraint: "Identity evidence is required before validation.",
  selectedAction: "correct_inputs_then_retry",
  hypothesis: "A corrected input packet will pass the hard gate.",
};

const IMPACT = {
  direction: "improved" as const,
  hypothesis: "Corrected inputs reduce identity mismatches.",
  primaryMetric: "hard_gate_pass_rate",
  baseline: { rate: 0.4 },
  observed: { rate: 0.8 },
  delta: { rate: 0.4 },
  guardrails: [],
  evidenceRefs: ["receipt-1"],
  evidenceQuality: "moderate" as const,
  interpretation: "The second verified run passed the hard gate.",
};

function cycleRow(status: string) {
  return {
    id: CYCLE_ID,
    organization_id: ORG,
    workstream_id: "ws-1",
    delegation_spec_id: "spec-1",
    sequence: 1,
    status,
    recurrence_mode: "manual",
    trigger_kind: "manual",
    trigger_ref: null,
    objective_snapshot: "Prove the catalog packet.",
    hypothesis: "Frozen IDs hold.",
    parent_cycle_id: null,
    reentry_reason: "",
    created_by: manager.id,
    started_at: NOW,
    ended_at: null,
    created_at: NOW,
    updated_at: NOW,
  };
}

function failureRow(status: string) {
  return {
    id: FAILURE_ID,
    organization_id: ORG,
    cycle_id: CYCLE_ID,
    run_id: "run-1",
    status,
    classification: "unknown",
    severity: "medium",
  };
}

beforeEach(() => {
  db = createFakeDb();
});
afterEach(() => {
  db = null;
});

describe("diagnoseGauntletCycle fail-closed gates", () => {
  it("refuses clients before any Supabase call", async () => {
    db = createFakeDb({ gauntlet_cycles: [cycleRow("executing")] });
    await expect(diagnoseGauntletCycle(owner, CYCLE_ID, DIAGNOSIS)).rejects.toBeInstanceOf(AuthzError);
    expect(db.inserts).toEqual([]);
  });

  it("refuses demo operators before any Supabase call", async () => {
    db = createFakeDb({ gauntlet_cycles: [cycleRow("executing")] });
    await expect(diagnoseGauntletCycle(demoOperator, CYCLE_ID, DIAGNOSIS)).rejects.toThrow(DomainError);
    await expect(diagnoseGauntletCycle(demoOperator, CYCLE_ID, DIAGNOSIS)).rejects.toThrow(
      /persistent Supabase workspace/,
    );
    expect(db.inserts).toEqual([]);
  });

  it("requires every diagnosis field before opening a database session", async () => {
    db = null;
    await expect(
      diagnoseGauntletCycle(operator, CYCLE_ID, { ...DIAGNOSIS, diagnosis: "   " }),
    ).rejects.toThrow(/Diagnosis, binding constraint, selected action, and hypothesis are all required/);
  });

  it("lets operators past the role gate, then fails closed without a Supabase client", async () => {
    db = null;
    await expect(diagnoseGauntletCycle(operator, CYCLE_ID, DIAGNOSIS)).rejects.toThrow(/requires Supabase/);
  });
});

describe("createGauntletAttempt fail-closed gates", () => {
  it("refuses clients before any run insert", async () => {
    db = createFakeDb({ gauntlet_cycles: [cycleRow("executing")] });
    await expect(createGauntletAttempt(owner, CYCLE_ID)).rejects.toBeInstanceOf(AuthzError);
    expect(db.inserts).toEqual([]);
  });

  it("refuses demo operators before any run insert", async () => {
    db = createFakeDb({ gauntlet_cycles: [cycleRow("executing")] });
    await expect(createGauntletAttempt(demoOperator, CYCLE_ID)).rejects.toThrow(/persistent Supabase workspace/);
    expect(db.inserts).toEqual([]);
  });

  it("lets operators past the role gate, then fails closed without a Supabase client", async () => {
    db = null;
    await expect(createGauntletAttempt(operator, CYCLE_ID)).rejects.toThrow(/requires Supabase/);
  });

  it("refuses an attempt while the cycle is observing", async () => {
    db = createFakeDb({ gauntlet_cycles: [cycleRow("observing")] });
    await expect(createGauntletAttempt(operator, CYCLE_ID)).rejects.toThrow(
      /Cycle is not ready for an execution attempt/,
    );
    expect(db.inserts).toEqual([]);
  });

  it("refuses an attempt when the cycle is missing", async () => {
    db = createFakeDb({ gauntlet_cycles: [] });
    await expect(createGauntletAttempt(operator, CYCLE_ID)).rejects.toThrow(/Gauntlet cycle not found/);
    expect(db.inserts).toEqual([]);
  });
});

describe("classifyGauntletFailure fail-closed gates", () => {
  const classification = {
    classification: "evidence_failure" as const,
    severity: "high" as const,
    rootCause: "Identity evidence was omitted.",
    correctiveAction: "Re-freeze the input packet with manufacturer URLs.",
  };

  it("refuses clients before reading a failure", async () => {
    db = createFakeDb({ gauntlet_failures: [failureRow("open")] });
    await expect(classifyGauntletFailure(owner, FAILURE_ID, classification)).rejects.toBeInstanceOf(AuthzError);
    expect(db.inserts).toEqual([]);
  });

  it("lets operators past the role gate, then fails closed without a Supabase client", async () => {
    db = null;
    await expect(classifyGauntletFailure(operator, FAILURE_ID, classification)).rejects.toThrow(/requires Supabase/);
  });

  it("refuses a missing failure", async () => {
    db = createFakeDb({ gauntlet_failures: [] });
    await expect(classifyGauntletFailure(operator, FAILURE_ID, classification)).rejects.toThrow(
      /Gauntlet failure not found/,
    );
  });

  it("refuses classification once the failure is no longer open", async () => {
    db = createFakeDb({ gauntlet_failures: [failureRow("resolved")] });
    await expect(classifyGauntletFailure(operator, FAILURE_ID, classification)).rejects.toThrow(
      /Only open failures can be classified/,
    );
  });
});

describe("resolveGauntletFailure fail-closed gates", () => {
  it("refuses clients before reading a failure", async () => {
    db = createFakeDb({ gauntlet_failures: [failureRow("open")] });
    await expect(resolveGauntletFailure(owner, FAILURE_ID)).rejects.toBeInstanceOf(AuthzError);
  });

  it("lets operators past the role gate, then fails closed without a Supabase client", async () => {
    db = null;
    await expect(resolveGauntletFailure(operator, FAILURE_ID)).rejects.toThrow(/requires Supabase/);
  });

  it("refuses a missing failure", async () => {
    db = createFakeDb({ gauntlet_failures: [] });
    await expect(resolveGauntletFailure(operator, FAILURE_ID)).rejects.toThrow(/Gauntlet failure not found/);
  });
});

describe("addGauntletImpactAssessment fail-closed gates", () => {
  it("refuses clients before any impact insert", async () => {
    db = createFakeDb({ gauntlet_cycles: [cycleRow("impact_review")] });
    await expect(addGauntletImpactAssessment(owner, CYCLE_ID, IMPACT)).rejects.toBeInstanceOf(AuthzError);
    expect(db.inserts).toEqual([]);
  });

  it("refuses operators; impact review is manager-only", async () => {
    db = createFakeDb({ gauntlet_cycles: [cycleRow("impact_review")] });
    await expect(addGauntletImpactAssessment(operator, CYCLE_ID, IMPACT)).rejects.toBeInstanceOf(AuthzError);
    expect(db.inserts).toEqual([]);
  });

  it("refuses demo managers before any Supabase call", async () => {
    db = createFakeDb({ gauntlet_cycles: [cycleRow("impact_review")] });
    await expect(addGauntletImpactAssessment(demoManager, CYCLE_ID, IMPACT)).rejects.toThrow(
      /persistent Supabase workspace/,
    );
    expect(db.inserts).toEqual([]);
  });

  it("lets managers past the role gate, then fails closed without a Supabase client", async () => {
    db = null;
    await expect(addGauntletImpactAssessment(manager, CYCLE_ID, IMPACT)).rejects.toThrow(/requires Supabase/);
  });

  it("refuses impact assessment while the cycle is still executing", async () => {
    db = createFakeDb({ gauntlet_cycles: [cycleRow("executing")] });
    await expect(addGauntletImpactAssessment(manager, CYCLE_ID, IMPACT)).rejects.toThrow(
      /Cycle is not ready for business-impact assessment/,
    );
    expect(db.inserts).toEqual([]);
  });

  it("refuses impact assessment without a verified run", async () => {
    db = createFakeDb({
      gauntlet_cycles: [cycleRow("impact_review")],
      workstream_runs: [
        {
          id: "run-open",
          organization_id: ORG,
          gauntlet_cycle_id: CYCLE_ID,
          status: "awaiting_verification",
          attempt_number: 1,
        },
      ],
    });
    await expect(addGauntletImpactAssessment(manager, CYCLE_ID, IMPACT)).rejects.toThrow(
      /No verified Gauntlet run exists for impact assessment/,
    );
    expect(db.inserts).toEqual([]);
  });
});
