# DynamoDB Tables

## cap-sessions
- **Purpose:** Ephemeral session state. All records have a TTL attribute.
- **PK:** `sessionId` (String)
- **TTL attribute:** `ttl` (Unix epoch seconds)
- **GSI:** `canvasUuid-moduleId-index` — PK: `canvasUuid`, SK: `moduleId`
  - Used for session resume lookup
- **Access patterns:**
  - Get session by sessionId
  - Find active session by canvasUuid + moduleId (resume)
  - Update session state/phase
  - Delete session on completion

## cap-sap-pool
- **Purpose:** SAP account pool. Records are permanent (no TTL).
- **PK:** `sapUsername` (String)
- **GSI:** `status-index` — PK: `status`
  - Used to find available accounts
- **Attributes:** status, assignedSessionId, assignedAt
- **Access patterns:**
  - Scan/query available accounts
  - Conditional update to claim account (status: available → in_use)
  - Update to release account (status: in_use → available)

## cap-recipes
- **Purpose:** Instructional recipes (authored content). Permanent, no TTL.
- **PK:** `moduleId` (String), **SK:** `version` (Number)
- **GSI:** `isActive-index`
- **Access patterns:**
  - Get active recipe by moduleId
  - List all versions by moduleId
  - Put new recipe version

## cap-recipe-drafts (v3)
- **Purpose:** Server-side authoring drafts — works in progress for the
  wizard, including extracted source-material text, clarifying answers,
  AI-generated fields, and per-section completion state. Permanent (no
  TTL); deleted on publish or explicit discard.
- **PK:** `draftId` (String)
- **Access patterns:**
  - List all drafts (workspace "drafts in progress" zone)
  - Get/update draft by draftId (autosave + resume across sessions)
  - Create draft (blank, AI-generated, or seeded from a published recipe)
  - Delete draft on publish or discard
- **Note:** `sourceMaterials` holds extracted plain text only — the
  uploaded file bytes are never persisted.

## cap-sim-state (work package 1)
- **Purpose:** SAP-simulator state — one learner's assignment instance,
  sales documents, and event log for one activity. Keyed by
  `SimScope { learnerKey, activityId }`, NOT by session: sessions are
  deleted at completion, but students revisit their documents, so sim
  state expires on the fixed date `RECORD_EXPIRES_ON` (Kent, 2026-12-30;
  `config/retention.ts`), or on `SIM_STATE_TTL_DAYS` (default 120) from
  the last write when no date is set. Document
  `createdAt` timestamps are stored for the Document Flow view but are
  never exported to research or evaluation records.
- **PK:** `pk` (String) = `learnerKey` — the opaque HMAC learner key
  (`canvasUuid` on the session record). Never leaves the server.
- **SK:** `sk` (String) = `<activityId>#<entity>`:
  - `<activityId>#INSTANCE` — the resolved `AssignmentInstance`, including
    server-only fields (`seed`, `expectedNetValue`). Routes must only ever
    return the `PublicAssignmentInstance` projection.
  - `<activityId>#DOC#<docId>` — a `SalesDocument` (id like `INQ-000001`,
    unique within the scope).
  - `<activityId>#EVT#<seq>` — an event with internal `occurredAt` and
    relative `relativeMs`; events are write-only today (Stage 3 consumes
    them later).
  - `<activityId>#CTR#<name>` — per-scope counters (document number
    sequences per doc type, event sequence).
- **TTL attribute:** `ttl` (Unix epoch seconds), on every item in a scope.
- **Access patterns:**
  - All access is `pk = learnerKey AND begins_with(sk, <activityId>#…)` —
    one learner cannot reach another's documents, including searches by
    customer reference.
  - Get instance; list/get documents; find documents by docType +
    custReference; walk predecessorId for document flow.
  - Append event; purge a whole scope (retention / semester cleanup).
- **Console setup (Kent):** table `cap-sim-state`, partition key `pk`
  (String), sort key `sk` (String), TTL attribute `ttl`, default
  on-demand billing. Backend env var `DYNAMODB_TABLE_SIM_STATE`.

## cap-answer-keys (real-SAP checkpoints; pre-launch review list row 51)
- **Purpose:** the right answers to the checkpoint questions in the SAP activities (`docs/decisions/2027-01-sap-webgui-activities.md`). Kept apart from the modules, which go to the student's browser and the AI conversation. Permanent, no TTL.
- **PK:** `moduleId` (String), the module's ID.
- **Attributes:** `answers` (a map from checkpoint block ID to `{type: 'number', value, tolerance?}`, `{type: 'text', accept: [...]}` or `{type: 'choice', optionId}`), `updatedAt`, `updatedBy`.
- **Access patterns:** get by module (the checkpoint route; the Activities page, to see whether every checkpoint has an answer); put (the seed script, only where none exists; by hand for real answers).
- **Console setup (Kent):** table `cap-answer-keys`, partition key `moduleId` (String), on-demand billing, no TTL. Backend env var `DYNAMODB_TABLE_ANSWER_KEYS` (default `cap-answer-keys`). Both functions read it.

## cap-launch-codes (pre-launch review list row 3)
- **Purpose:** one-time codes that hand a launch's session to the student app instead of putting the session token in the address. Each works once and for `LAUNCH_CODE_TTL_SECONDS` (default 120).
- **PK:** `codeHash` (String) = SHA-256 (hex) of the code. The code itself is never stored.
- **Attributes:** `claims` (the session token's claims: session ID, module ID, phase, learner key, test flag; never a token), `createdAt`, `ttl`.
- **TTL attribute:** `ttl` (Unix epoch seconds). DynamoDB deletes late, so the code checks it too.
- **Access patterns:** put a new code (conditional on a new hash); take a code (one conditional delete that returns the row, so it works once).
- **Console setup (Kent):** table `cap-launch-codes`, partition key `codeHash` (String), TTL attribute `ttl`, on-demand billing. Backend env var `DYNAMODB_TABLE_LAUNCH_CODES`. Student function only.
