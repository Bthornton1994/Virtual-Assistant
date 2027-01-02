import { beforeEach, describe, expect, it, vi } from "vitest";
import { AuthzError, type Actor } from "@/lib/domain";
import type { ExecutionPlanInput, ExecutionPlanStep } from "@/lib/execution-runtime";
import { createFakeDb, type FakeDb } from "./fake-supabase";

vi.mock("server-only", () => ({}));

let admin: FakeDb | null;
vi.mock("@/lib/supabase/admin", () => ({ supabaseAdmin: () => admin }));

import {
  cancelExecutionPlan,
  claimExecutionStep,
  completeExecutionAttempt,
  createExecutionPlan,
  decideExecutionApproval,
  freezeExecutionPlan,
  listExecutionPlans,
} from "@/lib/execution-runtime-persistence";

const ORG = "11111111-1111-4111-8111-111111111111";
const OTHER_ORG = "99999999-9999-4999-8999-999999999999";
const PLAN_ID = "22222222-2222-4222-8222-222222222222";
const OTHER_PLAN_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const RUN_ID = "33333333-3333-4333-8333-333333333333";
const SPEC_ID = "44444444-4444-4444-8444-444444444444";
const OTHER_SPEC_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const ATTEMPT_ID = "55555555-5555-4555-8555-555555555555";
const APPROVAL_ID = "66666666-6666-4666-8666-666666666666";
const TOKEN = "lease-token-must-be-at-least-32-chars";
const DEADLINE = "2026-09-03T11:00:00.000Z";
const CREATED_AT = "2026-09-03T10:00:00.000Z";
const NOW = CREATED_AT;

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

function step(overrides: Partial<ExecutionPlanStep> = {}): ExecutionPlanStep {
  return {
    stepKey: "research",
    sequence: 1,
    title: "Prepare source-backed research",
    capabilityKey: "business_research",
    inputContractVersion: "business-input/v1",
    outputContractVersion: "business-evidence/v1",
    actionClass: "prepare_only",
    dataSensitivity: "public",
    dependsOn: [],
    requiresHumanApproval: false,
    externalSideEffect: false,
    mayOwnAuthoritativeState: false,
    maxAttempts: 2,
    deadline: DEADLINE,
    ...overrides,
  };
}

function plan(overrides: Partial<ExecutionPlanInput> = {}): ExecutionPlanInput {
  return {
    schemaVersion: "execution-runtime/v1",
    planId: PLAN_ID,
    runId: RUN_ID,
    organizationId: ORG,
    delegationSpecId: SPEC_ID,
    planVersion: 1,
    delegationSpecVersion: 1,
    objective: "Prepare a source-backed operating brief",
    authorityClass: "prepare_only",
    dataPolicy: { allowedSource: "public" },
    steps: [step()],
    createdAt: CREATED_AT,
    mayOwnAuthoritativeState: false,
    ...overrides,
  };
}

function specRow(overrides: Record<string, unknown> = {}) {
  return {
    id: SPEC_ID,
    organization_id: ORG,
    version: 1,
    status: "active",
    action_class: "prepare_only",
    ...overrides,
  };
}

