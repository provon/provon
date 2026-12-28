import { describe, expect, it } from 'vitest';
import {
  buildHumanQuestionAnswer,
  decideQuestionResolution,
  parseQuestionAnswerProposal,
  parseQuestionPrompt,
  questionSearchQuery,
  renderQuestionAnswerText,
  renderQuestionPromptText,
  validateQuestionAnswer,
} from './resolution.js';
import type { QuestionEvidence, QuestionPrompt } from './questions.js';

const claudePrompt: QuestionPrompt = {
  items: [
    {
      text: 'Which package manager does this project use?',
      header: 'Package manager',
      options: [{ label: 'pnpm' }, { label: 'npm' }, { label: 'bun' }],
      multi_select: false,
    },
  ],
};

const freeTextPrompt: QuestionPrompt = {
  items: [{ text: 'What should the retry limit be?', options: [], multi_select: false }],
};

const evidence: QuestionEvidence[] = [
  {
    kind: 'memory',
    ref: 'mmem1',
    excerpt: 'Always use pnpm for this repository.',
    label: 'project_convention',
    confidence: 0.9,
  },
];

describe('parseQuestionPrompt', () => {
  it('normalizes a plain string into a single free-text item', () => {
    expect(parseQuestionPrompt('Which database should we use?')).toEqual({
      items: [{ text: 'Which database should we use?', options: [], multi_select: false }],
    });
  });

  it('normalizes the Claude AskUserQuestion shape', () => {
    const prompt = parseQuestionPrompt({
      questions: [
        {
          header: 'Package manager',
          question: 'Which package manager does this project use?',
          multiSelect: false,
          options: [{ label: 'pnpm', description: 'Fast, disk efficient' }, { label: 'npm' }],
        },
      ],
    });
    expect(prompt).toEqual({
      items: [
        {
          text: 'Which package manager does this project use?',
          header: 'Package manager',
          options: [{ label: 'pnpm', description: 'Fast, disk efficient' }, { label: 'npm' }],
          multi_select: false,
        },
      ],
    });
  });

  it('rejects empty prompts, duplicate option labels and out-of-bound shapes', () => {
    expect(parseQuestionPrompt('')).toBeNull();
    expect(parseQuestionPrompt({ questions: [] })).toBeNull();
    expect(
      parseQuestionPrompt({
        questions: [{ question: 'Pick one', options: [{ label: 'a' }, { label: 'a' }] }],
      }),
    ).toBeNull();
    expect(parseQuestionPrompt({ text: 'x'.repeat(4_001) })).toBeNull();
  });
});

describe('answer rendering and validation', () => {
  it('renders a selected option label for a single question', () => {
    const text = renderQuestionAnswerText(claudePrompt, [
      { index: 0, selected: ['pnpm'], text: null },
    ]);
    expect(text).toBe('pnpm');
  });

  it('renders a custom text beside the selection', () => {
    const text = renderQuestionAnswerText(freeTextPrompt, [{ index: 0, selected: [], text: '3' }]);
    expect(text).toBe('3');
  });

  it('renders multi-part answers with headers', () => {
    const prompt: QuestionPrompt = {
      items: [
        {
          text: 'Which package manager?',
          header: 'Package manager',
          options: [{ label: 'pnpm' }, { label: 'npm' }],
          multi_select: false,
        },
        {
          text: 'Which CI?',
          header: 'CI',
          options: [{ label: 'GitHub' }, { label: 'GitLab' }],
          multi_select: false,
        },
      ],
    };
    const text = renderQuestionAnswerText(prompt, [
      { index: 0, selected: ['pnpm'], text: null },
      { index: 1, selected: ['GitHub'], text: null },
    ]);
    expect(text).toBe('Package manager: pnpm\nCI: GitHub');
  });

  it('rejects an option the asker did not offer', () => {
    expect(
      validateQuestionAnswer(claudePrompt, {
        items: [{ index: 0, selected: ['yarn'], text: null }],
        text: 'yarn',
      }),
    ).toContain('not offered');
  });

  it('rejects multiple selections for a single-select question', () => {
    expect(
      validateQuestionAnswer(claudePrompt, {
        items: [{ index: 0, selected: ['pnpm', 'npm'], text: null }],
        text: 'pnpm, npm',
      }),
    ).toContain('only one option');
  });

  it('rejects an unanswered free-text question', () => {
    expect(
      validateQuestionAnswer(freeTextPrompt, {
        items: [{ index: 0, selected: [], text: null }],
        text: '',
      }),
    ).toContain('requires an answer');
  });
});

