/**
 * recipe.ts — Shared types for instructional recipes.
 *
 * A recipe is the complete authored specification of a learning module.
 * It drives: the learning activity display, the AI agent's behavior,
 * the check-in question generation, and the evaluation rubric.
 *
 * Content model:
 *   - A module consists of 1:m ModuleSteps (ordered).
 *   - A step consists of 1:m ContentBlocks (ordered).
 *   - Steps are the unit the AI agent probes on (outcomeTagIndices +
 *     understandingNote make a step probe-eligible).
 *
 * Block types:
 *   - rich_text       — prose, headings, images, tables, callouts (the workhorse)
 *   - guided_tool     — a framed interactive environment plus guided
 *                       instructions: ordered steps with {param} placeholders
 *                       and lightweight per-instruction branches, a progress
 *                       indicator, and a configurable layout (SAP primary)
 *   - knowledge_check — formative questions w/ immediate feedback; unrecorded
 *   - checklist       — student self-confirms actions taken ("I have done X")
 *   - checkpoint      — the student answers from what SAP shows (a value or a choice);
 *                       the server checks it against an answer key kept OUT of the recipe
 *                       (docs/decisions/2027-01-sap-webgui-activities.md)
 */
import type { CheckinQuestion } from './session';

// ── Content blocks ────────────────────────────────────────────────────────────

export type ContentBlockType =
  | 'rich_text'
  | 'guided_tool'
  | 'knowledge_check'
  | 'checklist'
  | 'checkpoint';

export interface RichTextBlock {
  blockId: string;
  type:    'rich_text';
  title?:  string;
  body:    string;              // markdown / rich text
}

// ── Guided tool ─────────────────────────────────────────────────────────────
//
// One instruction = one thing the student does inside the tool. Instruction
// text may contain {paramKey} placeholders substituted per-student from the
// module's parameter table (keyed on the assigned tool account — see
// Recipe.parameters). A branch is a lightweight conditional variant attached
// to a single instruction ("if you get error X → do Y").

export interface GuidedBranch {
  branchId:  string;
  condition: string;    // the trigger — error message, scenario, choice
  text:      string;    // what to do instead; may contain {paramKey} placeholders
}

export interface GuidedInstruction {
  instructionId: string;
  text:          string;          // e.g. "Enter {orderQty} in the Quantity field"
  branches?:     GuidedBranch[];  // optional conditional variants
}

export interface GuidedToolBlock {
  blockId:      string;
  type:         'guided_tool';
  title:        string;
  // 'sap_webgui': the real SAP WebGUI, framed once for the whole activity (its address is
  // server configuration, SAP_WEBGUI_URL, never part of a recipe); the block supplies the
  // instructions only. 'sap_sim' is the built-in simulator; anything else a generic tool.
  tool:         string;
  url?:         string;                          // launch/embed URL
  layout:       'stacked' | 'side_by_side';      // instructions above vs. beside the frame
  instructions: GuidedInstruction[];             // ordered — drives the progress indicator
  isGate:       boolean;                         // must complete before continuing (SAP defaults true)
}

export type KnowledgeCheckQuestionType = 'multiple_choice' | 'true_false' | 'short_answer';

export interface KnowledgeCheckQuestion {
  questionId:     string;
  type:           KnowledgeCheckQuestionType;
  prompt:         string;
  options?:       string[];    // multiple_choice only
  correctAnswer?: string;      // option text, 'true'/'false', or a sample answer
  feedback?:      string;      // shown immediately after answering
}

export interface KnowledgeCheckBlock {
  blockId:   string;
  type:      'knowledge_check';
  title?:    string;
  questions: KnowledgeCheckQuestion[];
}

export interface ChecklistItem {
  itemId: string;
  label:  string;             // "I have done X"
}

export interface ChecklistBlock {
  blockId: string;
  type:    'checklist';
  title?:  string;
  items:   ChecklistItem[];
}

// ── Checkpoint ──────────────────────────────────────────────────────────────
//
// A question the student answers from what the SAP WebGUI shows: a value they read or
// produce (a net value, a document number) or a choice. The correct answer is NOT here: it
// lives in the server's answer-key store, keyed by module and blockId, so it never reaches
// the browser or the AI conversation. The student must answer correctly to continue; every
// attempt is logged (CHECKPOINT_ANSWERED).

export interface CheckpointOption {
  optionId: string;
  label:    string;
}

