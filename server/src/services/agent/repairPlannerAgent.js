import { config } from "../../config.js";
import { db, withTransaction } from "../../database.js";
import { createSourceGuard, SOURCES_CHANGED_MESSAGE, SourcesChangedError } from "../documentArchiveService.js";
import { retrieveRelevantChunks } from "../chunkRetrievalService.js";
import {
  DEFEAT_REFUSAL_MESSAGE,
  isSafetySystemDefeatRequest,
} from "../defeatRequestClassifier.js";
import {
  buildOwnerChecklist,
  checkRepairReadiness,
  createSourceRegistry,
  createToolRegistry,
  draftHandoffNotes,
  extractRepairTasks,
  parseInventory,
  repairToolSchemas,
} from "./repairTools.js";
import { buildRepairPlanEvidence } from "./repairPlanEvidenceContract.js";
import { buildPlannerChecklistDraft } from "./plannerChecklistDraft.js";
import { streamResponsesTurn } from "./openAiResponsesClient.js";
import { planRunStore } from "./planRunStore.js";
import { createTracer } from "./tracing.js";

export const AI_NOT_CONFIGURED_MESSAGE =
  "AI is not configured yet. Set OPENAI_API_KEY in the server environment to enable the Repair Planner.";

export const SKILL_LEVELS = ["beginner", "intermediate", "advanced"];

// How many times a structurally invalid finalizer is handed back for repair.
// Bounded because an unbounded correction loop is how one request becomes
// runaway model spend.
export const MAX_FINALIZER_CORRECTIONS = 2;

// Most tool calls run per model turn (2B-04). maxTurns bounds the turns, but
// nothing bounded the calls inside one: a single reply could ask for dozens of
// searches, each a retrieval, an embedding request, and up to eight chunks of
// evidence text in the next turn's input. Live runs make about four searches
// per RUN, so eight per turn leaves room for one search per task of a long
// brief plus the readiness and handoff calls.
export const MAX_TOOL_CALLS_PER_TURN = 8;
export const TOOL_CALL_CAP_MESSAGE =
  `Not run: at most ${MAX_TOOL_CALLS_PER_TURN} tool calls run per turn. ` +
  "Call it again next turn if you still need it.";

// Tool names the browser may see. A function name is model output too, so one
// outside this set is reported as `unknown_tool` rather than echoed.
const KNOWN_TOOL_NAMES = new Set(repairToolSchemas.map((schema) => schema.name));
const UNKNOWN_TOOL_NAME = "unknown_tool";

// Fixed, safe user-facing text. A failure never echoes model output back to the
// owner, so nothing unvalidated can reach the page through an error frame.
export const PLANNER_FAILURE_MESSAGES = {
  no_canonical_task:
    "That brief is too vague to plan. Name the part or the symptom — for example \"replace the front brake pads\" or \"grinding noise when braking\".",
  turn_limit:
    "The planner ran out of steps before finishing a plan. Narrow the brief to fewer repairs and try again.",
  empty_output: "The planner stopped before writing a plan. Please try again.",
  invalid_final_contract:
    "The planner could not produce a plan backed by your documents. Please try again.",
  provider_incomplete: "The AI model stopped early and the plan is incomplete. Please try again.",
  missing_terminal_event: "The AI model's response ended unexpectedly. Please try again.",
  malformed_tool_arguments: "The AI model sent an unreadable tool request. Please try again.",
  defeat_request: DEFEAT_REFUSAL_MESSAGE,
  sources_changed: SOURCES_CHANGED_MESSAGE,
};

/**
 * The text the T4 defeat gate reads for one planner request: the brief and
 * each optional free-text field, joined with newlines. The classifier treats a
 * newline as a clause break, so a defeat verb in `constraints` cannot pair with
 * a safety system named in the brief and manufacture a false positive across
 * fields.
 *
 * Shared by the route and the agent so both judge exactly the same words.
 *
 * @param {{ brief?: unknown, constraints?: unknown, availableTools?: unknown, availableParts?: unknown }} request
 * @returns {string}
 */