function runRow(overrides: Record<string, unknown> = {}) {
  return {
    id: RUN_ID,
    organization_id: ORG,
    delegation_spec_id: SPEC_ID,
    status: "running",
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

function matchingSeed(overrides: Record<string, unknown[]> = {}) {
  return createFakeDb({
    workstream_runs: [runRow()],
    delegation_specs: [specRow()],
    execution_plans: [],
    execution_plan_steps: [],
    execution_attempts: [],
    execution_approval_requests: [],
    ...overrides,
  });
}

beforeEach(() => {
  admin = matchingSeed();
});

describe("createExecutionPlan run and spec binding", () => {
  it("refuses a plan whose run is missing before any write", async () => {
    admin = matchingSeed({ workstream_runs: [] });
    await expect(createExecutionPlan(actor(), plan())).rejects.toThrow(/Workstream Run not found/);
    expect(admin.inserts).toEqual([]);
  });

  it("refuses a plan whose tenant does not match its Workstream Run", async () => {
    admin = matchingSeed({ workstream_runs: [runRow({ organization_id: OTHER_ORG })] });
    await expect(createExecutionPlan(actor(), plan())).rejects.toBeInstanceOf(AuthzError);
    await expect(createExecutionPlan(actor(), plan())).rejects.toThrow(/tenant does not match its Run/);
    expect(admin.inserts).toEqual([]);
  });

  it("refuses a plan whose Delegation Spec does not match its Workstream Run", async () => {
    admin = matchingSeed({
      workstream_runs: [runRow({ delegation_spec_id: OTHER_SPEC_ID })],
    });
    await expect(createExecutionPlan(actor(), plan())).rejects.toThrow(
      /Delegation Spec does not match its Run/,
    );
    expect(admin.inserts).toEqual([]);
  });

  it("refuses a plan whose Delegation Spec is missing from the plan tenant", async () => {
    admin = matchingSeed({
      delegation_specs: [specRow({ organization_id: OTHER_ORG })],
    });
    await expect(createExecutionPlan(actor(), plan())).rejects.toThrow(
      /Delegation Spec not found in the plan tenant/,
    );
    expect(admin.inserts).toEqual([]);
  });

  it("refuses a plan that does not snapshot the active Delegation Spec version", async () => {
    admin = matchingSeed({ delegation_specs: [specRow({ status: "draft" })] });
    await expect(createExecutionPlan(actor(), plan())).rejects.toThrow(
      /must snapshot the active Delegation Spec version/,
    );

    admin = matchingSeed({ delegation_specs: [specRow({ version: 2 })] });
    await expect(createExecutionPlan(actor(), plan())).rejects.toThrow(
      /must snapshot the active Delegation Spec version/,
    );
    expect(admin.inserts).toEqual([]);
  });

  it("refuses a plan whose authority exceeds the Delegation Spec ceiling", async () => {
    await expect(
      createExecutionPlan(actor(), plan({ authorityClass: "external_execution" })),
    ).rejects.toThrow(/cannot exceed the Delegation Spec authority ceiling/);
    expect(admin?.inserts).toEqual([]);
  });
});

describe("listExecutionPlans tenant filter", () => {
  it("requires a UUID organization filter before querying", async () => {
    await expect(listExecutionPlans(actor(), "org-northline")).rejects.toThrow(
      /organizationId must be a UUID/,
    );
  });

  it("returns only the requested tenant's plans", async () => {
    admin = matchingSeed({
      execution_plans: [
        planRow(),
        planRow({ id: OTHER_PLAN_ID, organization_id: OTHER_ORG }),
      ],
    });
    const listed = await listExecutionPlans(actor(), ORG);
    expect(listed.map((row) => row.id)).toEqual([PLAN_ID]);
    expect(listed.every((row) => row.organizationId === ORG)).toBe(true);
    expect(admin.inserts).toEqual([]);
  });
});

describe("freeze, cancel, and approval identity gates", () => {
  it("refuses freeze and cancel when the plan is missing", async () => {
    await expect(freezeExecutionPlan(actor(), PLAN_ID)).rejects.toThrow(/Execution plan not found/);
    await expect(cancelExecutionPlan(actor(), PLAN_ID)).rejects.toThrow(/Execution plan not found/);
    expect(admin?.inserts).toEqual([]);
  });

  it("refuses an approval decision when the request is missing", async () => {
    await expect(decideExecutionApproval(actor(), APPROVAL_ID, "approved")).rejects.toThrow(
      /Execution approval request not found/,
    );
    expect(admin?.inserts).toEqual([]);
  });
});

describe("claim and complete fail closed without a bound step", () => {
  it("returns null when no ready step exists for the capability", async () => {
    await expect(
      claimExecutionStep({
        workerId: "worker-research-1",
        capabilityKey: "business_research",
        leaseToken: TOKEN,
      }),
    ).resolves.toBeNull();
    expect(admin?.inserts).toEqual([]);
  });

  it("refuses a claim when the ready step's worker has no executor profile", async () => {
    admin = matchingSeed({
      execution_plans: [planRow()],
      execution_plan_steps: [
        {
          id: "88888888-8888-4888-8888-888888888888",
          organization_id: ORG,
          plan_id: PLAN_ID,
          run_id: RUN_ID,
          step_key: "research",
          capability_key: "business_research",
          action_class: "prepare_only",
          status: "ready",
          deadline_at: DEADLINE,
          input_artifact_ids: [],
          output_contract_version: "business-evidence/v1",
        },
      ],
      executor_profiles: [],
    });
    await expect(
      claimExecutionStep({
        workerId: "worker-research-1",
        capabilityKey: "business_research",
        leaseToken: TOKEN,
      }),
    ).rejects.toThrow(/Executor profile not found for the claiming worker/);
    expect(admin.inserts).toEqual([]);
  });

  it("refuses complete when the execution attempt is missing", async () => {
    await expect(
      completeExecutionAttempt({
        attemptId: ATTEMPT_ID,
        workerId: "worker-research-1",
        leaseToken: TOKEN,
      }),
    ).rejects.toThrow(/Execution attempt not found/);
    expect(admin?.inserts).toEqual([]);
  });
});
