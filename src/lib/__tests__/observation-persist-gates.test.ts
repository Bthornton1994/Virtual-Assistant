import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import { DomainError } from "@/lib/domain";
import type { Actor } from "@/lib/domain";
import { persistObservationArtifact } from "@/lib/execution-context-enforcement";
import { sha256Hex } from "@/lib/catalog-evidence-hash";
import {
  emptyObservationTrace,
  hashToolInvocationTrace,
  TOOL_INVOCATION_TRACE_SCHEMA_VERSION,
  type ToolInvocationTrace,
} from "@/lib/tool-invocation-trace";
import { createFakeDb, type FakeDb } from "./fake-supabase";

function client(db: FakeDb): SupabaseClient {
  return db as unknown as SupabaseClient;
}

const ORG = "11111111-1111-4111-8111-111111111111";
const RUN_ID = "22222222-2222-4222-8222-222222222222";
const ASSIGNMENT_A = "assignment-prepare-1";
const ASSIGNMENT_B = "assignment-prepare-2";
const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);

const actor: Actor = {
  id: "usr_operator",
  email: "op@example.com",
  name: "Operator",
  role: "operator",
  organizationId: ORG,
  operatorId: "op_maya",
  source: "supabase",
};

const run = { id: RUN_ID, organization_id: ORG };

function trace(assignmentId: string, envelopeHash = HASH_A): ToolInvocationTrace {
  return emptyObservationTrace({
    productionClass: "operator_submitted",
    assignmentId,
    envelopeHash,
    contextHash: HASH_A,
  });
}

describe("persistObservationArtifact insert-only identity", () => {
  it("inserts the first observation for an assignment and returns its content hash", async () => {
    const db = createFakeDb({ evidence_artifacts: [] });
    const first = trace(ASSIGNMENT_A);
    const result = await persistObservationArtifact(client(db), actor, run, first);

    expect(result.contentHash).toBe(hashToolInvocationTrace(first));
    expect(result.pointers.assignmentId).toBe(ASSIGNMENT_A);
    expect(result.pointers.traceContentHash).toBe(result.contentHash);
    expect(db.inserts).toHaveLength(1);
    expect(db.inserts[0]?.table).toBe("evidence_artifacts");
    expect(db.inserts[0]?.rows[0]).toEqual(
      expect.objectContaining({
        organization_id: ORG,
        run_id: RUN_ID,
        kind: "observation",
        content_hash: result.contentHash,
        created_by: actor.id,
        payload: first,
      }),
    );
  });

  it("is idempotent for the same frozen assignment hash and does not insert a second row", async () => {
    const db = createFakeDb({ evidence_artifacts: [] });
    const first = trace(ASSIGNMENT_A);
    const once = await persistObservationArtifact(client(db), actor, run, first);
    const twice = await persistObservationArtifact(client(db), actor, run, first);

    expect(twice.artifactId).toBe(once.artifactId);
    expect(twice.contentHash).toBe(once.contentHash);
    expect(db.inserts).toHaveLength(1);
    expect(db.tables.evidence_artifacts).toHaveLength(1);
  });

  it("refuses a second observation for the same assignment when the content hash drifted", async () => {
    const db = createFakeDb({ evidence_artifacts: [] });
    await persistObservationArtifact(client(db), actor, run, trace(ASSIGNMENT_A, HASH_A));

    await expect(persistObservationArtifact(client(db), actor, run, trace(ASSIGNMENT_A, HASH_B))).rejects.toThrow(DomainError);
    await expect(persistObservationArtifact(client(db), actor, run, trace(ASSIGNMENT_A, HASH_B))).rejects.toThrow(
      /second observation for this frozen assignment identity would insert/,
    );
    expect(db.inserts).toHaveLength(1);
    expect(db.tables.evidence_artifacts).toHaveLength(1);
  });

  it("refuses a stored observation whose payload hash no longer matches the frozen content hash", async () => {
    const first = trace(ASSIGNMENT_A);
    const contentHash = hashToolInvocationTrace(first);
    const db = createFakeDb({
      evidence_artifacts: [
        {
          id: "art-existing",
          run_id: RUN_ID,
          kind: "observation",
          content_hash: contentHash,
          payload: { ...first, envelopeHash: HASH_B },
        },
      ],
    });

    await expect(persistObservationArtifact(client(db), actor, run, first)).rejects.toThrow(
      /second observation for this frozen assignment identity would insert/,
    );
    expect(db.inserts).toEqual([]);
    expect(sha256Hex({ ...first, envelopeHash: HASH_B })).not.toBe(contentHash);
  });

  it("treats a different assignment identity as a new insert-only row", async () => {
    const db = createFakeDb({ evidence_artifacts: [] });
    const a = await persistObservationArtifact(client(db), actor, run, trace(ASSIGNMENT_A));
    const b = await persistObservationArtifact(client(db), actor, run, trace(ASSIGNMENT_B));

    expect(b.artifactId).not.toBe(a.artifactId);
    expect(db.inserts).toHaveLength(2);
    expect(db.tables.evidence_artifacts).toHaveLength(2);
  });

  it("ignores a stored observation whose schema version is not the current trace contract", async () => {
    const db = createFakeDb({
      evidence_artifacts: [
        {
          id: "art-old-schema",
          run_id: RUN_ID,
          kind: "observation",
          content_hash: "c".repeat(64),
          payload: {
            schemaVersion: "tool-invocation-trace/v0",
            assignmentId: ASSIGNMENT_A,
          },
        },
      ],
    });
    const first = trace(ASSIGNMENT_A);
    const result = await persistObservationArtifact(client(db), actor, run, first);

    expect(result.artifactId).not.toBe("art-old-schema");
    expect(result.pointers.assignmentId).toBe(ASSIGNMENT_A);
    expect(db.tables.evidence_artifacts).toHaveLength(2);
    expect(first.schemaVersion).toBe(TOOL_INVOCATION_TRACE_SCHEMA_VERSION);
  });
});