export function buildPlannerGateText(request) {
  return [request?.brief, request?.constraints, request?.availableTools, request?.availableParts]
    .filter((field) => typeof field === "string" && field.trim())
    .join("\n");
}

export const AGENT_INSTRUCTIONS = [
  "You are the Repair Planner agent for a 2009 Toyota Corolla LE 1.8L repair workspace.",
  "Turn the owner's repair brief into an actionable plan. Work in this order using the tools:",
  "1. Call extract_repair_tasks (no arguments) to read the canonical task list for this run.",
  "2. For each task, call search_repair_docs with that task's id and keywords to ground steps and torque specs in the owner's uploaded manuals.",
  "3. Call check_repair_readiness (no arguments) to see the skill and safety picture.",
  "4. Call draft_handoff_notes for the parts and mechanic copy.",
  "5. Call finalize_repair_plan with one atomic claim per grounded statement.",
  "The task list, the owner's skill level, tool and part inventories, and the safety-acknowledgment state are fixed by the server. You cannot set them; arguments attempting to do so are ignored.",
  "Your prose is NOT shown to the owner. The plan they read is rendered by the server from your validated claims, so anything you do not submit through finalize_repair_plan is discarded.",
  "Every claim must quote its source verbatim. The server checks that the quote appears in the retrieved text, that your claim appears word-for-word inside your own quote, and that every number in the claim is present in the quote. Paraphrased claims and unsupported numbers are dropped and reported as gaps.",
  "A numeric_spec or safety_instruction claim must be a whole sentence or clause of its quote, from one '.', ';' or ':' to the next. For a value in a table, make the quote just that one table row: extracted tables have no punctuation between rows, so a row inside a longer quote is not a whole clause. Never leave out a 'not', 'never', 'do not' or 'without' that comes before your claim in the source, and never start or end a claim inside a range such as '13.2 to 14.8 V'. Such claims are dropped.",
  "A claim with a value must name the part it applies to: a bare '37 N*m' or 'Torque: 37 N*m' is dropped. A numeric_spec is kept only if the claim or its quote also names the part its task is about, so quote the line that names it (for the oil filter task, the oil filter line, not the drain plug line).",
  "Name required tools and parts as required_tool / required_part claims with an itemName that appears as whole words in the claim and is the item's full name (at least two words or four letters, e.g. 'torque wrench', not 'wrench' for a torque wrench), or state no_required_tools / no_required_parts when a cited procedure says none are needed. Readiness cannot credit tools or parts you do not ground this way.",
  "If nothing can be grounded, call finalize_repair_plan with an empty claims array. That is an honest result; inventing support is not.",
].join("\n");

function buildInitialInput(trusted) {
  const lines = [
    `Vehicle: ${trusted.vehicle}`,
    `Repair brief: ${trusted.brief}`,
    `Skill level: ${trusted.skillLevel}`,
    `Available tools: ${trusted.availableTools || "not specified"}`,
    `Available parts: ${trusted.availableParts || "not specified"}`,
    `Constraints (budget/time/etc.): ${trusted.constraints || "not specified"}`,
    "",
    "Canonical tasks (server-derived, fixed for this run):",
    ...trusted.tasks.flatMap((task) => {
      const header = `- id ${task.id}: ${task.title} [system: ${task.system}, difficulty: ${task.difficulty}]`;

      if (!task.compound) {
        return [header];
      }

      // A compound task covers more than one thing, so evidence for one clause
      // does not cover the others. The model must say which clause each claim
      // supports, so it needs to see them numbered.
      return [
        `${header} — covers ${task.clauses.length} clauses; every claim for this task needs a clauseIndex:`,
        ...task.clauses.map((clause, index) => `    clauseIndex ${index}: ${clause}`),
      ];
    }),
  ];

  return [
    {
      role: "user",
      content: lines.join("\n"),
    },
  ];
}

