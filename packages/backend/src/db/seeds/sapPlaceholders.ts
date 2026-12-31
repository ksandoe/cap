/**
 * sapPlaceholders.ts — placeholder versions of the five real-SAP activities
 * (docs/decisions/2027-01-sap-webgui-activities.md).
 *
 * The pilot runs every SAP activity in the real SAP WebGUI, framed beside the steps: Navigation,
 * Sales Process, Shipping Process, Billing Process and Integrated Fulfillment. These placeholders
 * let the whole flow be tried end to end (launch, check-in, SAP frame, checkpoints, conversation,
 * grade) before the real content is written. Every step's wording is a placeholder; the
 * exercise content is Parand's.
 *
 * The answer keys below are PLACEHOLDERS too, made up so the checkpoints can be tried. This
 * repository is public: the real answers never go in it. They are written to cap-answer-keys
 * directly (infra/aws-setup.md), until the admin app can edit them.
 */
import type { CheckinQuestion, ContentBlock, ModuleStep, Recipe } from '@cap/shared';
import type { AnswerKeyRecord } from '../answerKeyDb';

export const SAP_PLACEHOLDER_MODULE_IDS = [
  'sap-navigation', 'sap-sales-process', 'sap-shipping-process',
  'sap-billing-process', 'sap-integrated-fulfillment',
] as const;

type Seed = Omit<Recipe, 'recipeId' | 'version' | 'isActive' | 'createdAt' | 'updatedAt'>;

const PLACEHOLDER = '<p><em>Placeholder wording — the real instructions replace this.</em></p>';

// ── shared pieces ─────────────────────────────────────────────────────────────

/** The first step of every activity: the browser, and signing in to SAP in the frame. */
function startStep(): ModuleStep {
  return {
    stepId: 'st-start', stepNumber: 1, title: 'Before you start',
    description: 'Open SAP beside these instructions and sign in.',
    outcomeTagIndices: [], understandingNote: '',
    blocks: [
      { blockId: 'b-start-browser', type: 'rich_text', title: 'Use Chrome',
        body: '<p>Use <strong>Google Chrome</strong> in a normal window for this activity. ' +
              'Don\'t use an Incognito window: SAP can\'t keep you signed in there.</p>' +
              '<p>SAP appears on the right. You can keep it open while you move through the steps.</p>' },
      { blockId: 'b-start-signin', type: 'guided_tool', title: 'Sign in to SAP', tool: 'sap_webgui',
        layout: 'stacked', isGate: false, instructions: [
          { instructionId: 'i-start-1', text: 'Sign in to SAP on the right with the SAP user and password you were given.' },
          { instructionId: 'i-start-2', text: 'If SAP shows a blank page or won\'t sign you in, use "Open SAP in a new tab" above it, and come back to this tab to follow the steps.' },
        ] },
    ],
  };
}

function step(n: number, id: string, title: string, description: string, blocks: ContentBlock[]): ModuleStep {
  return { stepId: id, stepNumber: n, title, description, blocks, outcomeTagIndices: [], understandingNote: '' };
}

/** A guided-tool block of instructions for the framed SAP WebGUI. */
function sapSteps(blockId: string, title: string, lines: string[]): ContentBlock {
  return { blockId, type: 'guided_tool', title, tool: 'sap_webgui', layout: 'stacked', isGate: true,
    instructions: lines.map((text, i) => ({ instructionId: `${blockId}-${i + 1}`, text })) };
}

const placeholderText = (blockId: string): ContentBlock =>
  ({ blockId, type: 'rich_text', body: PLACEHOLDER });

function checkin(topic: string): CheckinQuestion[] {
  return [
    { questionKey: 'software_experience', theme: 'past', responseType: 'multiple_choice',
      questionText: 'How much have you used business software, such as an ERP system (SAP, Oracle, NetSuite)?',
      options: ['Never', 'A little', 'Regularly'] },
    { questionKey: 'topic_familiarity', theme: 'present', responseType: 'likert',
      questionText: `How familiar are you with ${topic}?`,
      options: ['1 - Not at all familiar', '2', '3 - Somewhat familiar', '4', '5 - Very familiar'] },
    { questionKey: 'future_use', theme: 'future', responseType: 'short_text',
      questionText: 'Where might you use what you learn in this activity, such as another course, an internship or a job?' },
  ];
}

const common = {
  probingRules: [
    { trigger: 'Student describes a step without explaining its purpose',
      followUp: 'Ask why that step exists in the business process, and what would be lost without it.' },
    { trigger: 'Student mentions an SAP message, warning or something unexpected',
      followUp: 'Ask what the message was telling them and how they decided what to do next.' },
  ],
  vagueAnswerTriggers: ['I just followed the instructions', 'it was fine', 'I clicked through'],
};

// ── the five activities ───────────────────────────────────────────────────────

