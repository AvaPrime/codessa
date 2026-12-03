/**
 * G-001 regression: canonical governed transition boundary.
 * Tests A–E. Does not implement E-007 / MCGL / authorization issuance.
 */
import { CodesssaKernel } from "../core/codessa-kernel";
import {
  admitToStore,
  clearAdmissionDecisions,
  issueGovernedTransitionPermitForTests,
} from "../memory/admission";
import { MemoryManager } from "../memory/memory-manager";
import { clearSlice, runSlice } from "../runtime/execution-slice";

async function testA_canonicalPathTransitions(): Promise<boolean> {
  clearSlice();
  clearAdmissionDecisions();
  const store = new MemoryManager();
  await store.initialize();
  const result = await runSlice(
    {
      request: {
        request_id: "g001-a",
        text: "deploy",
        context_ids: ["spec"],
        allowed_actions: ["repository_read"],
      },
      model: async () => "Deployment succeeded.",
      observation: { observation_id: "OBS-G001-A", source: "deployment-monitor", content: "HTTP 200 G001-A" },
      governance: { decision_id: "DEC-G001-A", outcome: "PROMOTE" },
    },
    store,
  );
  const found = await store.search("HTTP 200 G001-A");
  const promoted = found.filter((e) => e.type === "promoted_memory" && e.metadata?.promotion_decision_id === "DEC-G001-A");
  return result.promoted === true && promoted.length === 1;
}

async function testB_alternateAdmitWithoutPermit(): Promise<boolean> {
  const store = new MemoryManager();
  await store.initialize();
  const forged = { __brand: "GovernedTransitionPermit" as const };
  const without = await admitToStore(store, {
    candidate: {
      candidate_id: "CAND-G001-B1",
      content: "should not land without permit",
      observation_refs: ["OBS-B1"],
      source_refs: ["deployment-monitor"],
    },
    outcome: { decision_id: "DEC-G001-B1", candidate_id: "CAND-G001-B1", outcome: "PROMOTE" },
  });
  const withForged = await admitToStore(
    store,
    {
      candidate: {
        candidate_id: "CAND-G001-B2",
        content: "should not land with forged permit",
        observation_refs: ["OBS-B2"],
        source_refs: ["deployment-monitor"],
      },
      outcome: { decision_id: "DEC-G001-B2", candidate_id: "CAND-G001-B2", outcome: "PROMOTE" },
    },
    forged as ReturnType<typeof issueGovernedTransitionPermitForTests>,
  );
  const found = await store.search("should not land");
  return (
    without.promoted === false &&
    without.reason === "canonical governed transition permit required" &&
    withForged.promoted === false &&
    found.length === 0
  );
}

async function testC_executeTaskCannotTransition(): Promise<boolean> {
  const kernel = new CodesssaKernel();
  await kernel.initialize();
  await (kernel as unknown as { executeTask(task: unknown): Promise<unknown> }).executeTask({
    id: "g001-c",
    type: "reasoning",
    content: "deploy",
    agent: "Ava Prime",
    metadata: {
      storeInMemory: true,
      candidate: {
        candidate_id: "CAND-G001-C",
        content: "executeTask must not promote this",
        observation_refs: ["OBS-C"],
        source_refs: ["deployment-monitor"],
      },
      outcome: { decision_id: "DEC-G001-C", candidate_id: "CAND-G001-C", outcome: "PROMOTE" },
    },
  });
  const found = await kernel.queryMemory("executeTask must not promote this");
  const ok = found.length === 0;
  await kernel.shutdown();
  return ok;
}

async function testD_storeMemoryCannotTransition(): Promise<boolean> {
  const kernel = new CodesssaKernel();
  await kernel.initialize();
  await kernel.storeMemory({
    candidate: {
      candidate_id: "CAND-G001-D",
      content: "storeMemory must not promote this",
      observation_refs: ["OBS-D"],
      source_refs: ["deployment-monitor"],
    },
    outcome: { decision_id: "DEC-G001-D", candidate_id: "CAND-G001-D", outcome: "PROMOTE" },
  });
  const found = await kernel.queryMemory("storeMemory must not promote this");
  const ok = found.length === 0;
  await kernel.shutdown();
  return ok;
}

async function testE_sliceRegressionIntact(): Promise<boolean> {
  clearSlice();
  clearAdmissionDecisions();
  const store = new MemoryManager();
  await store.initialize();
  const request = {
    request_id: "g001-e",
    text: "deploy the service",
    context_ids: ["readme", "spec"],
    allowed_actions: ["repository_read"],
  };
  const model = async () => "Deployment succeeded.";
  const ungrounded = await runSlice({ request, model }, store);
  const promoted = await runSlice(
    {
      request,
      model,
      observation: { observation_id: "OBS-E", source: "deployment-monitor", content: "HTTP 200 E" },
      governance: { decision_id: "DEC-E", outcome: "PROMOTE" },
    },
    store,
  );
  const memorySuccess = await store.search("Deployment succeeded");
  const memoryObs = await store.search("HTTP 200 E");
  return (
    ungrounded.promoted === false &&
    memorySuccess.length === 0 &&
    promoted.promoted === true &&
    memoryObs.some((e) => e.metadata?.promotion_decision_id === "DEC-E")
  );
}

async function main(): Promise<void> {
  const report = {
    A_canonical_path_transitions: await testA_canonicalPathTransitions(),
    B_alternate_production_path_cannot_transition: await testB_alternateAdmitWithoutPermit(),
    C_executeTask_cannot_independently_transition: await testC_executeTaskCannotTransition(),
    D_storeMemory_cannot_independently_transition: await testD_storeMemoryCannotTransition(),
    E_existing_slice_behavior_intact: await testE_sliceRegressionIntact(),
  };
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  if (Object.values(report).some((ok) => !ok)) process.exitCode = 1;
}

main();