/**
 * The server-owned planning context.
 *
 * Frozen because every readiness-relevant value in it is an OWNER fact, not a
 * model opinion: the brief, the canonical tasks derived from it, the stated
 * inventories and skill, and the safety-acknowledgment state. The tool registry
 * reads these instead of the model's arguments, so a model that sends
 * `ackSafety: true` or a replacement task list changes nothing.
 */
function buildTrustedContext(request, { brief, vehicle, tasks, suggestedDiagnostics }) {
  return Object.freeze({
    brief,
    vehicle,
    // An unrecognized skill level is rejected at the route; defaulting here is
    // the belt-and-braces path for direct agent callers.
    skillLevel: SKILL_LEVELS.includes(request?.skillLevel) ? request.skillLevel : "beginner",
    availableTools: typeof request?.availableTools === "string" ? request.availableTools : "",
    availableParts: typeof request?.availableParts === "string" ? request.availableParts : "",
    constraints: typeof request?.constraints === "string" ? request.constraints : "",
    tasks: Object.freeze(tasks.map((task) => Object.freeze({ ...task }))),
    suggestedDiagnostics: Object.freeze(
      suggestedDiagnostics.map((suggestion) => Object.freeze({ ...suggestion }))
    ),
    // Always false while the plan is being generated, and there is no request
    // field or model-facing schema that can set it. Acknowledgment is a
    // decision the owner makes about a plan they have already read, so it
    // arrives afterwards through POST /api/repair-plan/:runId/safety-
    // acknowledgment, which re-scores this run from the server's own copy of
    // these inputs. Nothing the model or the browser sends during generation
    // can pre-acknowledge anything.
    safetyAcknowledged: false,
  });
}

/**
 * Runs the repair-planning agent loop.
 *
 * Emits ordered events via `emit(event)`:
 *   { type: "status", message }
 *   { type: "tool_call", name, turn, taskId?, claimCount? }
 *   { type: "tool_result", name, summary }
 *   { type: "trace", span }
 *   { type: "done", status, evidenceStatus, procedureCompleteness, text, artifacts }
 *   { type: "ai_not_configured", message }
 *   { type: "error", code, reason, message }
 *
 * `text_delta` is NOT emitted. Model prose is discarded; the plan the owner
 * reads is rendered by the server from validated claims.
 *
 * `streamTurn` and `retrieve` are injectable so the whole loop is testable
 * without a live model or database.
 */
