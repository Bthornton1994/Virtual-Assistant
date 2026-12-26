import { beforeEach, describe, expect, it, vi } from "vitest";
import { AuthzError, type Actor } from "@/lib/domain";
import { sha256Text } from "@/lib/catalog-evidence-hash";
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
  failExecutionAttempt,
  freezeExecutionPlan,
  heartbeatExecutionAttempt,
  listExecutionPlans,
  reapExecutionLeases,
} from "@/lib/execution-runtime-persistence";

const ORG = "11111111-1111-4111-8111-111111111111";
const PLAN_ID = "22222222-2222-4222-8222-222222222222";
const RUN_ID = "33333333-3333-4333-8333-333333333333";
const SPEC_ID = "44444444-4444-4444-8444-444444444444";
const ATTEMPT_ID = "55555555-5555-4555-8555-555555555555";
const APPROVAL_ID = "66666666-6666-4666-8666-666666666666";
const TOKEN = "lease-token-must-be-at-least-32-chars";
const DEADLINE = "2026-09-03T11:00:00.000Z";
const CREATED_AT = "2026-09-03T10:00:00.000Z";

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

beforeEach(() => {
  admin = createFakeDb();
});

describe("execution runtime persistence fail-closed gates", () => {
  it("refuses demo sessions and clients before any plan write or listing", async () => {
    await expect(createExecutionPlan(actor({ source: "demo" }), plan())).rejects.toThrow(/unavailable in demo mode/);
    await expect(listExecutionPlans(actor({ role: "client_admin" }))).rejects.toThrow(AuthzError);
    await expect(createExecutionPlan(actor({ role: "client_member" }), plan())).rejects.toThrow(AuthzError);
    expect(admin?.inserts).toEqual([]);
    expect(admin?.rpcs).toEqual([]);
  });

  it("lets operators create plans but not freeze or cancel them", async () => {
    const operator = actor({ role: "operator", operatorId: "op_maya" });
    admin = null;
    await expect(createExecutionPlan(operator, plan())).rejects.toThrow(/verified server-side Supabase/);
    await expect(freezeExecutionPlan(operator, PLAN_ID)).rejects.toThrow(AuthzError);
    await expect(cancelExecutionPlan(operator, PLAN_ID)).rejects.toThrow(/Only operations managers/);
  });

  it("requires UUID identities at the persistence boundary even when the plan schema is valid", async () => {
    await expect(createExecutionPlan(actor(), plan({ planId: "plan-001" }))).rejects.toThrow(/planId must be a UUID/);
    expect(admin?.rpcs).toEqual([]);
  });

  it("refuses operators, demo sessions, and cross-tenant clients from deciding an execution approval", async () => {
    await expect(decideExecutionApproval(actor({ role: "operator" }), APPROVAL_ID, "approved")).rejects.toThrow(
      AuthzError,
    );
    await expect(
      decideExecutionApproval(actor({ role: "client_admin", source: "demo" }), APPROVAL_ID, "approved"),
    ).rejects.toThrow(/unavailable in demo mode/);
    await expect(decideExecutionApproval(actor(), "not-a-uuid", "rejected")).rejects.toThrow(/approvalId must be a UUID/);

    admin = createFakeDb({
      execution_approval_requests: [{ id: APPROVAL_ID, organization_id: ORG, status: "pending" }],
    });
    await expect(
      decideExecutionApproval(
        actor({ role: "client_admin", organizationId: "99999999-9999-4999-8999-999999999999" }),
        APPROVAL_ID,
        "approved",
      ),
    ).rejects.toThrow(/Cross-tenant access denied/);
    expect(admin.rpcs).toEqual([]);
  });

  it("hashes lease tokens and never sends plaintext to heartbeat or fail RPCs", async () => {
    admin!.rpcData = "attempt-ok";
    await heartbeatExecutionAttempt({
      attemptId: ATTEMPT_ID,
      workerId: "worker-research-1",
      leaseToken: TOKEN,
    });
    await failExecutionAttempt({
      attemptId: ATTEMPT_ID,
      workerId: "worker-research-1",
      leaseToken: TOKEN,
      failureClass: "executor_failure",
      failureSummary: "The executor returned no artifact.",
    });

    expect(admin?.rpcs).toEqual([
      {
        name: "heartbeat_execution_attempt",
        args: expect.objectContaining({
          p_attempt_id: ATTEMPT_ID,
          p_worker_id: "worker-research-1",
          p_lease_token_hash: sha256Text(TOKEN),
        }),
      },
      {
        name: "fail_execution_attempt",
        args: expect.objectContaining({
          p_lease_token_hash: sha256Text(TOKEN),
          p_failure_class: "executor_failure",
        }),
      },
    ]);
    for (const call of admin?.rpcs ?? []) {
      expect(JSON.stringify(call.args)).not.toContain(TOKEN);
    }
  });

  it("refuses short lease tokens, secret metadata, duplicate outputs, and empty failure summaries before any RPC", async () => {
    await expect(
      heartbeatExecutionAttempt({
        attemptId: ATTEMPT_ID,
        workerId: "worker-research-1",
        leaseToken: "too-short",
      }),
    ).rejects.toThrow(/never persisted in plaintext/);

    await expect(
      claimExecutionStep({
        workerId: "worker-research-1",
        capabilityKey: "business_research",
        leaseToken: TOKEN,
        leaseSeconds: 29,
      }),
    ).rejects.toThrow(/30 through 3600/);

    await expect(
      completeExecutionAttempt({
        attemptId: ATTEMPT_ID,
        workerId: "worker-research-1",
        leaseToken: TOKEN,
        metadata: { authorization: "Bearer secret" },
      }),
    ).rejects.toThrow(/secret-bearing field/);

    await expect(
      completeExecutionAttempt({
        attemptId: ATTEMPT_ID,
        workerId: "worker-research-1",
        leaseToken: TOKEN,
        outputArtifactIds: [ATTEMPT_ID, ATTEMPT_ID],
      }),
    ).rejects.toThrow(/must not contain duplicates/);

    await expect(
      failExecutionAttempt({
        attemptId: ATTEMPT_ID,
        workerId: "worker-research-1",
        leaseToken: TOKEN,
        failureClass: "executor_failure",
        failureSummary: "   ",
      }),
    ).rejects.toThrow(/failureSummary is required/);

    await expect(reapExecutionLeases(0)).rejects.toThrow(/1 through 1000/);
    await expect(
      completeExecutionAttempt({
        attemptId: ATTEMPT_ID,
        workerId: "worker-research-1",
        leaseToken: TOKEN,
        humanMinutes: -1,
      }),
    ).rejects.toThrow(/finite and non-negative/);
    expect(admin?.rpcs).toEqual([]);
  });
});
