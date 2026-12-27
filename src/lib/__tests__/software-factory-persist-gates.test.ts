import { beforeEach, describe, expect, it, vi } from "vitest";
import { AuthzError, DomainError, type Actor } from "@/lib/domain";
import { SOFTWARE_FACTORY_RUN_INPUT } from "@/lib/software-factory-run-manager";
import { createFakeDb, type FakeDb } from "./fake-supabase";

let db: FakeDb | null;
vi.mock("@/lib/supabase/server", () => ({ supabaseServer: async () => db }));

import {
  attachPersistedSoftwareFactoryEvidence,
  bindSoftwareFactoryRun,
  freezePersistedSoftwareFactoryPacket,
  getSoftwareFactoryOverlay,
  inspectPersistedSoftwareFactoryRepository,
  listSoftwareFactoryOwnerQueue,
  recordPersistedSoftwareFactoryHandoffs,
  recordPersistedSoftwareFactoryOwnerDecision,
  rejectPersistedSoftwareFactoryForbiddenAction,
  transitionPersistedSoftwareFactoryRun,
} from "@/lib/software-factory-persist";

const ORG = "11111111-1111-4111-8111-111111111111";
const OTHER_ORG = "99999999-9999-4999-8999-999999999999";
const SPEC_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const RUN_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const FACTORY_RUN_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const NOW = "2026-09-06T12:00:00.000Z";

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

const BIND_INPUT = {
  taskId: "SF-TEST-001",
  repository: "Bthornton1994/Virtual-Assistant",
  baseBranch: "main",
  inScope: ["Record the run without merging."],
  acceptanceCriteria: ["A frozen packet exists."],
};

