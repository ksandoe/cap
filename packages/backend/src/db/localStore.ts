/**
 * localStore.ts — Local development persistence.
 *
 * A JSON-file-backed store that mirrors the DynamoDB access-layer
 * interfaces (sessionDb, recipeDb, sapPool). Used only when
 * USE_LOCAL_DB=true so `npm run dev` works without AWS.
 *
 * Data lives in packages/backend/.dev-data/local-db.json.
 */
import fs   from 'fs';
import os   from 'os';
import path from 'path';
import { v4 as uuidv4 } from 'uuid';
import { Recipe, CheckinResponse, RecipeDraft, TEST_LIFECYCLE_MODULE_ID } from '@cap/shared';
import { SIM_STATE_TTL_DAYS } from '../config/env';
import { recordExpiry } from '../config/retention';
import type { ModuleConfig } from './moduleConfigDb';
import { SAP_PLACEHOLDER_RECIPES, SAP_PLACEHOLDER_ANSWER_KEYS } from './seeds/sapPlaceholders';

// In Lambda the deployment dir is read-only — use /tmp (per-container,
// still ephemeral; acceptable for demo use per USE_LOCAL_DB semantics).
const DATA_DIR  = process.env.AWS_LAMBDA_FUNCTION_NAME
  ? path.join(os.tmpdir(), 'cap-dev-data')
  : path.resolve(__dirname, '../../.dev-data');
// Overridable so tests can point at a throwaway file instead of dev data.
const DATA_FILE = process.env.CAP_LOCAL_DB_FILE ?? path.join(DATA_DIR, 'local-db.json');

type Item = Record<string, any>;
type Table = Item[];

let _cache: Record<string, Table> | null = null;

function load(): Record<string, Table> {
  if (_cache) return _cache;
  try {
    _cache = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
  } catch {
    _cache = {};
  }
  return _cache!;
}

function save(): void {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(DATA_FILE, JSON.stringify(_cache, null, 2));
}

function table(name: string): Table {
  const db = load();
  if (!db[name]) db[name] = [];
  return db[name];
}

// ── Seeds ────────────────────────────────────────────────────────────────────

const DEMO_MODULE_ID = 'demo-sales-process';
// Simulator variant of the Sales module (work package 1). activityKind/sim
// link live in its cap-module-config row (seeded below); the recipe carries
// guided_tool blocks with tool: 'sap_sim' and SIM_PARAMETER_KEYS params.
const SIM_MODULE_ID = 'sim-sales-process';

function seedSapPool(): void {
  const pool = table('cap-sap-pool');
  if (pool.length) return;
  for (let i = 1; i <= 10; i++) {
    pool.push({ sapUsername: `SAPUSER${String(i).padStart(3, '0')}`, status: 'available' });
  }
}

// Per-account parameter values for guided-tool instruction placeholders.
// Each pooled account gets different-but-known task data — the modern
// replacement for seeding assignments from the student's own userid.
function seedParams(): void {
  const params = table('cap-params');
  if (params.length) return;
  const pool = table('cap-sap-pool');
  pool.forEach((a, i) => {
    // Mirrors the real assignment's variation points: every student gets a
    // distinct customer reference (the modern stand-in for the 3-digit SAP
    // ID), slightly different quantities, discounts, and probabilities —
    // different but known results the evaluator can sanity-check.
    params.push({
      moduleId: DEMO_MODULE_ID,
      sapUsername: a.sapUsername,
      values: {
        custRef:       String(100 + i),
        dxtrQty:       String(4 + (i % 4)),
        prtrQty:       String(2 + (i % 3)),
        itemDiscount:  String(40 + (i % 4) * 10),
        orderDiscount: String(4 + (i % 3)),
        orderProb:     String(60 + (i % 4) * 10),
      },
    });
  });
}

