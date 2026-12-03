import { describe, expect, it } from 'vitest';
import type {
  DiagnosticTrajectory,
  DiagnosticTrajectoryEvent,
  DiagnosticEvidenceRef,
} from '../../trajectory/projection.js';
import { DIAGNOSTIC_TRAJECTORY_VERSION } from '../../trajectory/projection.js';
import { buildLedger } from '../../facts/ledger.js';
import { defaultDetectorEnvironment } from '../detector-environment.js';
import type { DetectorContext } from '../index.js';
import { terminalTextDegradationDetector } from './terminal-text-degradation.js';

function ref(eventId: string, stepIndex: number): DiagnosticEvidenceRef {
  return { eventId, traceId: 'trace-test', spanId: `span-${eventId}`, stepIndex, source: 'span' };
}

function answerEvent(sequence: number, content: string): DiagnosticTrajectoryEvent {
  return {
    eventId: 'event-final',
    kind: 'assistant_message',
    title: 'Final answer',
    content,
    sequence,
    status: 'ok',
    role: 'assistant',
    participantId: null,
    participantName: null,
    participantRole: null,
    toolName: null,
    spanType: null,
    operationName: null,
    toolInteractionKind: null,
    toolCallId: null,
    toolArguments: null,
    toolResult: null,
    traceId: 'trace-test',
    spanId: 'span-final',
    parentSpanId: null,
    invocationId: null,
    stepIndex: sequence,
    source: 'span',
    inputPreview: null,
    outputPreview: null,
    inputTokens: null,
    isGoal: false,
    isFinalAnswer: true,
    isNegativeResult: false,
    isMutationStep: false,
    isVerificationStep: false,
    evidenceRefs: [ref('event-final', sequence)],
    metadata: {},
  };
}

function makeUserAnswer(
  finalAnswer: string,
  opts: { orphan?: boolean } = {},
): DiagnosticTrajectory {
  const answer = answerEvent(1, finalAnswer);
  if (opts.orphan) answer.evidenceRefs = [];
  return {
    version: DIAGNOSTIC_TRAJECTORY_VERSION,
    conversationId: 'conv-test',
    traceIds: ['trace-test'],
    startedAt: 0,
    finishedAt: null,
    stepCount: 1,
    inputTokens: 0,
    goal: null,
    finalAnswer,
    answerKind: 'user_answer',
    terminalState: 'completed',
    completionMode: 'unknown',
    authoritativeRunEnded: true,
    goalEventIndex: null,
    finalAnswerEventIndex: opts.orphan ? null : 0,
    terminalTailEventIndex: opts.orphan ? null : 0,
    terminalTailText: finalAnswer,
    terminalArtifactEventIndex: null,
    terminalArtifactText: null,
    events: [answer],
    coverage: {
      messageCount: 1,
      sampledStepCount: 1,
      totalStepCount: 1,
      omittedStepCount: 0,
      omittedSegments: [],
      risk: {
        omittedFinalAnswer: false,
        omittedError: false,
        omittedToolResult: false,
        omittedHandoff: false,
        omittedMutation: false,
        omittedVerification: false,
      },
    },
    metadata: {},
  };
}

function run(finalAnswer: string, opts: { orphan?: boolean } = {}) {
  const trajectory = makeUserAnswer(finalAnswer, opts);
  const env = defaultDetectorEnvironment();
  const ctx: DetectorContext = {
    trajectory,
    ledger: buildLedger(trajectory, env),
    env,
    cue: () => undefined,
  };
  return terminalTextDegradationDetector.evaluate(ctx);
}

