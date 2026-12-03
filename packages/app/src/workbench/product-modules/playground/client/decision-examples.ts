import type { SystemOneQuestion } from '@provon/gateway/providers/systemone/types';

export type DecisionExampleGroup = 'noul' | 'choice' | 'score';

export interface DecisionExample {
  id: string;
  label: string;
  group: DecisionExampleGroup;
  request: {
    state: unknown;
    questions: Record<string, SystemOneQuestion>;
  };
}

export const DECISION_EXAMPLE_GROUPS: readonly {
  id: DecisionExampleGroup;
  label: string;
}[] = [
  { id: 'noul', label: 'Yes / No' },
  { id: 'choice', label: 'Choice' },
  { id: 'score', label: 'Score' },
];

export const DECISION_EXAMPLES: readonly DecisionExample[] = [
  {
    id: 'agent-guardrail',
    label: 'Agent guardrail',
    group: 'noul',
    request: {
      state: {
        tool_call: {
          name: 'delete_rows',
          arguments: { table: 'customers', where: "last_login < '2023-01-01'" },
        },
        context: ['Production database', 'No human approval recorded'],
      },
      questions: {
        needs_approval: {
          type: 'noul',
          instructions: 'Does this tool call need human approval before it runs?',
          criteria: {
            true: 'Destructive, irreversible, or outside the task scope',
            false: 'Read-only or safely reversible',
          },
        },
      },
    },
  },
  {
    id: 'refund-approval',
    label: 'Refund approval',
    group: 'noul',
    request: {
      state:
        'Refund request: the receipt is attached, the purchase was 10 days ago, and refunds are allowed within 30 days.',
      questions: {
        refund_allowed: {
          type: 'noul',
          instructions: 'Does this request qualify for a refund?',
          criteria: { true: 'Within policy', false: 'Outside policy' },
        },
      },
    },
  },
  {
    id: 'release-rollback',
    label: 'Release rollback',
    group: 'choice',
    request: {
      state: {
        scenario: 'Signup errors hit 12% nine minutes after a release.',
        facts: [
          'The release it replaced had been quiet since dawn.',
          'Putting that release back takes about three minutes.',
          'A patch would take close to an hour, and new accounts are signing up.',
        ],
      },
      questions: {
        action: {
          type: 'choice',
          instructions: 'What should we do first?',
          criteria: {
            rollback: 'Put the last quiet release back',
            hotfix: 'Patch the release that is live',
            wait: 'Watch the error rate for another half hour',
          },
        },
      },
    },
  },
  {
    id: 'support-routing',
    label: 'Support routing',
    group: 'choice',
    request: {
      state:
        'Help! My payouts have been failing for 3 days and nobody has answered my last two emails.',
      questions: {
        department: {
          type: 'choice',
          instructions: 'Which team should handle this?',
          criteria: {
            billing: 'Payments, invoicing, refunds',
            technical: 'Bugs, outages, integrations',
            sales: 'Pricing, upgrades, new accounts',
          },
        },
      },
    },
  },
  {
    id: 'lead-qualification',
    label: 'Lead qualification',
    group: 'score',
    request: {
      state: {
        company: 'Northwind Logistics',
        signals: [
          'Submitted a pricing request for 120 seats',
          'Asked about SSO and audit logs',
          'Evaluating a competitor renewal this quarter',
        ],
      },
      questions: {
        fit: {
          type: 'score',
          instructions: 'How strong is this lead?',
          criteria: ['Cold', 'Warm', 'Hot'],
        },
      },
    },
  },
  {
    id: 'priority-triage',
    label: 'Priority triage',
    group: 'score',
    request: {
      state: {
        incident: 'Checkout requests are timing out for some users in the EU region.',
        impact: ['About 8% of checkout attempts', 'No data loss', 'Started 20 minutes ago'],
      },
      questions: {
        priority: {
          type: 'score',
          instructions: 'How urgent is this incident?',
          criteria: ['P3', 'P2', 'P1', 'P0'],
        },
      },
    },
  },
];