function seedRecipe(): void {
  const recipes = table('cap-recipes');
  const existing = recipes.filter(r => r.moduleId === DEMO_MODULE_ID);
  if (existing.length) {
    // Check-in questions became required (WP8 part A). A local store made before then gets
    // them on its seeded version 1, as the simulation module did in November.
    const seeded = existing.find(r => r.version === 1 && r.isActive);
    if (seeded && !seeded.checkinQuestions) seeded.checkinQuestions = SIM_CHECKIN_QUESTIONS;
    return;
  }
  const now = new Date().toISOString();
  recipes.push({
    recipeId:          uuidv4(),
    version:           1,
    moduleId:          DEMO_MODULE_ID,
    moduleTitle:       'The Sales Process',
    // The same exercise as the simulation module, so the same check-in questions.
    checkinQuestions:  SIM_CHECKIN_QUESTIONS,
    moduleDescription:
      'Philly Bikes, a prospective customer, wants pricing on two bicycle models. ' +
      'Students work the SAP sales document flow — Inquiry, Quotation, and Sales ' +
      'Order — and learn why each document exists and how data carries forward.',
    learningOutcomes: [
      'Describe how inquiries, quotations, and sales orders are connected within the SAP sales process.',
      'Complete the inquiry-to-sales-order process in SAP using appropriate customer, product, pricing, and transaction information.',
      'Interpret selected sales information, including order probability, expected order value, and pricing conditions.',
      'Explain how SAP carries information across related documents to support an integrated business process.',
      'Reflect on their experience using SAP and identify ways their understanding, confidence, or approach to enterprise systems developed during the activity.',
    ],
    keyConcepts: [
      { term: 'Inquiry',      definition: 'A non-binding request from a customer for pricing/availability. Not a commitment to purchase.' },
      { term: 'Quotation',    definition: 'A binding offer to the customer with defined prices, quantities, and validity dates.' },
      { term: 'Sales Order',  definition: 'A confirmed agreement to deliver; typically references a quotation or inquiry.' },
      { term: 'Document flow', definition: 'The linked chain of documents (inquiry → quotation → order) that carries data forward automatically.' },
      { term: 'Master data',  definition: 'Reusable records (customer, material) that populate sales documents rather than being re-entered.' },
      { term: 'Expected order value', definition: 'Net value × order probability — an estimate of likely revenue used for pipeline reporting.' },
      { term: 'Condition types', definition: 'Pricing building blocks (e.g. K004 item discount, RA00 net discount) that combine to calculate the final price.' },
    ],
    // IF/THEN pairs — when the trigger pattern appears, the agent should
    // follow up along these lines. Authoring guidance: name the *pattern*
    // in the trigger (not a literal phrase), and aim the follow-up at the
    // understanding gap, not the missing fact.
    probingRules: [
      { trigger: 'Student describes a step without explaining its purpose',
        followUp: 'Ask why that document exists in the process — what would be lost without it.' },
      { trigger: 'Student names codes (IN/QT/OR, K004/RA00, VA11) without saying what they mean',
        followUp: 'Ask what the business gets from that document or discount — meaning over memorization.' },
      { trigger: 'Student says they "just followed the instructions" or clicked through',
        followUp: 'Ask what would have been different if they had re-typed everything by hand — i.e., what "Create with Reference" actually did for them.' },
      { trigger: 'Student glosses over order probability or expected order value',
        followUp: 'Ask them to explain the calculation in their own words using their assigned probability and quantities.' },
      { trigger: 'Student mentions an SAP message, warning, or something unexpected',
        followUp: 'Ask what the message was telling them and how they decided what to do next.' },
      { trigger: 'Student says data "just appeared" or carried over without reflection',
        followUp: 'Ask which fields they entered themselves versus which arrived from the earlier document.' },
      { trigger: 'Student mentions both discounts but not the difference between them',
        followUp: 'Ask which discount applied to a single bike versus the whole order, and why a company would use each.' },
    ],
    // Per-student parameters — values are bound at launch from the cap-params
    // table row for the student's assigned SAP account, and substituted into
    // guided-tool instruction text wherever {key} appears.
    parameters: [
      { key: 'custRef',       label: 'Customer reference (3-digit ID)' },
      { key: 'dxtrQty',       label: 'Deluxe Touring bikes' },
      { key: 'prtrQty',       label: 'Professional Touring bikes' },
      { key: 'itemDiscount',  label: 'Deluxe item discount ($)' },
      { key: 'orderDiscount', label: 'Order discount (%)' },
      { key: 'orderProb',     label: 'Order probability (%)' },
    ],
    // Content model: module → steps → blocks. One screen per step in the
    // student wizard; guided-tool blocks carry the SAP instructions with
    // {param} placeholders, per-instruction branches, and a progress bar.
    steps: [
      { stepId: 'st-intro', stepNumber: 1,
        title: 'Introduction',
        description: 'Read the background on the SAP sales document flow and check your understanding.',
        outcomeTagIndices: [0, 3],
        understandingNote:
          'Listen for: the three documents named in sequence and framed as one connected ' +
          'flow rather than three isolated forms — ideally with a sense of who commits whom ' +
          'at each hop (customer interest → seller\u2019s offer → confirmed agreement).',
        blocks: [
          { blockId: 'cb-concept-1', type: 'rich_text',
            title: 'Scenario: Philly Bikes',
            body: '<p><strong>Philly Bikes</strong>, a prospective customer, wants prices on ' +
              'two models: the <em>Deluxe Touring Bike (black)</em> and the ' +
              '<em>Professional Touring Bike (black)</em>. You will create three linked ' +
              'documents to answer them.</p><p>SAP tracks the sales process as a chain: ' +
              '<strong>Inquiry → Quotation → Sales Order</strong>. Each document references its ' +
              'predecessor, so customer and material data carry forward without re-keying. ' +
              'Understanding <em>why</em> each document exists matters more than memorizing ' +
              'transaction codes.</p><p>Your task values (quantities, discounts, and your ' +
              '3-digit customer reference) are highlighted in the instructions — they are ' +
              'specific to you.</p>' },
          { blockId: 'cb-kc-1', type: 'knowledge_check',
            title: 'Quick self-check',
            questions: [
              { questionId: 'q1', type: 'multiple_choice',
                prompt: 'Which document commits the selling company to a price?',
                options: ['Inquiry', 'Quotation', 'Sales Order'],
                correctAnswer: 'Quotation',
                feedback: 'The quotation is the binding offer; the inquiry carries no commitment.' },
              { questionId: 'q2', type: 'true_false',
                prompt: 'An inquiry is a commitment to purchase.',
                correctAnswer: 'false',
                feedback: 'An inquiry is non-binding — it only signals customer interest.' },
            ] },
        ] },
      { stepId: 'st-inquiry', stepNumber: 2,
        title: 'Inquiry',
        description: 'In the SAP sandbox, create an Inquiry for Philly Bikes — a non-binding record of what the customer asked for.',
        outcomeTagIndices: [1, 2],
        understandingNote:
          'Listen for: the inquiry as a record of customer interest that binds nobody; ' +
          'order probability driving expected order value (can the student explain net value ' +
          '× their assigned probability, ideally with their own numbers?); customer and ' +
          'material master data being found and reused rather than re-keyed; and why the ' +
          'unique customer reference made their documents findable later.',
        blocks: [
          { blockId: 'cb-gt-inq', type: 'guided_tool',
            title: 'Create the inquiry',
            tool: 'sap',
            layout: 'side_by_side',
            isGate: true,
            instructions: [
              { instructionId: 'gi-1', text: 'Log into your assigned SAP sandbox account and create an inquiry (Sales → Inquiry → Create, or transaction VA11).' },
              { instructionId: 'gi-2', text: 'Enter inquiry type <strong>IN</strong>, sales organization <strong>UE00</strong>, distribution channel <strong>WH</strong>, division <strong>BI</strong>, then continue.<p><img src="/img/seed-inq-orgdata" alt="Create Inquiry initial screen"></p>',
                branches: [
                  { branchId: 'gb-1', condition: 'If a field is rejected',
                    text: 'Check the org data exactly: UE00 / WH / BI — typos here are the most common cause of errors.' },
                ] },
              { instructionId: 'gi-3', text: 'Search the Sold-To Party using your customer reference {custRef} with country US, and select <strong>PHILLY BIKES</strong>.<p><img src="/img/seed-inq-soldto" alt="Customer search dialog"></p><p><img src="/img/seed-inq-custlist" alt="Customer list"></p>' },
              { instructionId: 'gi-4', text: 'Enter {custRef} for Cust. Reference, today for the reference date and Valid From, and one month from today for Valid To.' },
              { instructionId: 'gi-5', text: 'Find the two materials Philly Bikes asked about — search for *{custRef} — and select <strong>DXTR1-{custRef}</strong> (Deluxe Touring, black) and <strong>PRTR1-{custRef}</strong> (Professional Touring, black).<p><img src="/img/seed-inq-matlist" alt="Material search results"></p>' },
              { instructionId: 'gi-6', text: 'Enter the order quantities: {dxtrQty} for the Deluxe Touring and {prtrQty} for the Professional Touring. Check the net value shown.<p><img src="/img/seed-inq-qty" alt="Inquiry overview with quantities"></p>' },
              { instructionId: 'gi-7', text: 'Select both items, open the item conditions, and on the Sales A tab set the order probability to {orderProb}% for each item. Return to the overview and confirm the expected order value recalculated.<p><img src="/img/seed-inq-itemcond" alt="Item conditions navigation"></p><p><img src="/img/seed-inq-salesa" alt="Sales A tab — order probability"></p>',
                branches: [
                  { branchId: 'gb-2', condition: 'What is expected order value?',
                    text: 'Net value × order probability — a 30% probability on a $21,400 inquiry shows 6,420. It estimates likely revenue, not a price the customer sees.<p><img src="/img/seed-inq-result" alt="Expected order value result"></p>' },
                ] },
              { instructionId: 'gi-8', text: 'Save and write down the inquiry document number — you will need it for the quotation.' },
            ] },
          { blockId: 'cb-cl-inq', type: 'checklist',
            title: 'Before you continue',
            items: [
              { itemId: 'i1', label: 'I saved the Inquiry and noted its document number.' },
            ] },
        ] },
      { stepId: 'st-quotation', stepNumber: 3,
        title: 'Quotation',
        description: 'Create a Quotation that references your inquiry — the binding offer — and apply your authorized discounts.',
        outcomeTagIndices: [1, 2],
        understandingNote:
          'Listen for: the quotation as the seller\u2019s binding offer; "Create with Reference" ' +
          'carrying sold-to, materials, and quantities forward instead of re-keying; the ' +
          'difference between an item-level condition (K004 — one bike) and an order-level ' +
          'condition (RA00 — the whole order); and why a business would want both knobs.',
        blocks: [
          { blockId: 'cb-gt-quot', type: 'guided_tool',
            title: 'Create the quotation',
            tool: 'sap',
            layout: 'side_by_side',
            isGate: true,
            instructions: [
              { instructionId: 'gi-1', text: 'Create a quotation (Sales → Quotation → Create, or transaction VA21). Enter quotation type <strong>QT</strong>, then click <strong>Create with Reference</strong> — do not type the data into a blank form.<p><img src="/img/seed-qt-create" alt="Create Quotation initial screen"></p><p><img src="/img/seed-qt-refdialog" alt="Create with Reference dialog"></p>',
                branches: [
                  { branchId: 'gb-1', condition: 'Why "Create with Reference"?',
                    text: 'Referencing is what links your documents in the flow — the customer, materials, and quantities copy forward from your inquiry instead of being re-keyed.' },
                ] },
              { instructionId: 'gi-2', text: 'On the Inquiry tab, search by your customer reference {custRef}, select the inquiry you just created, and click <strong>Copy</strong>.<p><img src="/img/seed-qt-search" alt="Inquiry search dialog"></p><p><img src="/img/seed-qt-list" alt="Inquiry list — select and copy"></p>' },
              { instructionId: 'gi-3', text: 'Enter {custRef} for Cust. Reference, today for the reference date, and one month from today for Valid To and Req. Deliv. Date. Press Enter and acknowledge any warnings.<p><img src="/img/seed-qt-overview" alt="Quotation overview"></p>' },
              { instructionId: 'gi-4', text: 'Select the Deluxe Touring item and open its item conditions. Add condition type <strong>K004</strong> (material discount) with amount <strong>{itemDiscount}</strong>, then return to the quotation.<p><img src="/img/seed-qt-itemcond" alt="Item pricing conditions — K004"></p>' },
              { instructionId: 'gi-5', text: 'For the order-level discount: Goto → Header → Conditions, add condition type <strong>RA00</strong> (net discount) with amount <strong>{orderDiscount}</strong>, press Enter, then click the activate icon to apply it.<p><img src="/img/seed-qt-activate" alt="Header conditions — activate RA00"></p>',
                branches: [
                  { branchId: 'gb-2', condition: 'Discount not showing in the price?',
                    text: 'The header condition only takes effect after you click the activate icon — an easy step to miss.' },
                ] },
              { instructionId: 'gi-6', text: 'Save and note the quotation document number from the status message.' },
            ] },
          { blockId: 'cb-cl-quot', type: 'checklist',
            title: 'Before you continue',
            items: [
              { itemId: 'i1', label: 'I saved the Quotation and noted its document number.' },
            ] },
        ] },
      { stepId: 'st-order', stepNumber: 4,
        title: 'Sales Order',
        description: 'Philly Bikes accepted your quotation — create the Sales Order by reference and confirm the document flow links all three documents.',
        outcomeTagIndices: [1, 3],
        understandingNote:
          'Listen for: the order as the confirmed agreement that completes the chain; ' +
          'ability to trace the document flow backward (order ← quotation ← inquiry) and ' +
          'name what traveled in each hop; awareness of what they still had to enter ' +
          'versus what arrived automatically.',
        blocks: [
          { blockId: 'cb-gt-ord', type: 'guided_tool',
            title: 'Create the sales order',
            tool: 'sap',
            layout: 'side_by_side',
            isGate: true,
            instructions: [
              { instructionId: 'gi-1', text: 'Create a sales order (Sales → Order → Create, or transaction VA01). Enter order type <strong>OR</strong>, then click <strong>Create with Reference</strong>.<p><img src="/img/seed-ord-create" alt="Create Sales Order initial screen"></p><p><img src="/img/seed-ord-refdialog" alt="Reference dialog"></p>' },
              { instructionId: 'gi-2', text: 'Search by your customer reference {custRef}, select the quotation you just created, and click <strong>Copy</strong>.<p><img src="/img/seed-ord-list" alt="Quotation list — select and copy"></p>' },
              { instructionId: 'gi-3', text: 'Enter {custRef} for Cust. Reference and today for the reference date. Notice the Req. Deliv. Date carried forward from the quotation.<p><img src="/img/seed-ord-overview" alt="Sales order overview"></p>' },
              { instructionId: 'gi-4', text: 'Save the sales order and note its document number from the confirmation message.' },
              { instructionId: 'gi-5', text: 'Open the document flow view and confirm your Inquiry, Quotation, and Sales Order are linked.' },
            ] },
          { blockId: 'cb-cl-ord', type: 'checklist',
            title: 'Before you continue',
            items: [
              { itemId: 'i1', label: 'I saved the Sales Order and confirmed the document flow links all three documents.' },
            ] },
        ] },
    ],
    // v3: evaluation uses the platform MASTER_RUBRIC — no per-recipe
    // rubricDimensions, careerTransferPrompts, maxTurns, or contentStub.
    // Patterns that signal a thin answer worth a follow-up. Authoring
    // guidance: describe the *shape* of a vague answer, not a keyword.
    vagueAnswerTriggers: [
      'Student describes a step without explaining its purpose.',
      'Student uses vocabulary without demonstrating what it means.',
      'Student repeats instruction text ("I entered the values") instead of describing their own experience.',
      '"It worked" or "it just did it" without saying what actually happened.',
      'Student says data "copied over" without identifying which document supplied it.',
      'Student cites a document number or code as if it demonstrates understanding.',
    ],
    toneGuidance:
      'Most students have no prior ERP experience. Be especially patient and scaffolding ' +
      'early in the conversation; affirm effort before probing deeper.',
    isActive:  true,
    createdAt: now,
    updatedAt: now,
  } as Recipe);
}

