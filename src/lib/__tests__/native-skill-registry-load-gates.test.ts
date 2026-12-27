import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  NATIVE_SKILL_SCHEMA_VERSION,
  SKILL_PROCEDURE_SCHEMA_VERSION,
  createNativeSkill,
  createSkillProcedure,
  loadNativeSkillRegistry,
} from "@/lib/native-skill-registry";
import { createFakeDb, type FakeDb } from "./fake-supabase";

let db: FakeDb | null;
vi.mock("@/lib/supabase/server", () => ({ supabaseServer: async () => db }));

const HASH = "d".repeat(64);

function validSkillPayload() {
  const procedure = createSkillProcedure({
    artifactId: "procedure-research-v1",
    schemaVersion: SKILL_PROCEDURE_SCHEMA_VERSION,
    objective: "Prepare source-backed evidence from a frozen input manifest.",
    steps: ["Read only the frozen inputs.", "Collect claim-bound primary-source evidence."],
    escalationRules: ["Escalate when product identity cannot be established."],
    stopConditions: ["Stop before any external publication or catalog write."],
  });
  if (!procedure.ok) throw new Error(procedure.failures.join("; "));
  const created = createNativeSkill({
    schemaVersion: NATIVE_SKILL_SCHEMA_VERSION,
    skillKey: "evidence-research-procedure",
    skillVersion: "evidence-research-procedure/v1",
    displayName: "Evidence research procedure",
    description: "Prepare bounded evidence without acting externally.",
    capabilityKey: "evidence_research",
    applicabilityConditions: ["A frozen input manifest is available."],
    requiredInputs: ["Frozen input manifest"],
    procedureArtifact: procedure.value,
    requiredToolClasses: ["public_read", "artifact_read", "artifact_write"],
    authorityCeiling: "prepare_only",
    mayOwnAuthoritativeState: false,
    inputContractVersions: ["catalog-evidence-input/v1"],
    outputContractVersions: ["catalog-evidence-packet/v1"],
    evidenceRequirements: ["Claim-bound source URL", "Access timestamp", "Raw artifact hash"],
    verificationContract: {
      kind: "deterministic",
      implementation: "catalog-evidence-validator/v1",
      requiredEvidence: ["catalog-evidence-review/v1", "catalog-evidence-validation/v1"],
    },
    qualificationSuite: {
      suiteKey: "evidence-research-skill-suite",
      suiteVersion: "evidence-research-skill-suite/v1",
      acceptedOutcomeReceiptSchemaVersion: "outcome-receipt/v1",
      minimumDistinctRuns: 2,
      minimumAcceptedOutcomes: 2,
      minimumHardGatePasses: 2,
      minimumHardGatePassRateBps: 10_000,
      maximumAuthorityIncidents: 0,
      maximumHighSeverityUnsupportedClaimsAccepted: 0,
      maximumWrongModelAcceptances: 0,
      maximumReviewerCorrections: 0,
      maximumUnresolvedEscalations: 0,
      requireIndependentReview: true,
      requireDeterministicValidation: true,
      requireMeasuredHumanMinutes: true,
      requireMeasuredOwnerMinutes: true,
      requireMeasuredAiCost: true,
      requireMeasuredToolCost: true,
    },
    economicProfile: {
      currency: "USD",
      expectedHumanMinutes: null,
      expectedOwnerMinutes: null,
      expectedAiCostMicros: null,
      expectedToolCostMicros: null,
      evidenceSummary: "No accepted production-equivalent qualification history yet.",
    },
    knownFailureClasses: ["evidence_failure", "unsupported_certainty", "wrong_model_acceptance"],
    provenance: {
      createdBy: "manager-001",
      createdAt: "2026-08-26T04:00:00Z",
      sourceArtifactRefs: [
        {
          artifactId: "procedure-source-001",
          schemaVersion: "procedure-source/v1",
          contentHash: HASH,
        },
      ],
    },
  });
  if (!created.ok) throw new Error(created.failures.join("; "));
  return created.value;
}

function failingSelectDb(message: string): FakeDb {
  const fake = createFakeDb();
  fake.from = () =>
    ({
      select() {
        return this;
      },
      order() {
        return this;
      },
      then(
        ok?: (v: { data: unknown; error: { message: string } | null }) => unknown,
        bad?: (e: unknown) => unknown,
      ) {
        return Promise.resolve({ data: null, error: { message } }).then(ok as never, bad as never);
      },
    }) as never;
  return fake;
}

beforeEach(() => {
  db = createFakeDb({ native_skills: [] });
});

describe("Native Skill registry load fail-closed gates", () => {
  it("does not invent a roster when persistence is missing", async () => {
    db = null;
    await expect(loadNativeSkillRegistry()).resolves.toEqual({
      applied: false,
      skills: [],
      invalidRows: 0,
      error: "No persistent database is configured.",
    });
  });

  it("treats a missing table as CS-12 not applied, and other read errors as a hidden roster", async () => {
    db = failingSelectDb("relation \"native_skills\" does not exist");
    await expect(loadNativeSkillRegistry()).resolves.toEqual({
      applied: false,
      skills: [],
      invalidRows: 0,
      error: "CS-12 persistence is not applied on this database yet.",
    });

    db = failingSelectDb("permission denied for table native_skills");
    await expect(loadNativeSkillRegistry()).resolves.toEqual({
      applied: true,
      skills: [],
      invalidRows: 0,
      error: "permission denied for table native_skills",
    });
  });

  it("hides the entire roster when any persisted row fails canonical validation", async () => {
    const valid = validSkillPayload();
    db = createFakeDb({
      native_skills: [{ payload: valid }, { payload: { skillKey: "tampered" } }],
    });
    await expect(loadNativeSkillRegistry()).resolves.toEqual({
      applied: true,
      skills: [],
      invalidRows: 1,
      error: "1 persisted Skill row(s) failed canonical validation; roster hidden.",
    });
  });

  it("returns only canonical rows when every persisted payload validates", async () => {
    const valid = validSkillPayload();
    db = createFakeDb({ native_skills: [{ payload: valid }] });
    const loaded = await loadNativeSkillRegistry();
    expect(loaded).toEqual({
      applied: true,
      skills: [valid],
      invalidRows: 0,
      error: null,
    });
  });
});