function specRow(overrides: Record<string, unknown> = {}) {
  return {
    id: SPEC_ID,
    organization_id: ORG,
    workstream_id: null,
    version: 1,
    status: "active",
    objective: "Govern a software request without merging.",
    definition_of_done: ["A hashed packet exists"],
    trigger_description: "Owner requests a software change",
    required_inputs: [SOFTWARE_FACTORY_RUN_INPUT],
    action_class: "prepare_only",
    authority_rules: ["Prepare only"],
    approval_points: ["owner_acceptance"],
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
    workstream_id: null,
    request_id: null,
    delegation_spec_id: SPEC_ID,
    gauntlet_cycle_id: null,
    status: "planned",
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

function factoryRunRow(overrides: Record<string, unknown> = {}) {
  return {
    id: FACTORY_RUN_ID,
    organization_id: ORG,
    task_id: "SF-TEST-001",
    workstream_run_id: RUN_ID,
    delegation_spec_id: SPEC_ID,
    lifecycle_status: "planned",
    merge_authorized_for_human: false,
    repository: "Bthornton1994/Virtual-Assistant",
    base_branch: "main",
    frozen_in_scope: ["Record the run without merging."],
    frozen_acceptance_criteria: ["A frozen packet exists."],
    packet: null,
    packet_hash: null,
    version: 1,
    connector_status: [],
    created_at: NOW,
    updated_at: NOW,
    ...overrides,
  };
}

function seeded(overrides: Record<string, unknown[]> = {}) {
  return createFakeDb({
    delegation_specs: [specRow()],
    workstream_runs: [runRow()],
    evidence_artifacts: [],
    outcome_receipts: [],
    software_factory_runs: [factoryRunRow()],
    software_factory_approvals: [],
    software_factory_events: [],
    ...overrides,
  });
}

beforeEach(() => {
  db = seeded();
});

describe("Software Factory persist fail-closed gates", () => {
  it("refuses clients and demo sessions from binding or mutating the overlay", async () => {
    const client = actor({ role: "client_admin" });
    const demo = actor({ source: "demo" });

    await expect(bindSoftwareFactoryRun(client, RUN_ID, BIND_INPUT)).rejects.toThrow(AuthzError);
    await expect(transitionPersistedSoftwareFactoryRun(client, RUN_ID, "discovery")).rejects.toThrow(AuthzError);
    await expect(inspectPersistedSoftwareFactoryRepository(client, RUN_ID, "notes")).rejects.toThrow(AuthzError);
    await expect(recordPersistedSoftwareFactoryHandoffs(client, RUN_ID)).rejects.toThrow(AuthzError);
    await expect(freezePersistedSoftwareFactoryPacket(client, RUN_ID, {})).rejects.toThrow(AuthzError);
    await expect(
      attachPersistedSoftwareFactoryEvidence(client, RUN_ID, {
        factoryKind: "ci",
        summary: "CI passed",
        conclusion: "success",
        satisfiedCriteria: [],
      }),
    ).rejects.toThrow(AuthzError);

    await expect(bindSoftwareFactoryRun(demo, RUN_ID, BIND_INPUT)).rejects.toThrow(/persistent Supabase workspace/);
    await expect(transitionPersistedSoftwareFactoryRun(demo, RUN_ID, "discovery")).rejects.toThrow(
      /Bind a Software Factory overlay/,
    );
    expect(db?.rpcs).toEqual([]);
    expect(db?.inserts).toEqual([]);
  });

  it("lets only a client record an owner decision, and never operations staff", async () => {
    await expect(
      recordPersistedSoftwareFactoryOwnerDecision(actor(), FACTORY_RUN_ID, {
        kind: "owner_acceptance",
        status: "approved",
        rationale: "Accepted after review.",
        sourceRefs: ["packet"],
      }),
    ).rejects.toThrow(/organization owner or a member/);
    await expect(
      recordPersistedSoftwareFactoryOwnerDecision(actor({ role: "operator", operatorId: "op_maya" }), FACTORY_RUN_ID, {
        kind: "owner_acceptance",
        status: "approved",
        rationale: "Accepted after review.",
        sourceRefs: ["packet"],
      }),
    ).rejects.toThrow(AuthzError);
    expect(db?.rpcs).toEqual([]);
  });

  it("does not list awaiting-owner runs to operations staff", async () => {
    db = createFakeDb({
      software_factory_runs: [
        {
          id: FACTORY_RUN_ID,
          task_id: "SF-TEST-001",
          lifecycle_status: "awaiting_owner",
          packet_hash: "a".repeat(64),
          workstream_run_id: RUN_ID,
          organization_id: ORG,
        },
      ],
    });
    await expect(listSoftwareFactoryOwnerQueue(actor())).resolves.toEqual([]);
    await expect(listSoftwareFactoryOwnerQueue(actor({ role: "client_admin" }))).resolves.toEqual([
      {
        factoryRunId: FACTORY_RUN_ID,
        taskId: "SF-TEST-001",
        workstreamRunId: RUN_ID,
        packetHash: "a".repeat(64),
        lifecycleStatus: "awaiting_owner",
      },
    ]);
  });

  it("binds only a prepare-only software-factory-run/v1 spec", async () => {
    db = seeded({
      delegation_specs: [specRow({ required_inputs: ["objective"] })],
      software_factory_runs: [],
    });
    await expect(bindSoftwareFactoryRun(actor(), RUN_ID, BIND_INPUT)).rejects.toThrow(
      /not a software-factory-run\/v1 prepare-only spec/,
    );

    db = seeded({
      delegation_specs: [specRow({ action_class: "external_execution" })],
      software_factory_runs: [],
    });
    await expect(bindSoftwareFactoryRun(actor(), RUN_ID, BIND_INPUT)).rejects.toThrow(/only runs under prepare_only/);
    expect(db.rpcs).toEqual([]);
  });

  it("refuses overlay writes when no Software Factory run is bound", async () => {
    db = seeded({ software_factory_runs: [] });
    await expect(transitionPersistedSoftwareFactoryRun(actor(), RUN_ID, "discovery")).rejects.toThrow(
      /Bind a Software Factory overlay before changing lifecycle state/,
    );
    await expect(inspectPersistedSoftwareFactoryRepository(actor(), RUN_ID, "notes")).rejects.toThrow(
      /before recording inspection/,
    );
    await expect(recordPersistedSoftwareFactoryHandoffs(actor(), RUN_ID)).rejects.toThrow(/before recording handoffs/);
    await expect(rejectPersistedSoftwareFactoryForbiddenAction(actor(), RUN_ID, "merge_pr")).rejects.toThrow(
      /before testing a forbidden action/,
    );
    expect(db.rpcs).toEqual([]);
  });

  it("keeps a customer in another tenant off an overlay even when the run exists", async () => {
    await expect(
      getSoftwareFactoryOverlay(actor({ role: "client_admin", organizationId: OTHER_ORG }), RUN_ID),
    ).rejects.toThrow(/Cross-tenant access denied/);
    const overlay = await getSoftwareFactoryOverlay(actor({ role: "client_admin" }), RUN_ID);
    expect(overlay?.run.id).toBe(FACTORY_RUN_ID);
    expect(db?.rpcs).toEqual([]);
  });

  it("refuses an invalid packet before the freeze writer runs", async () => {
    await expect(freezePersistedSoftwareFactoryPacket(actor(), RUN_ID, { TASK_ID: "not-a-packet" })).rejects.toThrow(
      DomainError,
    );
    expect(db?.rpcs).toEqual([]);
  });

  it("fails every forbidden action closed, including merge, even after an overlay exists", async () => {
    await expect(rejectPersistedSoftwareFactoryForbiddenAction(actor(), RUN_ID, "merge_pr")).rejects.toThrow(
      /Merge remains blocked/,
    );
    await expect(rejectPersistedSoftwareFactoryForbiddenAction(actor(), RUN_ID, "deploy_production")).rejects.toThrow(
      /does not merge pull requests/,
    );
    expect(db?.rpcs.map((call) => call.name)).toEqual([
      "software_factory_reject_forbidden_action",
      "software_factory_reject_forbidden_action",
    ]);
    expect(db?.rpcs[0]?.args).toEqual({ p_factory_run_id: FACTORY_RUN_ID, p_action: "merge_pr" });
  });
});