// Local development accounts (synthetic addresses). Sign in with the local-development sign-in
// (POST /admin/auth/dev, which exists only when USE_LOCAL_DB=true). A deployed table is never seeded: Devin adds the first admin
// directly (infra/aws-setup.md), so no real address is ever written in this repository.
function seedAdminUsers(): void {
  const users = table('cap-admin-users');
  if (users.length) return;
  const at = new Date().toISOString();
  const mk = (email: string, roles: string[]) =>
    ({ email, roles, active: true, createdAt: at, createdBy: 'seed' });
  users.push(
    mk('cap@cap.local',        ['admin', 'instructor', 'researcher', 'author']),
    mk('admin@cap.local',      ['admin']),
    mk('author@cap.local',     ['author']),
    mk('instructor@cap.local', ['instructor']),
    mk('researcher@cap.local', ['researcher']),
  );
}

// The fixed check-in questionnaire: every student gets these, in this order,
// on every attempt. Drafted by Claude from the themes the model used to be
// asked for (past 3, present 2, future 2); Parand owns the final wording.
// Keys stay the same when the wording is edited: answers are recorded by key.
const SIM_CHECKIN_QUESTIONS = [
  { questionKey: 'work_experience', theme: 'past', responseType: 'short_text',
    questionText: 'Briefly describe any work experience you have (jobs, internships, or major class projects). What did you do?' },
  { questionKey: 'process_experience', theme: 'past', responseType: 'multiple_choice',
    questionText: 'How much experience do you have with sales or order-handling processes, such as quoting a customer or entering an order?',
    options: ['None', 'Some exposure through class or work', 'I have worked with them regularly'] },
  { questionKey: 'software_experience', theme: 'past', responseType: 'multiple_choice',
    questionText: 'How much have you used business software, such as an ERP system (SAP, Oracle, NetSuite) or a similar business application?',
    options: ['Never', 'A little', 'Regularly'] },
  { questionKey: 'concept_knowledge', theme: 'present', responseType: 'likert',
    questionText: 'How familiar are you with the idea that business documents link to one another, for example a quotation becoming a sales order?',
    options: ['1 - Not at all familiar', '2', '3 - Somewhat familiar', '4', '5 - Very familiar'] },
  { questionKey: 'erp_comfort', theme: 'present', responseType: 'likert',
    questionText: 'How comfortable are you with the idea of finding your way around an enterprise system such as SAP?',
    options: ['1 - Not comfortable at all', '2', '3', '4', '5 - Very comfortable'] },
  { questionKey: 'future_encounter', theme: 'future', responseType: 'short_text',
    questionText: 'Where might you run into a process like this again, such as another course, an internship, or a part-time job?' },
  { questionKey: 'future_transfer', theme: 'future', responseType: 'short_text',
    questionText: 'After this module, what would you like to be able to tell a future employer or teammate about working with business software?' },
];

