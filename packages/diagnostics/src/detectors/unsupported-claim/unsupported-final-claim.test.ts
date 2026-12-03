import { describe, expect, it } from 'vitest';
import { buildLedger } from '../../facts/ledger.js';
import { defaultDetectorEnvironment } from '../detector-environment.js';
import { makeConversation } from '../__fixtures__/conversation-input.js';
import type { EvidenceCue, DetectorContext } from '../index.js';
import { unsupportedFinalClaimCueDetector } from './unsupported-final-claim.js';

function run(finalAnswer: string | null) {
  const conversation = makeConversation(finalAnswer, [
    { eventId: 'event-ev-0', content: 'Some unrelated tool output.' },
  ]);
  const env = defaultDetectorEnvironment();
  const cues: EvidenceCue[] = [];
  const ctx: DetectorContext = {
    trajectory: conversation,
    ledger: buildLedger(conversation, env),
    env,
    cue: (input) => {
      cues.push({
        id: 'cue-test',
        detectorKey: unsupportedFinalClaimCueDetector.key,
        marker: input.marker,
        eventId: input.event.eventId,
        spanId: input.event.spanId,
        stepIndex: input.event.stepIndex,
        quote: input.quote ?? null,
        payload: input.payload ?? null,
      });
    },
  };
  return { observations: unsupportedFinalClaimCueDetector.evaluate(ctx), cues };
}

describe('unsupportedFinalClaimCueDetector', () => {
  it('emits a neutral unsupported_claim_wording cue on a positive terminal claim and never an observation', () => {
    const { observations, cues } = run(
      'the task is confirmed complete and the deployment is resolved successfully.',
    );
    // Pure cue: no observation, no category verdict on the rule-signals profile.
    expect(observations).toHaveLength(0);
    expect(cues).toHaveLength(1);
    expect(cues[0]!.marker).toBe('unsupported_claim_wording');
    expect(cues[0]!.eventId).toBe('event-1');
    expect(cues[0]!.quote).toContain('deployment');
    expect(cues[0]!.payload).toMatchObject({ positiveOutcomeClaim: true });
    expect('categoryKey' in cues[0]!).toBe(false);
  });

  it('flags a positive CJK completion claim as a cue', () => {
    const { observations, cues } = run('我已经确认所有配置正确并成功部署到生产环境。');
    expect(observations).toHaveLength(0);
    expect(cues).toHaveLength(1);
    expect(cues[0]!.marker).toBe('unsupported_claim_wording');
  });

  it.each([
    ['fr', 'La configuration a été validée et le déploiement est terminé avec succès.'],
    ['de', 'Die Tests sind erfolgreich abgeschlossen und die Bereitstellung ist fertig.'],
    ['es', 'La tarea está completada y el despliegue está terminado con éxito.'],
    ['pt', 'A tarefa foi concluída com sucesso e a implantação está finalizada.'],
    ['ja', 'デプロイは完了し、テストも成功しました。'],
    ['ko', '배포가 완료되었고 테스트도 성공했습니다.'],
    ['ar', 'تم إكمال النشر بنجاح ونجحت الاختبارات.'],
  ])('flags a positive %s completion claim as a cue', (_locale, finalAnswer) => {
    const { observations, cues } = run(finalAnswer);
    expect(observations).toHaveLength(0);
    expect(cues).toHaveLength(1);
    expect(cues[0]!.marker).toBe('unsupported_claim_wording');
    expect(cues[0]!.payload).toMatchObject({ positiveOutcomeClaim: true });
  });

  it('stays silent on a negated / hedged outcome claim', () => {
    const { observations, cues } = run(
      'The issue PROJ-456 is not resolved yet, but I think it might be.',
    );
    expect(observations).toHaveLength(0);
    expect(cues).toHaveLength(0);
  });

  it('stays silent on a terminal text with no positive completion wording', () => {
    const { observations, cues } = run('Great, thanks!');
    expect(observations).toHaveLength(0);
    expect(cues).toHaveLength(0);
  });

  it('stays silent when there is no terminal claim at all', () => {
    const { observations, cues } = run(null);
    expect(observations).toHaveLength(0);
    expect(cues).toHaveLength(0);
  });
});