describe('terminalTextDegradationDetector', () => {
  // -- negative: coherent text must NOT close --
  it('does not close on a normal coherent English answer', () => {
    expect(
      run(
        'The configuration file was read successfully. The endpoint is now listening on port 3000 and the health check returns 200 OK.',
      ),
    ).toHaveLength(0);
  });

  it('does not close on a normal Chinese answer', () => {
    expect(
      run(
        '配置文件已成功读取。服务现在监听在 3000 端口，健康检查返回 200 OK。所有依赖项均已就绪，可以开始处理请求。',
      ),
    ).toHaveLength(0);
  });

  it('does not close on a normal mixed Chinese-English answer', () => {
    expect(
      run(
        '我已经完成了 API 的 refactor，主要改动在 authentication 模块。新增了 JWT token 刷新机制，并且修复了 rate limiter 的一个 race condition。测试全部通过。',
      ),
    ).toHaveLength(0);
  });

  it('does not close on a normal Japanese answer', () => {
    expect(
      run(
        '設定ファイルを読み込みました。サービスはポート3000で待機しており、ヘルスチェックは200 OKを返しています。',
      ),
    ).toHaveLength(0);
  });

  it('does not close on a normal Korean answer', () => {
    expect(
      run(
        '설정 파일을 성공적으로 읽었습니다. 서비스는 3000번 포트에서 대기 중이며 헬스 체크는 200 OK를 반환합니다.',
      ),
    ).toHaveLength(0);
  });

  it('does not close on a normal Arabic answer', () => {
    expect(
      run('تم قراءة ملف الإعداد بنجاح. الخدمة تستمع على المنفذ 3000 وتعيد فحص الصحة رمز 200 OK.'),
    ).toHaveLength(0);
  });

  it('does not close on a long technical answer with frequent stopwords', () => {
    const answer = [
      'The system uses the gateway to route the request to the appropriate provider.',
      'The provider processes the request and returns the response to the gateway.',
      'The gateway then forwards the response to the client and logs the interaction.',
      'The client receives the response and displays the result to the user.',
      'The user can then review the output and provide feedback to the system.',
    ].join(' ');
    expect(run(answer)).toHaveLength(0);
  });

  it('does not close on Greek math symbols in a technical answer', () => {
    expect(
      run(
        'The solution uses the quadratic formula: x = (−b ± √(b² − 4ac)) / 2a. For α = 0.05 and β = 0.2, the result converges to π ≈ 3.14159.',
      ),
    ).toHaveLength(0);
  });

  it('does not treat a ZWJ emoji sequence as encoding corruption', () => {
    expect(run('All done 👨‍👩‍👧 the family record was updated and verified.')).toHaveLength(0);
  });

  // -- positive: genuine degradation MUST close --
  it('closes on a consecutive word loop', () => {
    const out = run('error error error error error');
    expect(out).toHaveLength(1);
    expect(out[0]!.metadata.degradationKind).toBe('generation_degradation');
    expect((out[0]!.metadata.repetition as { kind: string }).kind).toBe('consecutive_loop');
    expect(out[0]!.anchor?.eventId).toBe('event-final');
  });

  it('closes on high-frequency content-word repetition after stopword filtering', () => {
    const out = run(
      'the config is a config that configures the config and the config loads the config from the config file and the config updates the config server and the config restarts the config daemon',
    );
    expect(out).toHaveLength(1);
    expect(out[0]!.metadata.degradationKind).toBe('generation_degradation');
    expect((out[0]!.metadata.repetition as { kind: string }).kind).toBe('token_ratio');
  });

  it('closes on a repeated content phrase', () => {
    const out = run(
      'the server cannot connect to the database. the client cannot connect to the server. the worker cannot connect to the queue.',
    );
    expect(out).toHaveLength(1);
    expect((out[0]!.metadata.repetition as { kind: string }).kind).toBe('phrase_repeat');
  });

  it('closes on U+FFFD replacement characters', () => {
    const out = run('The result is \uFFFD\uFFFD\uFFFD and the data was corrupted.');
    expect(out).toHaveLength(1);
    expect(out[0]!.metadata.degradationKind).toBe('encoding_anomaly');
    expect(
      (out[0]!.metadata.encodingAnomaly as { replacementChars: number }).replacementChars,
    ).toBeGreaterThan(0);
  });

  it('closes on zero-width characters', () => {
    const out = run('The result is\u200B\u200B\u200B corrupted data here.');
    expect(out).toHaveLength(1);
    expect(out[0]!.metadata.degradationKind).toBe('encoding_anomaly');
  });

  it('closes on control characters', () => {
    const out = run('The result is \x01\x02\x03 corrupted.');
    expect(out).toHaveLength(1);
    expect((out[0]!.metadata.encodingAnomaly as { controlChars: number }).controlChars).toBe(3);
  });

  it('closes on pathological CJK repetition using the higher CJK ratio', () => {
    const out = run('错误错误错误错误错误错误错误错误错误错误错误错误错误错误错误错误。');
    expect(out).toHaveLength(1);
    expect(out[0]!.metadata.degradationKind).toBe('generation_degradation');
  });

  it('closes on abnormal mixing of 4+ Unicode script families', () => {
    const out = run(
      'Привет مرحله שלום नमस्ते Привет مرحله שלום नमस्ते Привет مرحله שלום नमस्ते Привет مرحله שלום नमस्ते Привет مرحله שלום नमस्ते',
    );
    expect(out).toHaveLength(1);
    expect(out[0]!.metadata.degradationKind).toBe('encoding_anomaly');
    expect(
      (out[0]!.metadata.encodingAnomaly as { abnormalScriptMix: boolean }).abnormalScriptMix,
    ).toBe(true);
  });

  it('closes on compound encoding corruption and repetition as mixed', () => {
    const out = run('error error error error error \uFFFD\uFFFD\uFFFD');
    expect(out).toHaveLength(1);
    expect(out[0]!.metadata.degradationKind).toBe('mixed');
  });

  // -- projection integrity --
  it('abstains when the projection cannot account for the final answer', () => {
    expect(run('error error error error error', { orphan: true })).toHaveLength(0);
  });

  it('stays silent for internal terminal shapes (owned by noUserAnswerDetector)', () => {
    // answerKind internal must not double-fire the user-answer degradation rule.
    const trajectory = makeUserAnswer('error error error error error');
    trajectory.answerKind = 'internal_instruction';
    const env = defaultDetectorEnvironment();
    const ctx: DetectorContext = {
      trajectory,
      ledger: buildLedger(trajectory, env),
      env,
      cue: () => undefined,
    };
    expect(terminalTextDegradationDetector.evaluate(ctx)).toHaveLength(0);
  });
});