// Sim variant of the Sales recipe. Instructions are the "assignment brief"
// layer — the sim screens carry their own per-step text (transactionConfigs),
// so these focus on the student's specific values and the business framing.
// Drafted from packages/sim-web/src/content/leadIn.ts and
// docs/sim/lead-in-content.md; Parand owns the final wording (§7.4).
function seedSimRecipe(): void {
  const recipes = table('cap-recipes');
  const existing = recipes.filter(r => r.moduleId === SIM_MODULE_ID);
  if (existing.length) {
    // A local store made before the fixed questionnaire existed: add it to the seeded
    // version (1) so the local copy matches a fresh one. Only version 1: a later
    // version was published by someone using the admin app, and if they chose "Stop
    // using fixed questions" a restart must not undo that. This changes the local JSON
    // file only. The DynamoDB seed script builds its data from a fresh local store, and
    // it overwrites a deployed recipe only when someone runs it on purpose.
    const seeded = existing.find(r => r.version === 1 && r.isActive);
    if (seeded && !seeded.checkinQuestions) seeded.checkinQuestions = SIM_CHECKIN_QUESTIONS;
    return;
  }
  const now = new Date().toISOString();
  recipes.push({
    recipeId:          uuidv4(),
    version:           1,
    moduleId:          SIM_MODULE_ID,
    moduleTitle:       'The Sales Process (Simulation)',
    moduleDescription:
      'A prospective customer wants pricing on two bicycle models. Students work ' +
      'the sales document flow in the simulated SAP environment — Inquiry, ' +
      'Quotation, and Sales Order — and learn why each document exists and how ' +
      'data carries forward.',
    checkinQuestions: SIM_CHECKIN_QUESTIONS,
    learningOutcomes: [
      'Describe how inquiries, quotations, and sales orders are connected within the SAP sales process.',
      'Complete the inquiry-to-sales-order process in SAP using appropriate customer, product, pricing, and transaction information.',
      'Interpret selected sales information, including order probability, expected order value, and pricing conditions.',
      'Explain how SAP carries information across related documents to support an integrated business process.',
      'Reflect on their experience using SAP and identify ways their understanding, confidence, or approach to enterprise systems developed during the activity.',
    ],
    keyConcepts: [
      { term: 'Inquiry',      definition: 'A non-binding request from a customer for pricing/availability. Not a commitment to purchase.' },
      { term: 'Quotation',    definition: 'A binding offer to the customer with defined prices, quantities, and validity dates.' },
      { term: 'Sales Order',  definition: 'A confirmed agreement to deliver; typically references a quotation or inquiry.' },
      { term: 'Document flow', definition: 'The linked chain of documents (inquiry → quotation → order) that carries data forward automatically.' },
      { term: 'Master data',  definition: 'Reusable records (customer, material) that populate sales documents rather than being re-entered.' },
      { term: 'Expected order value', definition: 'Net value × order probability — an estimate of likely revenue used for pipeline reporting.' },
      { term: 'Condition types', definition: 'Pricing building blocks (e.g. K004 item discount, RA00 net discount) that combine to calculate the final price.' },
    ],
    probingRules: [
      { trigger: 'Student describes a step without explaining its purpose',
        followUp: 'Ask why that document exists in the process — what would be lost without it.' },
      { trigger: 'Student names codes (IN/QT/OR, K004/RA00, VA11) without saying what they mean',
        followUp: 'Ask what the business gets from that document or discount — meaning over memorization.' },
      { trigger: 'Student says they "just followed the instructions" or clicked through',
        followUp: 'Ask what would have been different if they had re-typed everything by hand — i.e., what "Create with Reference" actually did for them.' },
      { trigger: 'Student glosses over order probability or expected order value',
        followUp: 'Ask them to explain the calculation in their own words using their assigned probability and quantities.' },
      { trigger: 'Student mentions an SAP message, warning, or something unexpected',
        followUp: 'Ask what the message was telling them and how they decided what to do next.' },
      { trigger: 'Student says data "just appeared" or carried over without reflection',
        followUp: 'Ask which fields they entered themselves versus which arrived from the earlier document.' },
      { trigger: 'Student mentions both discounts but not the difference between them',
        followUp: 'Ask which discount applied to a single bike versus the whole order, and why a company would use each.' },
    ],
    // Placeholders resolve from the learner's simulator instance at launch
    // (SIM_PARAMETER_KEYS in sim-shared/contracts.ts) — not the SAP pool's
    // param table. These keys are fixed by the contract; keep them in sync.
    parameters: [
      { key: 'customerId',             label: 'Customer ID' },
      { key: 'customerName',           label: 'Customer name' },
      { key: 'poNumber',               label: 'Customer PO number (Cust. Reference)' },
      { key: 'item1MaterialId',        label: 'First material (Deluxe) — ID' },
      { key: 'item1Description',       label: 'First material (Deluxe) — description' },
      { key: 'item1Quantity',          label: 'First material — quantity' },
      { key: 'item2MaterialId',        label: 'Second material (Professional) — ID' },
      { key: 'item2Description',       label: 'Second material (Professional) — description' },
      { key: 'item2Quantity',          label: 'Second material — quantity' },
      { key: 'itemDiscountMaterialId', label: 'Material receiving the K004 discount' },
      { key: 'itemDiscountAmount',     label: 'K004 item discount ($ per unit)' },
      { key: 'headerDiscountPercent',  label: 'RA00 header discount (%)' },
      { key: 'orderProbability',       label: 'Order probability (%)' },
    ],
    steps: [
      { stepId: 'st-intro', stepNumber: 1,
        title: 'Introduction',
        description: 'Read the background on the sales document flow and check your understanding.',
        outcomeTagIndices: [0, 3],
        understandingNote:
          'Listen for: the three documents named in sequence and framed as one connected ' +
          'flow rather than three isolated forms — ideally with a sense of who commits whom ' +
          'at each hop (customer interest → seller’s offer → confirmed agreement).',
        blocks: [
          { blockId: 'cb-concept-1', type: 'rich_text',
            title: 'Scenario',
            body: '<p><strong>{customerName}</strong>, a prospective customer, wants prices on ' +
              'two bicycle models: <em>{item1Description}</em> and <em>{item2Description}</em>. ' +
              'You will create three linked documents to answer them, working in a simulated ' +
              'SAP system — the transactions and screens behave like real SAP.</p><p>SAP tracks ' +
              'the sales process as a chain: <strong>Inquiry → Quotation → Sales Order</strong>. ' +
              'Each document references its predecessor, so customer and material data carry ' +
              'forward without re-keying. Understanding <em>why</em> each document exists matters ' +
              'more than memorizing transaction codes.</p><p>Your task values — the customer PO ' +
              'number, quantities, discounts, and order probability — are highlighted in the ' +
              'instructions. They are specific to you.</p>' },
          { blockId: 'cb-kc-1', type: 'knowledge_check',
            title: 'Quick self-check',
            questions: [
              { questionId: 'q1', type: 'multiple_choice',
                prompt: 'Which document commits the selling company to a price?',
                options: ['Inquiry', 'Quotation', 'Sales Order'],
                correctAnswer: 'Quotation',
                feedback: 'The quotation is the binding offer; the inquiry carries no commitment.' },
              { questionId: 'q2', type: 'true_false',
                prompt: 'An inquiry is a commitment to purchase.',
                correctAnswer: 'false',
                feedback: 'An inquiry is non-binding — it only signals customer interest.' },
            ] },
        ] },
      { stepId: 'st-inquiry', stepNumber: 2,
        title: 'Inquiry',
        description: 'Create an Inquiry for your customer — a non-binding record of what they asked for.',
        outcomeTagIndices: [1, 2],
        understandingNote:
          'Listen for: the inquiry as a record of customer interest that binds nobody; ' +
          'order probability driving expected order value (can the student explain net value ' +
          '× their assigned probability, ideally with their own numbers?); customer and ' +
          'material master data being found and reused rather than re-keyed; and why the ' +
          'customer PO number made their documents findable later.',
        blocks: [
          { blockId: 'cb-gt-inq', type: 'guided_tool',
            title: 'Create the inquiry (VA11)',
            tool: 'sap_sim',
            layout: 'side_by_side',
            isGate: true,
            instructions: [
              { instructionId: 'gi-1', text: 'In the SAP Easy Access menu, open the inquiry transaction: Logistics → Sales and Distribution → Sales → Inquiry → Create (VA11). Enter inquiry type <strong>IN</strong>, sales organization <strong>UE00</strong>, distribution channel <strong>WH</strong>, division <strong>BI</strong>, then continue.' },
              { instructionId: 'gi-2', text: 'Search for your customer by name — <strong>{customerName}</strong> — and select it as the Sold-To Party. Real sales reps search customers by name every day.',
                branches: [
                  { branchId: 'gb-1', condition: 'Why search by name?',
                    text: 'Master data is found, not typed. The search is how SAP connects your document to the customer record everyone else in the company already uses.' },
                ] },
              { instructionId: 'gi-3', text: 'Enter <strong>{poNumber}</strong> as Cust. Reference — this is the customer’s own PO number, assigned by their purchasing system, not by SAP. It is your handle for finding this request again later. Reference date and Valid From: today; Valid To: one month from today; Req. Deliv. Date: today.' },
              { instructionId: 'gi-4', text: 'Add the two products the customer asked about — search each by description: <strong>{item1Description}</strong>, quantity <strong>{item1Quantity}</strong>, and <strong>{item2Description}</strong>, quantity <strong>{item2Quantity}</strong>. Check the net value shown.' },
              { instructionId: 'gi-5', text: 'Set the order probability to <strong>{orderProbability}%</strong> for each item — SAP never guesses your confidence for you. Confirm the expected order value recalculates.',
                branches: [
                  { branchId: 'gb-2', condition: 'What is expected order value?',
                    text: 'Net value × order probability — a 30% probability on a $21,400 inquiry shows 6,420. It estimates likely revenue, not a price the customer sees.' },
                ] },
              { instructionId: 'gi-6', text: 'Review and Save. Watch the status bar at the bottom of the screen — your new inquiry number appears there, not in a popup. Write it down.' },
            ] },
          { blockId: 'cb-cl-inq', type: 'checklist',
            title: 'Before you continue',
            items: [
              { itemId: 'i1', label: 'I saved the Inquiry and noted its document number.' },
            ] },
        ] },
      { stepId: 'st-quotation', stepNumber: 3,
        title: 'Quotation',
        description: 'Create a Quotation that references your inquiry — the binding offer — and apply your authorized discounts.',
        outcomeTagIndices: [1, 2],
        understandingNote:
          'Listen for: the quotation as the seller’s binding offer; "Create with Reference" ' +
          'carrying sold-to, materials, and quantities forward instead of re-keying; the ' +
          'difference between an item-level condition (K004 — one bike) and an order-level ' +
          'condition (RA00 — the whole order); and why a business would want both knobs.',
        blocks: [
          { blockId: 'cb-gt-quot', type: 'guided_tool',
            title: 'Create the quotation (VA21)',
            tool: 'sap_sim',
            layout: 'side_by_side',
            isGate: true,
            instructions: [
              { instructionId: 'gi-1', text: 'Open Create Quotation (VA21), quotation type <strong>QT</strong>, then click <strong>Create with Reference</strong> — do not type the data into a blank form.',
                branches: [
                  { branchId: 'gb-1', condition: 'Why "Create with Reference"?',
                    text: 'Referencing is what links your documents in the flow — the customer, materials, and quantities copy forward from your inquiry instead of being re-keyed.' },
                ] },
              { instructionId: 'gi-2', text: 'On the Inquiry tab, search by your Cust. Reference <strong>{poNumber}</strong>, select the inquiry you just created, and click <strong>Copy</strong>.' },
              { instructionId: 'gi-3', text: 'Enter <strong>{poNumber}</strong> again for Cust. Reference, today for the reference date, and one month from today for Valid To and Req. Deliv. Date. Press Enter and acknowledge the warning and info messages — both are expected.' },
              { instructionId: 'gi-4', text: 'Your sales manager authorized a per-unit discount on one product: open the item conditions for material <strong>{itemDiscountMaterialId}</strong> and add condition type <strong>K004</strong> with amount <strong>{itemDiscountAmount}</strong>.' },
              { instructionId: 'gi-5', text: 'For the order-level discount: open the header conditions, add condition type <strong>RA00</strong> with amount <strong>{headerDiscountPercent}</strong>, press Enter, then click the activate icon — the discount does nothing until you activate it.',
                branches: [
                  { branchId: 'gb-2', condition: 'Discount not showing in the price?',
                    text: 'The header condition only takes effect after you click the activate icon — an easy step to miss.' },
                ] },
              { instructionId: 'gi-6', text: 'Review and Save. The discounted price you land on here is the price that carries forward into the sales order. Note the quotation number in the status bar.' },
            ] },
          { blockId: 'cb-cl-quot', type: 'checklist',
            title: 'Before you continue',
            items: [
              { itemId: 'i1', label: 'I saved the Quotation and noted its document number.' },
            ] },
        ] },
      { stepId: 'st-order', stepNumber: 4,
        title: 'Sales Order',
        description: 'The customer accepted your quotation — create the Sales Order by reference and confirm the document flow links all three documents.',
        outcomeTagIndices: [1, 3],
        understandingNote:
          'Listen for: the order as the confirmed agreement that completes the chain; ' +
          'ability to trace the document flow backward (order ← quotation ← inquiry) and ' +
          'name what traveled in each hop; awareness of what they still had to enter ' +
          'versus what arrived automatically.',
        blocks: [
          { blockId: 'cb-gt-ord', type: 'guided_tool',
            title: 'Create the sales order (VA01)',
            tool: 'sap_sim',
            layout: 'side_by_side',
            isGate: true,
            instructions: [
              { instructionId: 'gi-1', text: 'Open Create Sales Order (VA01), order type <strong>OR</strong>, then click <strong>Create with Reference</strong> — same as the quotation.' },
              { instructionId: 'gi-2', text: 'Search by Cust. Reference <strong>{poNumber}</strong>, select your quotation, and click <strong>Copy</strong>. Almost everything is pre-filled, pricing included — you are confirming, not re-entering.' },
              { instructionId: 'gi-3', text: 'Enter <strong>{poNumber}</strong> for Cust. Reference if asked, review the order, and Save. Note the sales order number in the confirmation.' },
              { instructionId: 'gi-4', text: 'Open the Document Flow view and confirm your Inquiry, Quotation, and Sales Order are linked — one customer request, three linked documents.' },
            ] },
          { blockId: 'cb-cl-ord', type: 'checklist',
            title: 'Before you continue',
            items: [
              { itemId: 'i1', label: 'I saved the Sales Order and confirmed the document flow links all three documents.' },
            ] },
        ] },
    ],
    vagueAnswerTriggers: [
      'Student describes a step without explaining its purpose.',
      'Student uses vocabulary without demonstrating what it means.',
      'Student repeats instruction text ("I entered the values") instead of describing their own experience.',
      '"It worked" or "it just did it" without saying what actually happened.',
      'Student says data "copied over" without identifying which document supplied it.',
      'Student cites a document number or code as if it demonstrates understanding.',
    ],
    toneGuidance:
      'Most students have no prior ERP experience. Be especially patient and scaffolding ' +
      'early in the conversation; affirm effort before probing deeper.',
    isActive:  true,
    createdAt: now,
    updatedAt: now,
  } as Recipe);
}

