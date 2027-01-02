import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Actor } from "@/lib/domain";
import { createFakeDb, type FakeDb } from "./fake-supabase";

let db: FakeDb | null;
vi.mock("next/headers", () => ({ cookies: async () => ({ getAll: () => [], set: () => {} }) }));
vi.mock("@/lib/supabase/server", () => ({ supabaseServer: async () => db }));

import {
  activateDelegationSpec,
  addEvidenceArtifact,
  createDelegationSpec,
  createWorkstreamRun,
  verifyWorkstreamRun,
} from "@/lib/execution-primitives";

const ORG = "11111111-1111-4111-8111-111111111111";
const WORKSTREAM_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SPEC_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const ACTIVE_SPEC_ID = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const RUN_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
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

const SPEC_INPUT = {
  workstreamId: WORKSTREAM_ID,
  objective: "Prepare a bounded research brief",
  definitionOfDone: ["A hashed evidence packet exists"],
  triggerDescription: "Owner requests a brief",
  requiredInputs: ["objective"],
  actionClass: "prepare_only" as const,
  authorityRules: ["Prepare only"],
  approvalPoints: ["Outcome Receipt"],
  verificationRules: ["Independent review"],
  exceptionPolicy: ["Escalate"],
  sla: "2 days",
};

function specRow(overrides: Record<string, unknown> = {}) {
  return {
    id: SPEC_ID,
    organization_id: ORG,
    workstream_id: WORKSTREAM_ID,
    version: 1,
    status: "draft",
    objective: "Prepare a bounded research brief",
    definition_of_done: ["A hashed evidence packet exists"],
    trigger_description: "Owner requests a brief",
    required_inputs: ["objective"],
    action_class: "prepare_only",
    authority_rules: ["Prepare only"],
    approval_points: ["Outcome Receipt"],
    verification_rules: ["Independent review"],
    exception_policy: ["Escalate"],
    sla: "2 days",
    economic_envelope: {},
    data_policy: {},
    created_by: null,
    activated_by: null,
    activated_at: null,
    created_at: NOW,
    updated_at: NOW,
    ...overrides,
  };
}

function runRow(overrides: Record<string, unknown> = {}) {
  return {
    id: RUN_ID,
    organization_id: ORG,
    workstream_id: WORKSTREAM_ID,
    request_id: null,
    delegation_spec_id: SPEC_ID,
    gauntlet_cycle_id: null,
    status: "running",
    initiated_by: null,
    executor_summary: {},
    human_minutes: 0,
    owner_minutes: 0,
    ai_cost_micros: 0,
    tool_cost_micros: 0,
    started_at: NOW,
    completed_at: null,
    notes: "",
    created_at: NOW,
    updated_at: NOW,
    ...overrides,
  };
}

const RECEIPT_INPUT = {
  verificationStatus: "passed" as const,
  definitionOfDoneMet: true,
  summary: "The brief met the definition of done.",
  verificationNotes: "Checked the hashed packet.",
  actionsTaken: ["Reviewed"],
  exceptions: [],
  unresolvedDecisions: [],
};

beforeEach(() => {
  db = createFakeDb({
    workstreams: [{ id: WORKSTREAM_ID, organization_id: ORG }],
    delegation_specs: [specRow()],
    workstream_runs: [runRow()],
    evidence_artifacts: [],
    outcome_receipts: [],
    audit_events: [],
  });
});
afterEach(() => {
  db = null;
});

describe("Delegation Spec lifecycle identity gates", () => {
  it("refuses to author a spec onto a missing workstream", async () => {
    db = createFakeDb({
      workstreams: [],
      delegation_specs: [],
    });
    await expect(createDelegationSpec(actor(), SPEC_INPUT)).rejects.toThrow(/Workstream not found/);
    expect(db.tables.delegation_specs).toEqual([]);
    expect(db.inserts).toEqual([]);
  });

  it("refuses to activate a missing Delegation Spec", async () => {
    db = createFakeDb({ delegation_specs: [] });
    await expect(activateDelegationSpec(actor(), SPEC_ID)).rejects.toThrow(/Delegation Spec not found/);
  });

  it("refuses to activate a draft spec that does not belong to a workstream", async () => {
    db = createFakeDb({
      delegation_specs: [specRow({ workstream_id: null })],
    });
    await expect(activateDelegationSpec(actor(), SPEC_ID)).rejects.toThrow(
      /Step 2 requires a Delegation Spec to belong to a workstream/,
    );
    expect(db.tables.delegation_specs[0]?.status).toBe("draft");
  });

  it("refuses a second active spec on the same workstream", async () => {
    db = createFakeDb({
      delegation_specs: [
        specRow(),
        specRow({ id: ACTIVE_SPEC_ID, status: "active", version: 2 }),
      ],
    });
    await expect(activateDelegationSpec(actor(), SPEC_ID)).rejects.toThrow(
      /already has an active Delegation Spec/,
    );
    expect(db.tables.delegation_specs.find((row) => row.id === SPEC_ID)?.status).toBe("draft");
  });
});

describe("workstream run and evidence identity gates", () => {
  it("refuses to start a run from a missing Delegation Spec", async () => {
    db = createFakeDb({
      delegation_specs: [],
      workstream_runs: [],
    });
    await expect(createWorkstreamRun(actor(), SPEC_ID)).rejects.toThrow(/Delegation Spec not found/);
    expect(db.tables.workstream_runs).toEqual([]);
  });

  it("refuses evidence on a missing run before any insert", async () => {
    db = createFakeDb({
      workstream_runs: [],
      evidence_artifacts: [],
    });
    await expect(
      addEvidenceArtifact(actor(), RUN_ID, { kind: "source", summary: "Public page" }),
    ).rejects.toThrow(/Workstream run not found/);
    expect(db.inserts).toEqual([]);
  });

  it("refuses a receipt on a missing run", async () => {
    db = createFakeDb({
      workstream_runs: [],
      outcome_receipts: [],
    });
    await expect(verifyWorkstreamRun(actor(), RUN_ID, RECEIPT_INPUT)).rejects.toThrow(
      /Workstream run not found/,
    );
    expect(db.inserts).toEqual([]);
  });
});