export interface CheckpointBlock {
  blockId:    string;              // stable: the answer key and the student's progress use it
  type:       'checkpoint';
  title?:     string;
  prompt:     string;              // what to find or enter
  answerType: 'number' | 'text' | 'choice';
  options?:   CheckpointOption[];  // choice only
  unit?:      string;              // shown beside a number field, e.g. 'USD'
}

/** What the student's session records for one checkpoint. Never the answer itself. */
export interface CheckpointState {
  correct:    boolean;
  attempts:   number;
  correctAt?: string;
}

export type ContentBlock =
  | RichTextBlock
  | GuidedToolBlock
  | KnowledgeCheckBlock
  | ChecklistBlock
  | CheckpointBlock;

/** Every checkpoint block in a recipe, in order. */
export function checkpointBlocks(recipe: Pick<Recipe, 'steps'> | null | undefined): CheckpointBlock[] {
  return (recipe?.steps ?? []).flatMap(s => (s.blocks ?? []).filter((b): b is CheckpointBlock => b.type === 'checkpoint'));
}

/** True when the activity runs in the real SAP WebGUI (one frame for the whole activity). */
export function usesWebgui(recipe: Pick<Recipe, 'steps'> | null | undefined): boolean {
  return (recipe?.steps ?? []).some(s => (s.blocks ?? []).some(b => b.type === 'guided_tool' && b.tool === 'sap_webgui'));
}

// ── Module steps ──────────────────────────────────────────────────────────────

export interface ModuleStep {
  stepId:            string;
  stepNumber:        number;
  title:             string;          // required — short name shown to the student
  description:       string;          // required — what the student does; the probe unit
  blocks:            ContentBlock[];  // ordered, 1:m
  outcomeTagIndices: number[];        // optional — indices into learningOutcomes[]
  understandingNote: string;          // optional — what good understanding looks like
  probeEligible?:    boolean;         // set by context compiler at runtime
}

// ── Recipe ────────────────────────────────────────────────────────────────────

export interface Recipe {
  recipeId:             string;
  version:              number;
  moduleId:             string;
  moduleTitle:          string;
  moduleDescription:    string;

  // Learning structure
  learningOutcomes:     string[];
  keyConcepts:          KeyConcept[];

  // Per-student parameter keys used in guided-tool instructions ({key}
  // placeholders). Values are assigned at launch from the module's parameter
  // table — one row per tool-account in the pool — so each student gets
  // different-but-known task data (the former "seed by userid" pattern).
  parameters?:          ParameterDef[];

  // The learning activity — ordered steps, each containing ordered blocks
  steps:                ModuleStep[];

  /**
   * The module's fixed check-in questionnaire. When present and non-empty, every
   * student gets exactly these questions in this order (including on a repeat), and
   * no model call is made at check-in. When absent, the questions are generated by
   * the model for each session (the original behavior). Authored in the admin app:
   * generate a draft, edit it, publish. A question's key must not change when its
   * wording is edited.
   */
  checkinQuestions?:    CheckinQuestion[];

  // Instructional recipe — the AI agent's behavior
  /** @deprecated v3: evaluation uses the platform MASTER_RUBRIC
   *  (constants/assessment.ts). Retained so stored pre-v3 recipes still
   *  deserialize; ignored at runtime and no longer authored. */
  rubricDimensions?:    RubricDimension[];
  probingRules:         ProbingRule[];
  vagueAnswerTriggers:  string[];
  /** @deprecated v3: the transfer question is a fixed conversation phase;
   *  retained for legacy recipes, no longer authored. */
  careerTransferPrompts?:string[];
  toneGuidance?:        string;
  /** @deprecated v3: platform DEFAULT_MAX_TURNS applies; honored when
   *  present on legacy recipes, no longer authored. */
  maxTurns?:            number;

  // Supporting content
  /** @deprecated v3: pre-activity summary content folds into step 1
   *  rich text; retained for legacy recipes, no longer authored. */
  contentStub?:         ContentStub;
  backgroundDocs?:      BackgroundDoc[];

  // Metadata
  isActive:             boolean;
  createdAt:            string;
  updatedAt:            string;
}

// ── Supporting types ──────────────────────────────────────────────────────────

export interface KeyConcept    { term: string; definition: string; }
export interface ParameterDef  { key: string; label: string; }
export interface ProbingRule   { trigger: string; followUp: string; }
export interface RubricDimension { name: string; description: string; weight?: number; }
export interface ContentStub   { summaryText: string; resourceLinks?: ResourceLink[]; }
export interface ResourceLink  { url: string; label: string; type: 'reading' | 'video' | 'tool'; }
export interface BackgroundDoc { type: 'file' | 'text' | 'link'; content: string; label?: string; s3Key?: string; }