// The sim module's activity link: kind 'sim' + which simulator assignment.
// Both seeded Sales modules are also activities on the Activities page (WP8 part B), so a
// fresh store offers them on the setup page. A row that already exists is left alone: in an
// older store, making a module an activity is the instructor's step ("Make it an activity").
function seedSimModuleConfig(): void {
  const t = table('cap-module-config');
  const now = new Date().toISOString();
  if (!t.some(c => c.moduleId === SIM_MODULE_ID)) t.push({
    moduleId: SIM_MODULE_ID, overallMin: 60, dimensionFloor: 40,
    activityKind: 'sim', simAssignmentId: 'pilot-sales-process',
    source: 'module', title: 'The Sales Process (Simulation)', createdAt: now, createdBy: 'seed',
  });
  if (!t.some(c => c.moduleId === DEMO_MODULE_ID)) t.push({
    moduleId: DEMO_MODULE_ID, overallMin: 60, dimensionFloor: 40,
    source: 'module', title: 'The Sales Process', createdAt: now, createdBy: 'seed',
  });
}

// The lifecycle test activity's recipe (docs/lifecycle-test-activity.md): only a title for the
// landing page. No steps, no questions. It is launchable only in a test course (CAP_MODE=test, or a
// course marked in the admin app; docs/decisions/2026-12-test-mode.md), and left out of a full seed of the deployed tables
// (scripts/seed-demo.ts writes it only when asked for it by name).
function seedLifecycleTestRecipe(): void {
  const recipes = table('cap-recipes');
  if (recipes.some(r => r.moduleId === TEST_LIFECYCLE_MODULE_ID)) return;
  const now = new Date().toISOString();
  recipes.push({
    recipeId:          uuidv4(),
    version:           1,
    moduleId:          TEST_LIFECYCLE_MODULE_ID,
    moduleTitle:       'Lifecycle test activity',
    moduleDescription: 'A placeholder for testing the Canvas launch, the landing page and grade return. Not a real activity.',
    learningOutcomes:  [],
    keyConcepts:       [],
    steps:             [],
    probingRules:      [],
    vagueAnswerTriggers: [],
    isActive:  true,
    createdAt: now,
    updatedAt: now,
  } as Recipe);
}

