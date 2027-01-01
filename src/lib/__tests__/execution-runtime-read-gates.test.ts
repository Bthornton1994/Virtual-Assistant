import { beforeEach, describe, expect, it, vi } from "vitest";
import { AuthzError, type Actor } from "@/lib/domain";
import { createFakeDb, type FakeDb } from "./fake-supabase";

vi.mock("server-only", () => ({}));

let admin: FakeDb | null;
vi.mock("@/lib/supabase/admin", () => ({ supabaseAdmin: () => admin }));

import { getExecutionPlan, refreshExecutionPlanQueue } from "@/lib/execution-runtime-persistence";

const ORG = "11111111-1111-4111-8111-111111111111";
const PLAN_ID = "22222222-2222-4222-8222-222222222222";
const RUN_ID = "33333333-3333-4333-8333-333333333333";
const SPEC_ID = "44444444-4444-4444-8444-444444444444";
const NOW = "2026-09-03T10:00:00.000Z";

function actor(overrides: Partial<Actor> = {}): Actor {
  return {
    id: "77777777-7777-4777-8777-777777777777",
    email: "ops@example.com",
    name: "Ops",
    role: "ops_manager",
    organizationId: ORG,
    operatorId: null,
    source: "supabase",
    ...overrides,
  };
}

function planRow(overrides: Record<string, unknown> = {}) {
  return {
    id: PLAN_ID,
    organization_id: ORG,
    run_id: RUN_ID,
    delegation_spec_id: SPEC_ID,
    plan_version: 1,
    delegation_spec_version: 1,
    status: "queued",
    plan_hash: "d".repeat(64),
    objective_snapshot: "Prepare a source-backed operating brief",
    authority_class: "prepare_only",
    data_policy_snapshot: { allowedSource: "public" },
    frozen_by: null,
    frozen_at: null,
    started_at: null,
    completed_at: null,
    created_by: actor().id,
    created_at: NOW,
    updated_at: NOW,
    ...overrides,
  };
}

beforeEach(() => {
  admin = createFakeDb({ execution_plans: [planRow()] });
});

describe("execution runtime plan read and queue refresh gates", () => {
  it("refuses demo sessions and clients before loading or refreshing a plan", async () => {
    await expect(getExecutionPlan(actor({ source: "demo" }), PLAN_ID)).rejects.toThrow(/unavailable in demo mode/);
    await expect(refreshExecutionPlanQueue(actor({ source: "demo" }), PLAN_ID)).rejects.toThrow(
      /unavailable in demo mode/,
    );
    await expect(getExecutionPlan(actor({ role: "client_admin" }), PLAN_ID)).rejects.toBeInstanceOf(AuthzError);
    await expect(refreshExecutionPlanQueue(actor({ role: "client_member" }), PLAN_ID)).rejects.toBeInstanceOf(AuthzError);
    expect(admin?.inserts).toEqual([]);
  });

  it("lets operators past the role gate, then fails closed without a service-role client", async () => {
    admin = null;
    const operator = actor({ role: "operator", operatorId: "op_maya" });
    await expect(getExecutionPlan(operator, PLAN_ID)).rejects.toThrow(/verified server-side Supabase/);
    await expect(refreshExecutionPlanQueue(operator, PLAN_ID)).rejects.toThrow(/verified server-side Supabase/);
  });

  it("requires a UUID plan identity before querying persistence", async () => {
    await expect(getExecutionPlan(actor(), "plan-001")).rejects.toThrow(/planId must be a UUID/);
    await expect(refreshExecutionPlanQueue(actor(), "plan-001")).rejects.toThrow(/planId must be a UUID/);
  });

  it("refuses a missing plan before mapping or refreshing the queue", async () => {
    admin = createFakeDb({ execution_plans: [] });
    await expect(getExecutionPlan(actor(), PLAN_ID)).rejects.toThrow(/Execution plan not found/);
    await expect(refreshExecutionPlanQueue(actor(), PLAN_ID)).rejects.toThrow(/Execution plan not found/);
  });

  it("returns the mapped plan for an authorized operator without writing", async () => {
    const operator = actor({ role: "operator", operatorId: "op_maya" });
    const plan = await getExecutionPlan(operator, PLAN_ID);
    expect(plan.id).toBe(PLAN_ID);
    expect(plan.organizationId).toBe(ORG);
    expect(plan.runId).toBe(RUN_ID);
    expect(plan.delegationSpecId).toBe(SPEC_ID);
    expect(plan.planHash).toBe("d".repeat(64));
    expect(plan.objective).toBe("Prepare a source-backed operating brief");
    expect(admin?.inserts).toEqual([]);
  });
});