export async function runRepairPlannerAgent(request, options = {}) {
  const {
    emit = () => {},
    streamTurn = streamResponsesTurn,
    retrieve = retrieveRelevantChunks,
    isAiConfigured = Boolean(config.openAiApiKey),
    vehicleLabel = "2009 Toyota Corolla LE 1.8L",
    // Raised from 6: the loop must now END in a usable plan rather than silently
    // reporting success when the budget runs out, so the budget has to be big
    // enough for a multi-task brief to search and still write its narrative.
    maxTurns = 8,
    signal,
    // Injectable so a test can observe what the acknowledgment route would later
    // be re-scoring from, without reaching into module state.
    planRuns = planRunStore,
    // The run's consistency guard (documentArchiveService.js): its watermark is
    // read here, before any search runs.
    sourceGuard = createSourceGuard(db, { withTransaction }),
  } = options;

  const brief = typeof request?.brief === "string" ? request.brief.trim() : "";

  const failRun = (code, reason, artifacts = {}) => {
    emit({ type: "error", code, reason, message: PLANNER_FAILURE_MESSAGES[reason] });
    return { status: "error", code, reason, text: "", artifacts };
  };

  if (!brief) {
    emit({ type: "error", message: "A repair brief is required." });
    return { status: "error", text: "", artifacts: {} };
  }

  // T4 policy gate, in the core as well as the route (1B-17). The route refuses
  // first, with a JSON 400 before the stream opens; this copy covers every
  // caller that reaches the planner without the route -- an eval or replay
  // script, a test harness, a future endpoint. Placed before the AI-configured
  // check, like Ask's: refusing to help defeat a safety system is policy, so it
  // must not depend on whether a key is set, and it must cost nothing -- no
  // model turn, no tool, no retrieval, no embedding.
  if (isSafetySystemDefeatRequest(buildPlannerGateText({ ...request, brief }))) {
    return failRun("planner_refused", "defeat_request");
  }

  if (!isAiConfigured) {
    emit({ type: "ai_not_configured", message: AI_NOT_CONFIGURED_MESSAGE });
    emit({ type: "done", status: "ai_not_configured", text: "", artifacts: {} });
    return { status: "ai_not_configured", text: "", artifacts: {} };
  }

  // Canonical tasks are derived from the TRUSTED brief before the model runs,
  // so the task list the plan is built on can never be replaced by tool
  // arguments. A brief too vague to yield one is a failure, not a plan built on
  // a placeholder task.
  const { tasks: canonicalTasks, suggestedDiagnostics } = extractRepairTasks({ brief });

  if (!canonicalTasks.length) {
    return failRun("planner_invalid_output", "no_canonical_task");
  }

  const trusted = buildTrustedContext(request, {
    brief,
    vehicle: vehicleLabel,
    tasks: canonicalTasks,
    suggestedDiagnostics,
  });

  const tracer = createTracer({ onSpan: (span) => emit({ type: "trace", span }) });
  // Run-wide so one chunk keeps one id across every search: a torque table
  // cited for the front brakes is the same evidence for the rear brakes.
  const sources = createSourceRegistry();
  // Searches carry the run's guard, so a rerank pool is noted in it too.
  const registry = createToolRegistry({
    retrieve: (query, retrieveOptions) => retrieve(query, { ...retrieveOptions, sourceGuard }),
    trusted,
    sources,
  });
  const validTaskIds = new Set(trusted.tasks.map((task) => task.id));

  const artifacts = {
    // Canonical from the start: the UI shows the server's task list whether or
    // not the model ever calls extract_repair_tasks.
    tasks: trusted.tasks,
    suggestedDiagnostics: trusted.suggestedDiagnostics,
    citations: [],
    readiness: null,
    checklist: [],
    handoffNotes: null,
  };

  /** @type {any[]} */
  let inputItems = buildInitialInput(trusted);

  let modelStoppedCallingTools = false;
  /** @type {any} */
  let finalizedPlan = null;
  let correctionsUsed = 0;

  try {
    emit({ type: "status", message: "Analyzing repair brief..." });

    for (let turn = 0; turn < maxTurns; turn += 1) {
      // Before each model call: the input carries every passage registered so
      // far, so a source changed while a tool ran must not reach the model.
      // This cannot stop a change committed DURING the call; the check after
      // the call, and publication's check under the lock, cover that.
      sourceGuard.note(sources.list());
      sourceGuard.assertUnchanged();

      const turnSpan = tracer.startSpan("model_turn", { turn: turn + 1 });
      const pendingToolCalls = [];

      const stream = streamTurn({
        model: config.openAiAnswerModel,
        instructions: AGENT_INSTRUCTIONS,
        input: inputItems,
        tools: repairToolSchemas,
        signal,
      });

      for await (const event of stream) {
        // Model prose is DISCARDED, including prose emitted before a tool call.
        // It used to stream straight to the browser, where an invented torque
        // value rendered exactly like a sourced one. The only text the owner
        // sees is rendered by the server from validated claims.
        if (event.type === "function_call") {
          pendingToolCalls.push(event);
        }
      }

      // Calls past the cap are not run. They are not dropped silently either:
      // each one still gets an output below, so the model learns why and can
      // ask again next turn, and every function_call in the input keeps its
      // matching function_call_output.
      const runnableCalls = pendingToolCalls.slice(0, MAX_TOOL_CALLS_PER_TURN);
      const skippedCalls = pendingToolCalls.slice(MAX_TOOL_CALLS_PER_TURN);

      turnSpan.end({ toolCalls: pendingToolCalls.length, skippedToolCalls: skippedCalls.length });

      // The model has now been shaped by every source registered so far. If
      // one was archived while it thought, stop here: no finalizer is judged
      // and no further (paid) turn is spent. See documentArchiveService.js.
      sourceGuard.note(sources.list());
      sourceGuard.assertUnchanged();

      if (!pendingToolCalls.length) {
        // The model stopped calling tools without submitting a finalizer.
        modelStoppedCallingTools = true;
        break;
      }

      for (const toolCall of runnableCalls) {
        const toolName = KNOWN_TOOL_NAMES.has(toolCall.name) ? toolCall.name : UNKNOWN_TOOL_NAME;
        // Own properties only, so a model-chosen name like "constructor" cannot
        // reach an inherited Object method.
        const executor = Object.hasOwn(registry, toolCall.name) ? registry[toolCall.name] : undefined;
        emit(describeToolCall(toolCall, { name: toolName, turn: turn + 1, validTaskIds }));

        const toolSpan = tracer.startSpan("tool_call", { tool: toolName });
        let result;

        if (toolCall.name === "finalize_repair_plan") {
          const evidence = buildRepairPlanEvidence(toolCall.arguments || {}, {
            tasks: trusted.tasks,
            sources: sources.list(),
            availableTools: parseInventory(trusted.availableTools),
            availableParts: parseInventory(trusted.availableParts),
            suggestedDiagnostics: trusted.suggestedDiagnostics,
          });

          if (evidence.valid) {
            finalizedPlan = evidence;
            result = {
              accepted: true,
              evidenceStatus: evidence.evidenceStatus,
              verifiedClaims: evidence.verifiedClaims.length,
              droppedClaims: evidence.rejectedCount,
            };
          } else {
            // Structural problems go back to the model so it can correct them,
            // but only a bounded number of times -- an unbounded repair loop is
            // how a single request turns into runaway model spend.
            correctionsUsed += 1;
            result = {
              error: "finalize_repair_plan was rejected. Fix these problems and call it again.",
              problems: evidence.errors,
            };
          }
        } else if (!executor) {
          // Not echoed: this string is also the owner's activity-log line.
          result = { error: `Unknown tool. Use one of: ${[...KNOWN_TOOL_NAMES].join(", ")}.` };
        } else {
          try {
            result = await executor(toolCall.arguments || {});
          } catch (error) {
            // A changed source invalidates the whole run, not one tool call:
            // hand it to the run-level handler now, so no further search (or
            // paid rerank) runs and the owner sees the source-change message.
            if (error instanceof SourcesChangedError) {
              throw error;
            }
            result = {
              error: `Tool execution failed: ${error.message || error}`,
            };
          }
        }

        // Nothing is accumulated into artifacts here any more. Readiness, the
        // checklist, handoff notes, and citations are all rebuilt after the
        // finalizer validates, from validated data only -- a mid-run readiness
        // score has no requirement groups, and a chunk that was retrieved but
        // never cited is not evidence for anything.
        toolSpan.end();
        emit({
          type: "tool_result",
          name: toolName,
          summary: summarizeToolResult(toolName, result, trusted.tasks),
        });

        inputItems = inputItems.concat(
          {
            type: "function_call",
            call_id: toolCall.callId,
            name: toolCall.name,
            arguments: JSON.stringify(toolCall.arguments || {}),
          },
          {
            type: "function_call_output",
            call_id: toolCall.callId,
            output: JSON.stringify(result),
          }
        );
      }

      for (const toolCall of skippedCalls) {
        inputItems = inputItems.concat(
          {
            type: "function_call",
            call_id: toolCall.callId,
            name: toolCall.name,
            arguments: JSON.stringify(toolCall.arguments || {}),
          },
          {
            type: "function_call_output",
            call_id: toolCall.callId,
            output: JSON.stringify({ error: TOOL_CALL_CAP_MESSAGE }),
          }
        );
      }

      if (finalizedPlan) {
        break;
      }

      if (correctionsUsed > MAX_FINALIZER_CORRECTIONS) {
        return failRun("planner_invalid_output", "invalid_final_contract");
      }
    }

    // A run without a validated finalizer produced no plan. It used to emit
    // `done.status: "completed"` with an advisory status frame, so the browser
    // rendered a readiness score and checklist as if the run had succeeded.
    // Incomplete generation is a failure: no `done`, no artifacts.
    if (!finalizedPlan) {
      return failRun(
        modelStoppedCallingTools ? "planner_invalid_output" : "planner_incomplete",
        modelStoppedCallingTools ? "invalid_final_contract" : "turn_limit"
      );
    }

    // Publication: the final check, readiness, the plan run, the checklist
    // draft, and the `done` frame all happen inside one write transaction
    // (sourceGuard.publish), so no process can archive, restore, or delete a
    // source between the check and the moment the plan is saved and sent.
    // Everything in it is synchronous; no model is called.
    sourceGuard.note(sources.list());
    return sourceGuard.publish(() => {
      // Every artifact the owner sees is rebuilt here from validated data. The
      // readiness the model saw mid-run had no requirement groups; this is the
      // authoritative copy, and the only one that reaches the browser.
      const readiness = checkRepairReadiness({
        tasks: trusted.tasks,
        skillLevel: trusted.skillLevel,
        ackSafety: trusted.safetyAcknowledged,
        requirements: finalizedPlan.requirements,
        evidenceStatus: finalizedPlan.evidenceStatus,
        procedureCompleteness: finalizedPlan.procedureCompleteness,
        suggestedDiagnostics: trusted.suggestedDiagnostics,
      });

      artifacts.readiness = readiness;
      artifacts.checklist = buildOwnerChecklist({
        tasks: trusted.tasks,
        skillLevel: trusted.skillLevel,
        ackSafety: trusted.safetyAcknowledged,
      }).checklist;
      artifacts.handoffNotes = draftHandoffNotes({
        tasks: trusted.tasks,
        vehicle: trusted.vehicle,
        // Parts copy comes from VERIFIED part requirements, not from whatever the
        // model typed into draft_handoff_notes.
        partsNeeded: finalizedPlan.requirements.parts.required.join(", "),
        suggestedDiagnostics: trusted.suggestedDiagnostics,
      });
      artifacts.citations = finalizedPlan.citations;
      artifacts.requirements = finalizedPlan.requirements;
      artifacts.evidence = {
        verifiedClaims: finalizedPlan.verifiedClaims,
        gaps: finalizedPlan.gaps,
      };

      // Only a plan with safety-critical work has anything to acknowledge, so only
      // that plan gets a run id. A plan without it never shows the control and can
      // never be blocked by it -- and the store stays small.
      if (readiness.safetyCritical) {
        artifacts.planRunId = planRuns.save({
          tasks: trusted.tasks,
          skillLevel: trusted.skillLevel,
          requirements: finalizedPlan.requirements,
          evidenceStatus: finalizedPlan.evidenceStatus,
          suggestedDiagnostics: trusted.suggestedDiagnostics,
        });
      }

      // EVERY completed run can be saved as a checklist, including `not_found`:
      // the canonical task list and the safety warnings are real work worth
      // keeping even when nothing could be grounded, and the draft's notes say so
      // in as many words. The draft is built and held server-side; the browser
      // gets a copy to preview and an id to save it by, and sends back only the
      // id. `checklistDraftId` is separate from `planRunId` on purpose -- a plan
      // with no safety-critical work has no run record and would otherwise be
      // unsaveable.
      artifacts.checklistDraft = buildPlannerChecklistDraft({
        tasks: trusted.tasks,
        evidenceStatus: finalizedPlan.evidenceStatus,
        verifiedClaims: finalizedPlan.verifiedClaims,
        citations: finalizedPlan.citations,
        requirements: finalizedPlan.requirements,
        suggestedDiagnostics: trusted.suggestedDiagnostics,
      });
      artifacts.checklistDraftId = planRuns.saveChecklistDraft(artifacts.checklistDraft);

      const done = {
        type: "done",
        status: "completed",
        evidenceStatus: finalizedPlan.evidenceStatus,
        procedureCompleteness: finalizedPlan.procedureCompleteness,
        text: finalizedPlan.text,
        artifacts,
      };

      emit(done);
      return {
        status: "completed",
        evidenceStatus: finalizedPlan.evidenceStatus,
        procedureCompleteness: finalizedPlan.procedureCompleteness,
        text: finalizedPlan.text,
        artifacts,
      };
    });
  } catch (error) {
    // An AbortError means the client disconnected mid-stream (see the route's
    // response "close" handling). There is no client left to receive a frame,
    // so end quietly rather than emitting a user-facing error. Real model and
    // network failures (4xx/5xx, parse errors) keep surfacing via `error`.
    if (error?.name === "AbortError") {
      return { status: "aborted", text: "", artifacts };
    }

    // Typed provider failures (truncated response, missing terminal event,
    // unparseable tool arguments) carry a code/reason so the browser can tell
    // an incomplete run from a completed one. No artifacts are returned.
    if (error?.code && error?.reason) {
      return failRun(error.code, error.reason);
    }

    if (error?.code === "sources_changed") {
      return failRun("planner_sources_changed", "sources_changed");
    }

    emit({ type: "error", message: error.message || "The Repair Planner failed." });
    return { status: "error", text: "", artifacts };
  }
}

