import { beforeEach, describe, expect, it, vi } from "vitest";
import { AuthzError, type Actor } from "@/lib/domain";
import { SOFTWARE_FACTORY_PACKET_SCHEMA_VERSION } from "@/lib/software-factory-run-manager";
import { TWL_PREPARE_PROOF_ASSIGNMENT_SCHEMA } from "@/lib/twl-prepare-proof";
import { createFakeDb, type FakeDb } from "./fake-supabase";

let db: FakeDb | null;
vi.mock("@/lib/supabase/server", () => ({ supabaseServer: async () => db }));

import {
  activateDelegationSpec,
  addEvidenceArtifact,
  createDelegationSpec,
  createWorkstreamRun,
  verifyWorkstreamRun,
} from "@/lib/execution-primitives";

const ORG = "11111111-1111-4111-8111-111111111111";
const OTHER_ORG = "99999999-9999-4999-8999-999999999999";
const WORKSTREAM_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SPEC_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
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

describe("execution primitives fail-closed gates", () => {
  it("refuses operators, clients without admin, and demo sessions from authoring or activating specs", async () => {
    await expect(createDelegationSpec(actor({ role: "operator" }), SPEC_INPUT)).rejects.toThrow(AuthzError);
    await expect(createDelegationSpec(actor({ role: "client_member" }), SPEC_INPUT)).rejects.toThrow(
      /organization admins or operations managers/,
    );
    await expect(createDelegationSpec(actor({ source: "demo" }), SPEC_INPUT)).rejects.toThrow(
      /persistent Supabase workspace/,
    );
    await expect(activateDelegationSpec(actor({ role: "client_admin" }), SPEC_ID)).rejects.toThrow(
      /Only operations managers can activate/,
    );
    await expect(activateDelegationSpec(actor({ role: "operator" }), SPEC_ID)).rejects.toThrow(AuthzError);
    expect(db?.inserts).toEqual([]);
  });

  it("refuses an empty objective, missing definition of done, and an invalid economic envelope before any write", async () => {
    await expect(createDelegationSpec(actor(), { ...SPEC_INPUT, objective: "  " })).rejects.toThrow(/requires an objective/);
    await expect(createDelegationSpec(actor(), { ...SPEC_INPUT, definitionOfDone: [] })).rejects.toThrow(
      /definition-of-done/,
    );
    await expect(
      createDelegationSpec(actor(), { ...SPEC_INPUT, economicEnvelope: { maxHumanMinutes: -1 } }),
    ).rejects.toThrow(/Invalid economic envelope/);
    expect(db?.inserts).toEqual([]);
  });

  it("keeps a customer from authoring a spec onto another organization's workstream", async () => {
    await expect(
      createDelegationSpec(actor({ role: "client_admin", organizationId: OTHER_ORG }), SPEC_INPUT),
    ).rejects.toThrow(/Cross-tenant access denied/);
    expect(db?.tables.delegation_specs).toHaveLength(1);
  });

  it("activates only a draft spec and will not start a run from a draft", async () => {
    db = createFakeDb({
      workstreams: [{ id: WORKSTREAM_ID, organization_id: ORG }],
      delegation_specs: [specRow({ status: "active" })],
      workstream_runs: [],
    });
    await expect(activateDelegationSpec(actor(), SPEC_ID)).rejects.toThrow(/Only a draft Delegation Spec/);
    await expect(createWorkstreamRun(actor({ role: "client_admin" }), SPEC_ID)).rejects.toThrow(
      /Only operations staff can create workstream runs/,
    );

    db = createFakeDb({
      delegation_specs: [specRow({ status: "draft" })],
      workstream_runs: [],
    });
    await expect(createWorkstreamRun(actor(), SPEC_ID)).rejects.toThrow(/active Delegation Spec/);
    expect(db?.tables.workstream_runs).toEqual([]);
  });

  it("lets only managers issue receipts, and never a pass when definition of done is unmet or the QA score is out of range", async () => {
    await expect(verifyWorkstreamRun(actor({ role: "operator" }), RUN_ID, RECEIPT_INPUT)).rejects.toThrow(
      /Only operations managers can issue Outcome Receipts/,
    );
    await expect(
      verifyWorkstreamRun(actor({ source: "demo" }), RUN_ID, RECEIPT_INPUT),
    ).rejects.toThrow(/persistent Supabase workspace/);
    await expect(
      verifyWorkstreamRun(actor(), RUN_ID, { ...RECEIPT_INPUT, definitionOfDoneMet: false }),
    ).rejects.toThrow(/definition of done is not met/);
    await expect(verifyWorkstreamRun(actor(), RUN_ID, { ...RECEIPT_INPUT, qaScore: 101 })).rejects.toThrow(
      /QA score must be between 0 and 100/,
    );
    await expect(verifyWorkstreamRun(actor(), RUN_ID, { ...RECEIPT_INPUT, summary: "  " })).rejects.toThrow(
      /requires a summary/,
    );
    expect(db?.tables.outcome_receipts).toEqual([]);
  });

  it("attaches evidence only while a run is in progress, and never through reserved TWL or Software Factory schemas", async () => {
    await expect(
      addEvidenceArtifact(actor({ role: "client_admin" }), RUN_ID, { kind: "source", summary: "Public page" }),
    ).rejects.toThrow(/Only operations staff can attach execution evidence/);
    await expect(
      addEvidenceArtifact(actor(), RUN_ID, { kind: "source", summary: "  " }),
    ).rejects.toThrow(/Evidence requires a summary/);

    db = createFakeDb({ workstream_runs: [runRow({ status: "planned" })], evidence_artifacts: [] });
    await expect(
      addEvidenceArtifact(actor(), RUN_ID, { kind: "source", summary: "Public page" }),
    ).rejects.toThrow(/while a run is in progress/);

    db = createFakeDb({ workstream_runs: [runRow({ status: "running" })], evidence_artifacts: [] });
    await expect(
      addEvidenceArtifact(actor(), RUN_ID, {
        kind: "observation",
        summary: "Reserved TWL assignment",
        payload: { schemaVersion: TWL_PREPARE_PROOF_ASSIGNMENT_SCHEMA },
      }),
    ).rejects.toThrow(/Reserved TWL proof evidence/);
    await expect(
      addEvidenceArtifact(actor(), RUN_ID, {
        kind: "observation",
        summary: "Reserved factory packet",
        payload: { schemaVersion: SOFTWARE_FACTORY_PACKET_SCHEMA_VERSION },
      }),
    ).rejects.toThrow(/Reserved Software Factory evidence/);
    expect(db?.inserts).toEqual([]);
  });
});