// The five real-SAP activities as placeholders (db/seeds/sapPlaceholders.ts): their recipes,
// activity rows (live kind, made on the Activities page) and placeholder answer keys.
function seedSapPlaceholders(): void {
  const recipes = table('cap-recipes'), configs = table('cap-module-config'), keys = table('cap-answer-keys');
  const now = new Date().toISOString();
  for (const r of SAP_PLACEHOLDER_RECIPES) {
    if (!recipes.some(x => x.moduleId === r.moduleId))
      recipes.push({ ...r, recipeId: uuidv4(), version: 1, isActive: true, createdAt: now, updatedAt: now } as Recipe);
    if (!configs.some(c => c.moduleId === r.moduleId)) configs.push({
      moduleId: r.moduleId, overallMin: 60, dimensionFloor: 40, activityKind: 'live',
      source: 'module', title: r.moduleTitle, createdAt: now, createdBy: 'seed',
    });
  }
  for (const k of SAP_PLACEHOLDER_ANSWER_KEYS)
    if (!keys.some(x => x.moduleId === k.moduleId)) keys.push({ ...k, updatedAt: now });
}

export function seedLocalStore(): void {
  seedSapPool();
  seedParams();
  seedRecipe();
  seedSimRecipe();
  seedSimModuleConfig();
  seedLifecycleTestRecipe();
  seedSapPlaceholders();
  seedAdminUsers();
  save();
}

// ── adminUsers (accounts for the Admin App) ───────────────────────────────────
// Same contract as db/adminUserDb.ts (create is conditional; update needs the account to exist).

export const localAdminUserDb = {
  async get(email: string) {
    const u = table('cap-admin-users').find(r => r.email === email);
    return u ? { ...u } as any : null;
  },
  async create(user: Item) {
    const t = table('cap-admin-users');
    if (t.some(r => r.email === user.email)) return false;
    t.push({ ...user });
    save();
    return true;
  },
  async update(email: string, patch: { set: Item }) {
    const t = table('cap-admin-users');
    const i = t.findIndex(r => r.email === email);
    if (i < 0) return null;
    t[i] = { ...t[i], ...patch.set };
    save();
    return { ...t[i] } as any;
  },
  async list() { return table('cap-admin-users').map(r => ({ ...r })) as any[]; },
};

/** Modules visible to the dev launchpad (distinct active recipes). */
export function listModules(): { moduleId: string; moduleTitle: string }[] {
  const seen = new Map<string, string>();
  for (const r of table('cap-recipes')) {
    if (r.isActive && !seen.has(r.moduleId)) seen.set(r.moduleId, r.moduleTitle);
  }
  return [...seen.entries()].map(([moduleId, moduleTitle]) => ({ moduleId, moduleTitle }));
}

// ── sessionDb ────────────────────────────────────────────────────────────────

export const localSessionDb = {
  async getSession(sessionId: string) {
    return table('cap-sessions').find(s => s.sessionId === sessionId) ?? null;
  },
  async putSession(session: Item) {
    const t = table('cap-sessions');
    const i = t.findIndex(s => s.sessionId === session.sessionId);
    if (i >= 0) t[i] = session; else t.push(session);
    save();
  },
  async updateSession(sessionId: string, updates: Item) {
    const t = table('cap-sessions');
    const i = t.findIndex(s => s.sessionId === sessionId);
    if (i < 0) return;
    t[i] = { ...t[i], ...updates };
    save();
  },
  async deleteSession(sessionId: string) {
    const t = table('cap-sessions');
    const i = t.findIndex(s => s.sessionId === sessionId);
    if (i >= 0) { t.splice(i, 1); save(); }
  },
  async findActiveSession(canvasUuid: string, moduleId: string) {
    return table('cap-sessions').find(s =>
      s.canvasUuid === canvasUuid && s.moduleId === moduleId &&
      s.state !== 'COMPLETED' && s.state !== 'EXPIRED' && s.state !== 'INTERRUPTED'
    ) ?? null;
  },
  async findBySessionKey(sessionKey: string) {
    return table('cap-sessions').find(s =>
      s.sessionKey === sessionKey &&
      s.state !== 'COMPLETED' && s.state !== 'EXPIRED' && s.state !== 'INTERRUPTED'
    ) ?? null;
  },
  async listSessions() {
    return [...table('cap-sessions')];
  },
};

// ── recipeDb ─────────────────────────────────────────────────────────────────

export const localRecipeDb = {
  async getActiveRecipe(moduleId: string): Promise<Recipe | null> {
    return (table('cap-recipes')
      .find(r => r.moduleId === moduleId && r.isActive) as Recipe) ?? null;
  },
  async saveRecipe(recipe: Partial<Recipe>): Promise<Recipe> {
    const versions = await localRecipeDb.listVersions(recipe.moduleId!);
    const nextVer  = versions.length ? Math.max(...versions.map((v: any) => v.version)) + 1 : 1;
    const t = table('cap-recipes');
    t.forEach(r => { if (r.moduleId === recipe.moduleId) r.isActive = false; });
    const saved = {
      ...recipe, version: nextVer, isActive: true,
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    } as Recipe;
    t.push(saved);
    save();
    return saved;
  },
  async listVersions(moduleId: string) {
    return table('cap-recipes').filter(r => r.moduleId === moduleId);
  },
  async listActiveModules() {
    return listModules();
  },
  async listAllRecipes() {
    return [...table('cap-recipes')];
  },
};

