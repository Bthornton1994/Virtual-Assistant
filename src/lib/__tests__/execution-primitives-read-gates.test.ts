import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthzError, DomainError, type Actor } from "@/lib/domain";
import { createFakeDb, type FakeDb } from "./fake-supabase";

let db: FakeDb | null;
vi.mock("next/headers", () => ({ cookies: async () => ({ getAll: () => [], set: () => {} }) }));
vi.mock("@/lib/supabase/server", () => ({ supabaseServer: async () => db }));

import { getWorkstreamRunBundle, listDelegationSpecs, listWorkstreamRuns } from "@/lib/execution-primitives";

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

const owner = actor({
  id: "owner-1",
  email: "owner@example.com",
  name: "Owner",
  role: "client_admin",
  operatorId: null,
});
const otherOwner = actor({
  id: "other-owner",
  email: "other@example.com",
  name: "Other",
  role: "client_admin",
  organizationId: OTHER_ORG,
  operatorId: null,
});
const demoOwner = actor({ ...owner, id: "demo-owner", source: "demo" });

function specRow(overrides: Record<string, unknown> = {}) {
  return {
    id: SPEC_ID,
    organization_id: ORG,
    workstream_id: WORKSTREAM_ID,
    version: 1,
    status: "active",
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
    activated_at: NOW,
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

beforeEach(() => {
  db = createFakeDb({
    delegation_specs: [specRow()],
    workstream_runs: [runRow()],
    evidence_artifacts: [],
    outcome_receipts: [],
  });
});
afterEach(() => {
  db = null;
});

describe("execution primitive list and bundle read gates", () => {
  it("refuses demo sessions before listing specs or runs", async () => {
    await expect(listDelegationSpecs(demoOwner)).rejects.toThrow(DomainError);
    await expect(listDelegationSpecs(demoOwner)).rejects.toThrow(/demo mode is read-only/);
    await expect(listWorkstreamRuns(demoOwner)).rejects.toThrow(/demo mode is read-only/);
    await expect(getWorkstreamRunBundle(demoOwner, RUN_ID)).rejects.toThrow(/demo mode is read-only/);
  });

  it("lets operators past the demo gate, then fails closed without a Supabase client", async () => {
    db = null;
    const operator = actor({ role: "operator", operatorId: "op_maya" });
    await expect(listDelegationSpecs(operator)).rejects.toThrow(/require Supabase/);
    await expect(listWorkstreamRuns(operator)).rejects.toThrow(/require Supabase/);
    await expect(getWorkstreamRunBundle(operator, RUN_ID)).rejects.toThrow(/require Supabase/);
  });

  it("keeps a customer from listing another organization's specs or runs", async () => {
    await expect(listDelegationSpecs(otherOwner, ORG)).rejects.toBeInstanceOf(AuthzError);
    await expect(listDelegationSpecs(otherOwner, ORG)).rejects.toThrow(/Cross-tenant access denied/);
    await expect(listWorkstreamRuns(otherOwner, ORG)).rejects.toThrow(/Cross-tenant access denied/);
  });

  it("lets a customer list their own tenant and omits the other organization's rows", async () => {
    db = createFakeDb({
      delegation_specs: [specRow(), specRow({ id: "spec-other", organization_id: OTHER_ORG })],
      workstream_runs: [runRow(), runRow({ id: "run-other", organization_id: OTHER_ORG, delegation_spec_id: "spec-other" })],
    });
    const specs = await listDelegationSpecs(owner, ORG);
    const runs = await listWorkstreamRuns(owner, ORG);
    expect(specs.map((row) => row.id)).toEqual([SPEC_ID]);
    expect(runs.map((row) => row.id)).toEqual([RUN_ID]);
  });

  it("refuses a missing run before loading the spec or evidence", async () => {
    db = createFakeDb({
      delegation_specs: [specRow()],
      workstream_runs: [],
      evidence_artifacts: [],
      outcome_receipts: [],
    });
    await expect(getWorkstreamRunBundle(owner, RUN_ID)).rejects.toThrow(/Workstream run not found/);
  });

  it("keeps a customer from opening another organization's run bundle", async () => {
    await expect(getWorkstreamRunBundle(otherOwner, RUN_ID)).rejects.toBeInstanceOf(AuthzError);
    await expect(getWorkstreamRunBundle(otherOwner, RUN_ID)).rejects.toThrow(/Cross-tenant access denied/);
  });

  it("returns the run, spec, and empty evidence for an authorized operator", async () => {
    const bundle = await getWorkstreamRunBundle(actor({ role: "operator", operatorId: "op_maya" }), RUN_ID);
    expect(bundle.run.id).toBe(RUN_ID);
    expect(bundle.run.organizationId).toBe(ORG);
    expect(bundle.spec.id).toBe(SPEC_ID);
    expect(bundle.evidence).toEqual([]);
    expect(bundle.receipt).toBeNull();
  });
});