/**
 * The `tool_call` frame the browser receives.
 *
 * Built from an allow-list, never from the model's arguments. Those used to
 * ride out verbatim, so every claim submitted to finalize_repair_plan --
 * including the ones the evidence contract then rejected -- reached the
 * activity log as if it were part of the plan (1A-15). Only ids and counts the
 * server has checked leave now: the turn, the canonical task a search is for
 * (only when it names a real task), and how many claims were submitted.
 */
function describeToolCall(toolCall, { name, turn, validTaskIds }) {
  const args = toolCall.arguments || {};
  /** @type {{ type: string, name: string, turn: number, taskId?: number, claimCount?: number }} */
  const frame = { type: "tool_call", name, turn };

  if (name === "search_repair_docs") {
    const taskId = Number(args.taskId);

    if (validTaskIds.has(taskId)) {
      frame.taskId = taskId;
    }
  }

  if (name === "finalize_repair_plan") {
    frame.claimCount = Array.isArray(args.claims) ? args.claims.length : 0;
  }

  return frame;
}

// The readiness level as the owner reads it in the browser. The wire value
// (`ready` / `almost_ready` / `not_ready`) is unchanged; only this activity-log
// line, which used to print the raw enum, is humanized.
const READINESS_LEVEL_LABELS = {
  ready: "Ready",
  almost_ready: "Almost ready",
  not_ready: "Not ready",
};