/** Demo seed data (recipe + SAP pool + params + module config) — used by
 *  scripts/seed-demo.ts to push the same content into DynamoDB when running
 *  against live tables. */
export function demoSeedData() {
  seedLocalStore();
  return {
    recipes:       [...table('cap-recipes')],
    sapPool:       [...table('cap-sap-pool')],
    params:        [...table('cap-params')],
    moduleConfigs: [...table('cap-module-config')],
    answerKeys:    [...table('cap-answer-keys')],
  };
}

// ── sapPool ──────────────────────────────────────────────────────────────────

export const localSapPool = {
  async acquireSapAccount(sessionId: string): Promise<string> {
    const pool   = table('cap-sap-pool');
    const free   = pool.filter(a => a.status === 'available');
    if (!free.length) throw new Error('SAP_POOL_EXHAUSTED');
    const account = free[Math.floor(Math.random() * free.length)];
    account.status = 'in_use';
    account.assignedSessionId = sessionId;
    account.assignedAt = new Date().toISOString();
    save();
    return account.sapUsername;
  },
  async releaseSapAccount(sapUsername: string): Promise<void> {
    const account = table('cap-sap-pool').find(a => a.sapUsername === sapUsername);
    if (!account) return;
    account.status = 'available';
    delete account.assignedSessionId;
    delete account.assignedAt;
    save();
  },
};

// ── moduleConfigDb ──────────────────────────────────────────────────────────

export const localModuleConfigDb = {
  async getConfig(moduleId: string): Promise<ModuleConfig> {
    const row = table('cap-module-config').find(c => c.moduleId === moduleId);
    return { moduleId, overallMin: 60, dimensionFloor: 40, ...(row ?? {}) } as ModuleConfig;
  },
  async saveConfig(cfg: Record<string, any>) {
    const t = table('cap-module-config');
    const i = t.findIndex(c => c.moduleId === cfg.moduleId);
    if (i >= 0) t[i] = cfg; else t.push(cfg);
    save();
  },
  async listConfigs(): Promise<ModuleConfig[]> {
    return table('cap-module-config').map(c => ({ overallMin: 60, dimensionFloor: 40, ...c }) as ModuleConfig);
  },
};

// ── evalDb ───────────────────────────────────────────────────────────────────

export const localEvalDb = {
  async saveAttempt(rec: Record<string, any>) {
    const t = table('cap-evaluations');
    const i = t.findIndex(r => r.attemptId === rec.attemptId);
    if (i >= 0) t[i] = rec; else t.push(rec);
    save();
  },
  async getAttempt(attemptId: string) {
    return table('cap-evaluations').find(r => r.attemptId === attemptId) ?? null;
  },
  async listForModule(moduleId: string) {
    return table('cap-evaluations').filter(r => r.moduleId === moduleId);
  },
};

// ── draftDb ──────────────────────────────────────────────────────────────────
// In-progress recipe drafts (v3 guided authoring). Visible to everyone holding the
// author role; persists until published or discarded.

export const localDraftDb = {
  async list(): Promise<RecipeDraft[]> {
    return [...table('cap-recipe-drafts')] as RecipeDraft[];
  },
  async get(draftId: string): Promise<RecipeDraft | null> {
    return (table('cap-recipe-drafts').find(d => d.draftId === draftId) as RecipeDraft) ?? null;
  },
  async put(draft: RecipeDraft) {
    const t = table('cap-recipe-drafts');
    const i = t.findIndex(d => d.draftId === draft.draftId);
    if (i >= 0) t[i] = draft; else t.push(draft);
    save();
  },
  async remove(draftId: string) {
    const t = table('cap-recipe-drafts');
    const i = t.findIndex(d => d.draftId === draftId);
    if (i >= 0) { t.splice(i, 1); save(); }
  },
};

// ── assetDb ──────────────────────────────────────────────────────────────────

export const localAssetDb = {
  async put(a: Record<string, any>) { table('cap-assets').push(a); save(); },
  async get(assetId: string) {
    return table('cap-assets').find((a: any) => a.assetId === assetId) ?? null;
  },
};

// ── answerKeyDb ──────────────────────────────────────────────────────────────
// Same contract as db/answerKeyDb.ts. Never returned to a student.

export const localAnswerKeyDb = {
  async get(moduleId: string) {
    const row = table('cap-answer-keys').find(r => r.moduleId === moduleId);
    return row ? JSON.parse(JSON.stringify(row)) : null;
  },
  async put(rec: Record<string, any>) {
    const t = table('cap-answer-keys');
    const i = t.findIndex(r => r.moduleId === rec.moduleId);
    if (i >= 0) t[i] = rec; else t.push(rec);
    save();
  },
};

// ── paramDb ──────────────────────────────────────────────────────────────────

export const localParamDb = {
  async getParams(moduleId: string, sapUsername: string): Promise<Record<string, string>> {
    const row = table('cap-params')
      .find(p => p.moduleId === moduleId && p.sapUsername === sapUsername);
    return { ...(row?.values ?? {}) };
  },
};

// ── simDb ────────────────────────────────────────────────────────────────────
// Local adapter behind db/simDb.ts's SimItemTable seam. Simulator state is
// {pk: learnerKey, sk: '<activityId>#<entity>'} items — same shape as the
// cap-sim-state DynamoDB table (see simDb.ts header).

export const localSimDb = {
  async get(pk: string, sk: string) {
    return table('cap-sim-state').find(i => i.pk === pk && i.sk === sk);
  },
  async query(pk: string, skPrefix?: string) {
    return table('cap-sim-state').filter(i =>
      i.pk === pk && (!skPrefix || String(i.sk).startsWith(skPrefix)));
  },
  async put(item: Item, opts?: { ifAbsent?: boolean }) {
    const t = table('cap-sim-state');
    const i = t.findIndex(x => x.pk === item.pk && x.sk === item.sk);
    if (i >= 0) {
      if (opts?.ifAbsent) return false;
      t[i] = item;
    } else t.push(item);
    save();
    return true;
  },
  async nextSeq(pk: string, sk: string, setIfAbsent?: Record<string, unknown>) {
    const t = table('cap-sim-state');
    let ctr = t.find(x => x.pk === pk && x.sk === sk);
    if (!ctr) { ctr = { pk, sk, n: 0 }; t.push(ctr); }
    ctr.n += 1;
    ctr.ttl = recordExpiry(SIM_STATE_TTL_DAYS)!;
    for (const [k, v] of Object.entries(setIfAbsent ?? {}))
      if (ctr[k] === undefined) ctr[k] = v;
    save();
    return { seq: ctr.n, attrs: ctr };
  },
  async deleteMany(keys: { pk: string; sk: string }[]) {
    const t = table('cap-sim-state');
    const drop = new Set(keys.map(k => `${k.pk}${k.sk}`));
    for (let i = t.length - 1; i >= 0; i--)
      if (drop.has(`${t[i].pk}${t[i].sk}`)) t.splice(i, 1);
    save();
  },
};

// ── ltiNonceDb ───────────────────────────────────────────────────────────────
// Same contract as db/ltiNonceDb.ts: the first use of a nonce wins. Expired rows are dropped as
// new ones arrive (DynamoDB's time-to-live does this in the deployed table).

export const localLtiNonceDb = {
  async consume(nonce: string, ttl: number) {
    const { createHash } = await import('crypto');
    const key = createHash('sha256').update(nonce).digest('hex');
    const t = table('cap-lti-nonces');
    const now = Math.floor(Date.now() / 1000);
    for (let i = t.length - 1; i >= 0; i--) if (t[i].ttl < now) t.splice(i, 1);
    if (t.some(r => r.nonce === key)) return false;
    t.push({ nonce: key, ttl });
    save();
    return true;
  },
};

