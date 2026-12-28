import { beforeEach, describe, expect, it, vi } from "vitest";
import { AuthzError, DomainError, type Actor } from "@/lib/domain";

const supabaseServer = vi.fn();

vi.mock("@/lib/supabase/server", () => ({
  supabaseServer: () => supabaseServer(),
}));

import {
  freezeSupplierSourcingInputManifest,
  getGrokSupplierSourcingPrompt,
  getSupplierSourcingRunBundle,
  ingestSupplierSourcingPacket,
  ingestSupplierSourcingReview,
  runSupplierSourcingValidation,
  submitSupplierSourcingRun,
} from "@/lib/supplier-sourcing-run";

function actor(overrides: Partial<Actor> & Pick<Actor, "id" | "role">): Actor {
  return {
    email: `${overrides.id}@delegation.cloud`,
    name: overrides.id,
    organizationId: overrides.organizationId ?? "org-northline",
    operatorId: overrides.operatorId ?? null,
    source: "supabase",
    ...overrides,
  };
}

const owner = actor({ id: "owner-1", role: "client_admin" });
const member = actor({ id: "member-1", role: "client_member" });
const operator = actor({
  id: "operator-1",
  role: "operator",
  organizationId: null,
  operatorId: "op-1",
});
const manager = actor({ id: "manager-1", role: "ops_manager", organizationId: null });
const demoManager = actor({ id: "demo-manager", role: "ops_manager", organizationId: null, source: "demo" });
const demoOwner = actor({ id: "demo-owner", role: "client_admin", source: "demo" });

const freezeInput = {
  objective: "Find a bounded supplier shortlist.",
  market: "US",
  candidates: [{ name: "Example Supplier" }],
};

describe("supplier-sourcing persist write RBAC gates", () => {
  beforeEach(() => {
    supabaseServer.mockReset();
    supabaseServer.mockRejectedValue(new Error("clients must not open Supabase"));
  });

  it("does not open persistence when leftover clients try to freeze, ingest, validate, or submit", async () => {
    await expect(freezeSupplierSourcingInputManifest(owner, "run-1", freezeInput)).rejects.toBeInstanceOf(AuthzError);
    await expect(freezeSupplierSourcingInputManifest(member, "run-1", freezeInput)).rejects.toBeInstanceOf(AuthzError);
    await expect(ingestSupplierSourcingPacket(owner, "run-1", { raw: "{}" })).rejects.toBeInstanceOf(AuthzError);
    await expect(ingestSupplierSourcingReview(member, "run-1", { raw: "{}" })).rejects.toBeInstanceOf(AuthzError);
    await expect(runSupplierSourcingValidation(owner, "run-1")).rejects.toBeInstanceOf(AuthzError);
    await expect(submitSupplierSourcingRun(member, "run-1")).rejects.toBeInstanceOf(AuthzError);
    await expect(getGrokSupplierSourcingPrompt(owner, "run-1")).rejects.toBeInstanceOf(AuthzError);
    expect(supabaseServer).not.toHaveBeenCalled();
  });

  it("does not let leftover operators freeze, ingest, validate, or submit", async () => {
    await expect(freezeSupplierSourcingInputManifest(operator, "run-1", freezeInput)).rejects.toBeInstanceOf(AuthzError);
    await expect(ingestSupplierSourcingPacket(operator, "run-1", { raw: "{}" })).rejects.toBeInstanceOf(AuthzError);
    await expect(ingestSupplierSourcingReview(operator, "run-1", { raw: "{}" })).rejects.toBeInstanceOf(AuthzError);
    await expect(runSupplierSourcingValidation(operator, "run-1")).rejects.toBeInstanceOf(AuthzError);
    await expect(submitSupplierSourcingRun(operator, "run-1")).rejects.toBeInstanceOf(AuthzError);
    await expect(getGrokSupplierSourcingPrompt(operator, "run-1")).rejects.toBeInstanceOf(AuthzError);
    expect(supabaseServer).not.toHaveBeenCalled();
  });

  it("does not open persistence when leftover demo managers try to freeze", async () => {
    await expect(freezeSupplierSourcingInputManifest(demoManager, "run-1", freezeInput)).rejects.toBeInstanceOf(
      DomainError,
    );
    await expect(freezeSupplierSourcingInputManifest(demoManager, "run-1", freezeInput)).rejects.toThrow(
      /persistent Supabase workspace/,
    );
    expect(supabaseServer).not.toHaveBeenCalled();
  });

  it("lets leftover managers past the write role gate, then fails closed without a Supabase client", async () => {
    supabaseServer.mockReset();
    supabaseServer.mockResolvedValue(null);
    await expect(freezeSupplierSourcingInputManifest(manager, "run-1", freezeInput)).rejects.toThrow(
      /requires Supabase/,
    );
    expect(supabaseServer).toHaveBeenCalled();
  });
});

describe("supplier-sourcing persist read demo gate", () => {
  beforeEach(() => {
    supabaseServer.mockReset();
    supabaseServer.mockRejectedValue(new Error("demo must not open Supabase"));
  });

  it("does not load a leftover demo bundle without opening persistence", async () => {
    await expect(getSupplierSourcingRunBundle(demoOwner, "run-1")).rejects.toBeInstanceOf(DomainError);
    await expect(getSupplierSourcingRunBundle(demoManager, "run-1")).rejects.toThrow(/persistent Supabase workspace/);
    expect(supabaseServer).not.toHaveBeenCalled();
  });
});