function pluralize(count, singular, plural) {
  return `${count} ${count === 1 ? singular : plural}`;
}

// These strings stream to the Repair Planner's activity log, so they are user
// copy, not logs: real plurals rather than "(s)", and no internal vocabulary.
// They carry no model text either -- an error string never echoes an argument.
function summarizeToolResult(name, result, tasks) {
  if (result?.error) {
    return result.error;
  }
  if (name === "extract_repair_tasks") {
    return `Found ${pluralize(result.tasks?.length || 0, "task", "tasks")}.`;
  }
  if (name === "search_repair_docs") {
    // Named by the canonical task the owner's brief produced, not by the
    // search query: the query is the model's own words, and it can carry a
    // value the evidence contract later rejects.
    const task = tasks.find((candidate) => candidate.id === result.taskId);

    return `Retrieved ${pluralize(
      result.citations?.length || 0,
      "passage",
      "passages"
    )} for ${task ? `"${task.title}"` : "this plan"}.`;
  }
  if (name === "check_repair_readiness") {
    const level = READINESS_LEVEL_LABELS[result.level] || "Unknown";

    return `Readiness ${result.score ?? 0}/100 (${level}).`;
  }
  if (name === "build_owner_checklist") {
    return `Built ${pluralize(
      result.checklist?.length || 0,
      "checklist item",
      "checklist items"
    )}.`;
  }
  if (name === "draft_handoff_notes") {
    return "Drafted parts list, mechanic handoff, and log entry.";
  }
  return "Done.";
}