const navigation: Seed = {
  moduleId: 'sap-navigation', moduleTitle: 'SAP Navigation',
  moduleDescription: 'A scavenger hunt through SAP: find your way around the menu, open transactions, and read what the screens show. (Placeholder.)',
  learningOutcomes: [
    'Find your way around the SAP Easy Access menu.',
    'Open a transaction by its code and recognize the screen it opens.',
  ],
  keyConcepts: [
    { term: 'Transaction code', definition: 'A short code, such as VA03, that opens an SAP screen directly.' },
    { term: 'SAP Easy Access menu', definition: 'The folder tree SAP shows after sign-in, grouping transactions by business area.' },
  ],
  checkinQuestions: checkin('finding your way around an enterprise system such as SAP'),
  steps: [
    startStep(),
    step(2, 'st-nav-menu', 'The SAP menu', 'Explore the SAP Easy Access menu.', [
      placeholderText('b-nav-menu-intro'),
      sapSteps('b-nav-menu-sap', 'Explore the menu', [
        'Look at the folders in the SAP Easy Access menu on the left of the SAP screen.',
        'Open the folders until you find the sales transactions.',
      ]),
      { blockId: 'cp-nav-menu', type: 'checkpoint', title: 'Where the sales transactions are',
        prompt: 'Which top-level folder of the SAP Easy Access menu holds the sales transactions?',
        answerType: 'choice', options: [
          { optionId: 'accounting', label: 'Accounting' },
          { optionId: 'logistics', label: 'Logistics' },
          { optionId: 'human-resources', label: 'Human Resources' },
          { optionId: 'tools', label: 'Tools' },
        ] },
    ]),
    step(3, 'st-nav-tcode', 'Transaction codes', 'Open a screen by its transaction code.', [
      placeholderText('b-nav-tcode-intro'),
      sapSteps('b-nav-tcode-sap', 'Use the command field', [
        'Type VA03 in the command field at the top of the SAP screen and press Enter.',
        'Read the title of the screen that opens.',
      ]),
      { blockId: 'cp-nav-screen', type: 'checkpoint', title: 'The screen title',
        prompt: 'What is the title of the screen that VA03 opens?', answerType: 'text' },
    ]),
    step(4, 'st-nav-back', 'Getting back', 'Return to where you started.', [
      placeholderText('b-nav-back-intro'),
      sapSteps('b-nav-back-sap', 'Go back', [
        'Use the Back button until you are at the SAP Easy Access menu again.',
      ]),
      { blockId: 'cp-nav-tcode', type: 'checkpoint', title: 'Which code',
        prompt: 'Which transaction code displays an existing sales order?',
        answerType: 'choice', options: [
          { optionId: 'va01', label: 'VA01' },
          { optionId: 'va02', label: 'VA02' },
          { optionId: 'va03', label: 'VA03' },
        ] },
    ]),
  ],
  ...common,
};

const sales: Seed = {
  moduleId: 'sap-sales-process', moduleTitle: 'Sales Process',
  moduleDescription: 'Work the SAP sales document flow — inquiry, quotation and sales order — and see how data carries forward. (Placeholder.)',
  learningOutcomes: [
    'Describe how inquiries, quotations and sales orders are connected in the SAP sales process.',
    'Complete the inquiry-to-sales-order process in SAP.',
  ],
  keyConcepts: [
    { term: 'Inquiry', definition: 'A non-binding request from a customer for pricing and availability.' },
    { term: 'Quotation', definition: 'A binding offer to the customer with prices, quantities and validity dates.' },
    { term: 'Sales order', definition: 'A confirmed agreement to deliver; it references the quotation.' },
  ],
  checkinQuestions: checkin('sales processes such as quoting a customer or entering an order'),
  steps: [
    startStep(),
    step(2, 'st-sales-docs', 'Inquiry, quotation and sales order', 'Create the three sales documents, each with reference to the one before.', [
      placeholderText('b-sales-intro'),
      sapSteps('b-sales-sap', 'Create the documents', [
        'Create an inquiry (VA11).',
        'Create a quotation with reference to your inquiry (VA21).',
        'Create a sales order with reference to your quotation (VA01).',
        'Note the sales order number shown at the bottom of the screen.',
      ]),
    ]),
    step(3, 'st-sales-check', 'Check your sales order', 'Read the net value of your sales order.', [
      sapSteps('b-sales-check-sap', 'Display your sales order', [
        'Open your sales order (VA03) and find its net value.',
      ]),
      { blockId: 'cp-sales-net', type: 'checkpoint', title: 'Net value of your sales order',
        prompt: 'What is the net value of your sales order?', answerType: 'number', unit: 'USD' },
    ]),
  ],
  ...common,
};