describe('buildHumanQuestionAnswer', () => {
  it('maps exact option text onto the offered label', () => {
    const result = buildHumanQuestionAnswer(claudePrompt, { text: 'PNPM' });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.answer.items[0]).toEqual({ index: 0, selected: ['pnpm'], text: null });
    expect(result.answer.text).toBe('pnpm');
  });

  it('keeps a custom answer as free text', () => {
    const result = buildHumanQuestionAnswer(claudePrompt, { text: 'yarn classic' });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.answer.items[0]).toEqual({ index: 0, selected: [], text: 'yarn classic' });
  });

  it('rejects plain text for a multi-part question', () => {
    const prompt: QuestionPrompt = {
      items: [
        { text: 'One?', options: [{ label: 'a' }], multi_select: false },
        { text: 'Two?', options: [{ label: 'b' }], multi_select: false },
      ],
    };
    expect(buildHumanQuestionAnswer(prompt, { text: 'a' }).ok).toBe(false);
    expect(
      buildHumanQuestionAnswer(prompt, {
        items: [
          { index: 0, selected: ['a'], text: null },
          { index: 1, selected: ['b'], text: null },
        ],
      }).ok,
    ).toBe(true);
  });
});

describe('parseQuestionAnswerProposal', () => {
  it('parses a fenced JSON proposal', () => {
    const proposal = parseQuestionAnswerProposal(`\`\`\`json
      {"answerable": true, "confidence": 0.92, "answers": [{"index": 0, "selected": ["pnpm"]}], "reason": "project convention"}
    \`\`\``);
    expect(proposal).toEqual({
      answerable: true,
      confidence: 0.92,
      answers: [{ index: 0, selected: ['pnpm'], text: null }],
      reason: 'project convention',
      escalation_reason: null,
    });
  });

  it('keeps an explicit abstention reason', () => {
    const proposal = parseQuestionAnswerProposal(
      '{"answerable": false, "confidence": 0, "reason": "sources disagree", "escalation_reason": "conflicting_evidence"}',
    );
    expect(proposal?.answerable).toBe(false);
    expect(proposal?.escalation_reason).toBe('conflicting_evidence');
  });

  it('returns null for unreadable payloads', () => {
    expect(parseQuestionAnswerProposal('not json')).toBeNull();
    expect(parseQuestionAnswerProposal('{"confidence": 0.9}')).toBeNull();
    expect(parseQuestionAnswerProposal('{"answerable": true}')).toBeNull();
  });
});

describe('decideQuestionResolution', () => {
  it('answers when evidence and a confident valid proposal agree', () => {
    const decision = decideQuestionResolution({
      prompt: claudePrompt,
      evidence,
      proposal: {
        answerable: true,
        confidence: 0.9,
        answers: [{ index: 0, selected: ['pnpm'], text: null }],
        reason: 'repo uses pnpm',
        escalation_reason: null,
      },
    });
    expect(decision.outcome).toBe('answer');
    if (decision.outcome !== 'answer') return;
    expect(decision.answer.text).toBe('pnpm');
    expect(decision.evidence).toHaveLength(1);
  });

  it('escalates with no_evidence before considering the proposal', () => {
    const decision = decideQuestionResolution({
      prompt: claudePrompt,
      evidence: [],
      proposal: {
        answerable: true,
        confidence: 0.99,
        answers: [{ index: 0, selected: ['pnpm'], text: null }],
        reason: null,
        escalation_reason: null,
      },
    });
    expect(decision).toMatchObject({ outcome: 'escalate', reason: 'no_evidence' });
  });

  it('escalates an abstention with its reason and detail', () => {
    const decision = decideQuestionResolution({
      prompt: claudePrompt,
      evidence,
      proposal: {
        answerable: false,
        confidence: 0.2,
        answers: [],
        reason: 'Convention only names formatting.',
        escalation_reason: 'insufficient_context',
      },
    });
    expect(decision).toMatchObject({
      outcome: 'escalate',
      reason: 'insufficient_context',
      detail: 'Convention only names formatting.',
    });
  });

  it('escalates low confidence and invalid answers', () => {
    expect(
      decideQuestionResolution({
        prompt: claudePrompt,
        evidence,
        proposal: {
          answerable: true,
          confidence: 0.5,
          answers: [{ index: 0, selected: ['pnpm'], text: null }],
          reason: null,
          escalation_reason: null,
        },
      }),
    ).toMatchObject({ outcome: 'escalate', reason: 'low_confidence' });

    expect(
      decideQuestionResolution({
        prompt: claudePrompt,
        evidence,
        proposal: {
          answerable: true,
          confidence: 0.95,
          answers: [{ index: 0, selected: ['yarn'], text: null }],
          reason: null,
          escalation_reason: null,
        },
      }),
    ).toMatchObject({ outcome: 'escalate', reason: 'invalid_answer' });
  });

  it('honours a caller-supplied confidence threshold', () => {
    const decision = decideQuestionResolution({
      prompt: claudePrompt,
      evidence,
      proposal: {
        answerable: true,
        confidence: 0.6,
        answers: [{ index: 0, selected: ['pnpm'], text: null }],
        reason: null,
        escalation_reason: null,
      },
      policy: { min_confidence: 0.5 },
    });
    expect(decision.outcome).toBe('answer');
  });
});

describe('prompt text helpers', () => {
  it('joins question texts and builds a search query from options', () => {
    expect(renderQuestionPromptText(claudePrompt)).toBe(
      'Which package manager does this project use?',
    );
    const query = questionSearchQuery(claudePrompt);
    expect(query).toContain('Package manager');
    expect(query).toContain('pnpm');
    expect(query).toContain('bun');
  });
});