// ── bindingDb ────────────────────────────────────────────────────────────────
// Which activity each Canvas placement opens (A7). Keyed platformKey+linkKey. Lock rows
// ("#activity|<context>|<activity>") mirror the DynamoDB version: one assignment per activity
// in a course.

const bindingLockKey = (linkKey: string, activityId: string) =>
  `#activity|${linkKey.split('|')[0]}|${encodeURIComponent(activityId)}`;

export const localBindingDb = {
  async get(platformKey: string, linkKey: string) {
    return table('cap-activity-bindings')
      .find(r => r.platformKey === platformKey && r.linkKey === linkKey) ?? null;
  },
  async noteSeen(platformKey: string, linkKey: string,
                 titles: { contextTitle?: string; resourceLinkTitle?: string }, now: string) {
    const t = table('cap-activity-bindings');
    let row = t.find(r => r.platformKey === platformKey && r.linkKey === linkKey);
    if (!row) { row = { platformKey, linkKey, firstSeenAt: now }; t.push(row); }
    row.lastSeenAt = now;
    if (titles.contextTitle !== undefined)      row.contextTitle = titles.contextTitle;
    if (titles.resourceLinkTitle !== undefined) row.resourceLinkTitle = titles.resourceLinkTitle;
    save();
  },
  async bind(platformKey: string, linkKey: string, activityId: string, by: string, now: string,
             opts: { mustExist: boolean; onlyIfUnbound: boolean; titles?: { contextTitle?: string; resourceLinkTitle?: string } }) {
    const t = table('cap-activity-bindings');
    let row = t.find(r => r.platformKey === platformKey && r.linkKey === linkKey);
    if (!row && opts.mustExist) return 'not_found';
    if (row?.activityId && opts.onlyIfUnbound) return 'already_bound';
    const old = row?.activityId;
    if (old === activityId) return 'ok';
    const lk = bindingLockKey(linkKey, activityId);
    const lock = t.find(r => r.platformKey === platformKey && r.linkKey === lk);
    if (lock && lock.holder !== linkKey) return 'taken';
    if (!row) {
      row = { platformKey, linkKey, firstSeenAt: now, lastSeenAt: now,
              ...(opts.titles?.contextTitle ? { contextTitle: opts.titles.contextTitle } : {}),
              ...(opts.titles?.resourceLinkTitle ? { resourceLinkTitle: opts.titles.resourceLinkTitle } : {}) };
      t.push(row);
    }
    Object.assign(row, { activityId, boundAt: now, boundBy: by });
    if (!lock) t.push({ platformKey, linkKey: lk, holder: linkKey });
    if (old) {
      const i = t.findIndex(r => r.platformKey === platformKey && r.linkKey === bindingLockKey(linkKey, old) && r.holder === linkKey);
      if (i >= 0) t.splice(i, 1);
    }
    save();
    return 'ok';
  },
  async unbind(platformKey: string, linkKey: string, by: string, now: string) {
    const t = table('cap-activity-bindings');
    const row = t.find(r => r.platformKey === platformKey && r.linkKey === linkKey);
    if (!row) return false;
    if (row.activityId) {
      const i = t.findIndex(r => r.platformKey === platformKey && r.linkKey === bindingLockKey(linkKey, row.activityId)
                                 && r.holder === linkKey);
      if (i >= 0) t.splice(i, 1);
    }
    delete row.activityId;
    Object.assign(row, { boundAt: now, boundBy: by });
    save();
    return true;
  },
  async list() {
    return table('cap-activity-bindings').filter(r => !String(r.linkKey).startsWith('#')).map(r => ({ ...r }));
  },
  async listForContext(platformKey: string, ctx: string) {
    return table('cap-activity-bindings')
      .filter(r => r.platformKey === platformKey && String(r.linkKey).startsWith(`${ctx}|`))
      .map(r => ({ ...r }));
  },
  async getTestCourse(platformKey: string, ctx: string) {
    const row = table('cap-activity-bindings')
      .find(r => r.platformKey === platformKey && r.linkKey === `#test|${ctx}`);
    return row?.testCourse === true ? { ...row } : null;
  },
  async setTestCourse(platformKey: string, ctx: string, on: boolean, by: string, now: string, contextTitle?: string) {
    const t = table('cap-activity-bindings');
    const i = t.findIndex(r => r.platformKey === platformKey && r.linkKey === `#test|${ctx}`);
    if (i >= 0) t.splice(i, 1);
    if (on) t.push({ platformKey, linkKey: `#test|${ctx}`, testCourse: true, setAt: now, setBy: by,
                     ...(contextTitle ? { contextTitle } : {}) });
    save();
  },
  async listTestCourses() {
    return table('cap-activity-bindings')
      .filter(r => String(r.linkKey).startsWith('#test|') && r.testCourse === true)
      .map(r => ({ ...r }));
  },
};

// ── completionDb ─────────────────────────────────────────────────────────────
// Durable per-learner-per-activity records (B3). Keyed learnerKey+activityId,
// same as the DynamoDB table's PK/SK.

export const localCompletionDb = {
  async get(learnerKey: string, activityId: string) {
    return table('cap-completions')
      .find(r => r.learnerKey === learnerKey && r.activityId === activityId) ?? null;
  },
  async put(record: Item) {
    const t = table('cap-completions');
    const i = t.findIndex(r => r.learnerKey === record.learnerKey && r.activityId === record.activityId);
    if (i >= 0) t[i] = record; else t.push(record);
    save();
  },
  async update(learnerKey: string, activityId: string, updates: Item) {
    const t = table('cap-completions');
    const i = t.findIndex(r => r.learnerKey === learnerKey && r.activityId === activityId);
    if (i < 0) return;
    t[i] = { ...t[i], ...updates };
    save();
  },
  async delete(learnerKey: string, activityId: string) {
    const t = table('cap-completions');
    const i = t.findIndex(r => r.learnerKey === learnerKey && r.activityId === activityId);
    if (i < 0) return;
    t.splice(i, 1);
    save();
  },
  async listNeedingGrade() {
    return table('cap-completions')
      .filter(r => r.gradeState === 'pending' || r.gradeState === 'failed');
  },
  async claimSurveyCompletion(learnerKey: string, activityId: string, ticketHash: string, at: string, ttl: number) {
    const t = table('cap-completions');
    let row = t.find(r => r.learnerKey === learnerKey && r.activityId === activityId);
    if (row?.surveyTicketHash) return row.surveyTicketHash === ticketHash ? 'same' as const : 'other' as const;
    if (row?.status === 'completed') return 'other' as const;
    if (!row) { row = { learnerKey, activityId }; t.push(row); }
    Object.assign(row, { status: 'completed', surveyTicketHash: ticketHash, completedAt: at, updatedAt: at,
                         lastResult: { score: 1, badgeAwarded: false }, ttl });
    save();
    return 'won' as const;
  },
};

// ── surveyTicketDb (WP7): hashed survey tickets ─────────────────────────────
export const localSurveyTicketDb = {
  async put(row: Item) {
    table('cap-survey-tickets').push(row);
    save();
  },
  async get(ticketHash: string) {
    return table('cap-survey-tickets').find(r => r.ticketHash === ticketHash) ?? null;
  },
};

// One-time launch codes (A3, launchCodeDb.ts). take() removes the row, so a code works once.
export const localLaunchCodeDb = {
  async put(row: Item) {
    table('cap-launch-codes').push(row);
    save();
  },
  async take(codeHash: string) {
    const rows = table('cap-launch-codes');
    const i = rows.findIndex(r => r.codeHash === codeHash);
    if (i === -1) return null;
    const [row] = rows.splice(i, 1);
    save();
    return row;
  },
};

export const LOCAL_DEMO_MODULE_ID = DEMO_MODULE_ID;
export type { CheckinResponse };