const shipping: Seed = {
  moduleId: 'sap-shipping-process', moduleTitle: 'Shipping Process',
  moduleDescription: 'Deliver a sales order in SAP: create the outbound delivery, pick, and post the goods issue. (Placeholder.)',
  learningOutcomes: [
    'Describe how an outbound delivery follows from a sales order.',
    'Complete delivery, picking and goods issue in SAP.',
  ],
  keyConcepts: [
    { term: 'Outbound delivery', definition: 'The document that starts shipping the goods on a sales order.' },
    { term: 'Goods issue', definition: 'Posting that the goods have left the warehouse; inventory goes down.' },
  ],
  checkinQuestions: checkin('how companies ship goods to customers'),
  steps: [
    startStep(),
    step(2, 'st-ship-docs', 'Deliver the order', 'Create the delivery, pick the goods and post the goods issue.', [
      placeholderText('b-ship-intro'),
      sapSteps('b-ship-sap', 'Ship the goods', [
        'Create an outbound delivery for your sales order (VL01N).',
        'Pick the goods.',
        'Post the goods issue.',
      ]),
    ]),
    step(3, 'st-ship-check', 'Check your delivery', 'Read a value from your delivery.', [
      sapSteps('b-ship-check-sap', 'Display your delivery', [
        'Open your delivery (VL03N) and find the value the question asks for.',
      ]),
      { blockId: 'cp-ship-value', type: 'checkpoint', title: 'Your delivery',
        prompt: 'What is the total weight of your delivery?', answerType: 'number', unit: 'KG' },
    ]),
  ],
  ...common,
};

const billing: Seed = {
  moduleId: 'sap-billing-process', moduleTitle: 'Billing Process',
  moduleDescription: 'Bill a delivered order in SAP and record the customer\'s payment. (Placeholder.)',
  learningOutcomes: [
    'Describe how a billing document follows from a delivery.',
    'Create a billing document and post the customer\'s payment in SAP.',
  ],
  keyConcepts: [
    { term: 'Billing document', definition: 'The invoice to the customer, created from the delivery.' },
    { term: 'Incoming payment', definition: 'Posting the customer\'s payment against the open invoice.' },
  ],
  checkinQuestions: checkin('how companies invoice customers and record payments'),
  steps: [
    startStep(),
    step(2, 'st-bill-docs', 'Bill the order', 'Create the billing document and post the payment.', [
      placeholderText('b-bill-intro'),
      sapSteps('b-bill-sap', 'Bill and collect', [
        'Create a billing document for your delivery (VF01).',
        'Post the customer\'s incoming payment.',
      ]),
    ]),
    step(3, 'st-bill-check', 'Check your billing document', 'Read the net value of your billing document.', [
      sapSteps('b-bill-check-sap', 'Display your billing document', [
        'Open your billing document (VF03) and find its net value.',
      ]),
      { blockId: 'cp-bill-net', type: 'checkpoint', title: 'Net value of your billing document',
        prompt: 'What is the net value of your billing document?', answerType: 'number', unit: 'USD' },
    ]),
  ],
  ...common,
};

const fulfillment: Seed = {
  moduleId: 'sap-integrated-fulfillment', moduleTitle: 'Integrated Fulfillment',
  moduleDescription: 'Run the whole order-to-cash process in SAP, then report on it in an Excel workbook. (Placeholder.)',
  learningOutcomes: [
    'Run the order-to-cash process from sales order to payment in SAP.',
    'Explain how the sales, shipping and billing documents connect.',
  ],
  keyConcepts: [
    { term: 'Order to cash', definition: 'The whole fulfillment process: sales order, delivery, billing and payment.' },
    { term: 'Document flow', definition: 'The linked chain of documents SAP keeps for one order.' },
  ],
  checkinQuestions: checkin('the whole process from a customer\'s order to their payment'),
  steps: [
    startStep(),
    step(2, 'st-ful-process', 'Order to cash', 'Run the whole process in SAP.', [
      placeholderText('b-ful-intro'),
      sapSteps('b-ful-sap', 'Run the process', [
        'Create the sales order.',
        'Deliver it and post the goods issue.',
        'Bill it and post the payment.',
        'Display the document flow.',
      ]),
    ]),
    step(3, 'st-ful-workbook', 'Your workbook', 'Report on your process in the Excel workbook.', [
      { blockId: 'b-ful-workbook', type: 'rich_text', title: 'Upload your workbook',
        body: PLACEHOLDER + '<p>In the finished activity you upload your Excel workbook here, with the row ' +
              'the instructions ask for highlighted. Uploading is not built yet.</p>' },
    ]),
  ],
  ...common,
};

export const SAP_PLACEHOLDER_RECIPES: Seed[] = [navigation, sales, shipping, billing, fulfillment];

/** PLACEHOLDER answers, made up for trying the checkpoints. Real answers never go in this repository. */
export const SAP_PLACEHOLDER_ANSWER_KEYS: Omit<AnswerKeyRecord, 'updatedAt'>[] = [
  { moduleId: 'sap-navigation', updatedBy: 'seed', answers: {
    'cp-nav-menu':   { type: 'choice', optionId: 'logistics' },
    'cp-nav-screen': { type: 'text', accept: ['Display Sales Order: Initial Screen', 'Display Sales Order'] },
    'cp-nav-tcode':  { type: 'choice', optionId: 'va03' },
  } },
  { moduleId: 'sap-sales-process',    updatedBy: 'seed', answers: { 'cp-sales-net':   { type: 'number', value: 1000 } } },
  { moduleId: 'sap-shipping-process', updatedBy: 'seed', answers: { 'cp-ship-value':  { type: 'number', value: 100, tolerance: 0.5 } } },
  { moduleId: 'sap-billing-process',  updatedBy: 'seed', answers: { 'cp-bill-net':    { type: 'number', value: 1000 } } },
];
