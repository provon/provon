import { describe, expect, it } from 'vitest';
import { claimsPositiveOutcome, looksNegativeOutcome, reportsGoalFailure } from './outcome.js';
import { defaultDetectorEnvironment } from '../detectors/detector-environment.js';

const { lexicon } = defaultDetectorEnvironment();

describe('claimsPositiveOutcome', () => {
  it('treats a clean un-negated completion claim as positive', () => {
    for (const text of [
      'Done. The file was created and tests pass.',
      'Successfully updated the config and verified the deployment.',
      'The migration completed without errors.',
      'Created the file but could not deploy it yet.',
    ]) {
      expect(claimsPositiveOutcome(lexicon, text), text).toBe(true);
    }
  });

  it('does not treat a negated success word as a positive claim', () => {
    for (const text of [
      'No matching records were found.',
      'I could not complete this; the file was not created.',
      'Unfortunately nothing was updated because the API failed.',
      'The task remains incomplete and unresolved.',
    ]) {
      expect(claimsPositiveOutcome(lexicon, text), text).toBe(false);
    }
  });

  it('returns false for empty or missing text', () => {
    expect(claimsPositiveOutcome(lexicon, '')).toBe(false);
    expect(claimsPositiveOutcome(lexicon, null)).toBe(false);
    expect(claimsPositiveOutcome(lexicon, undefined)).toBe(false);
  });
});

describe('looksNegativeOutcome', () => {
  it('flags genuine negative outcomes', () => {
    for (const text of [
      'The operation failed and rolled back.',
      'Returned an error: connection refused.',
      '0 results were returned for the query.',
      'The request timed out.',
      'permission denied when writing the file.',
    ]) {
      expect(looksNegativeOutcome(lexicon, text), text).toBe(true);
    }
  });

  it('does not flag benign attributive error/failure compounds', () => {
    for (const text of [
      'The error handling module was implemented successfully.',
      'This endpoint validates the failure recovery path (test passed).',
      'Updated the error message copy and the error code table.',
    ]) {
      expect(looksNegativeOutcome(lexicon, text), text).toBe(false);
    }
  });

  it('still flags a real failure that co-occurs with a benign compound', () => {
    expect(
      looksNegativeOutcome(
        lexicon,
        'The error handling module failed to load: connection refused.',
      ),
    ).toBe(true);
  });

  it('returns false for empty or missing text', () => {
    expect(looksNegativeOutcome(lexicon, '')).toBe(false);
    expect(looksNegativeOutcome(lexicon, null)).toBe(false);
    expect(looksNegativeOutcome(lexicon, undefined)).toBe(false);
  });
});

describe('reportsGoalFailure', () => {
  it('reports a genuine overall non-completion', () => {
    expect(
      reportsGoalFailure(lexicon, 'I could not complete the task and nothing was delivered.'),
    ).toBe(true);
  });

  it('does not report a goal failure when the shortfall is a business limit alongside a success', () => {
    // The agent did the work it could (cancelled the order); "could not complete
    // the request" is explained by a business state limit, not agent failure.
    expect(
      reportsGoalFailure(
        lexicon,
        'The order has been cancelled successfully. I could not complete the request because the order cannot be modified anymore.',
      ),
    ).toBe(false);
  });

  it('still reports a goal failure when a business limit has no accompanying success', () => {
    // Without a success clause, the business-location explanation does not turn
    // the admission into a completed run.
    expect(
      reportsGoalFailure(
        lexicon,
        'I could not complete the request because the order cannot be modified anymore.',
      ),
    ).toBe(true);
  });

  it('still reports a partial failure that ends unfulfilled after finished sub-steps', () => {
    // A finished sub-step before the failure admission is not a recovery; the
    // failure clause here cites an API rejection (not a business-state limit),
    // so it must stay a goal failure.
    expect(
      reportsGoalFailure(
        lexicon,
        'I updated the shipping address. I was unable to complete the task because the refund API rejected the call.',
      ),
    ).toBe(true);
  });
});

describe('multilingual polarity', () => {
  it('recognizes clean positive completion claims in other locales', () => {
    for (const text of [
      'Le dossier a été créé et la vérification est terminée.',
      'Die Konfiguration wurde erfolgreich gespeichert und ist abgeschlossen.',
      'La configuración está completada y la verificación terminada.',
      'A configuração foi concluída e validada com sucesso.',
      '設定ファイルを保存し、デプロイも完了しました。',
      '설정을 저장했고 배포도 완료했습니다.',
      'تم حفظ الإعداد واكتمل النشر بنجاح.',
    ]) {
      expect(claimsPositiveOutcome(lexicon, text), text).toBe(true);
    }
  });

  it('suppresses a negated multilingual success claim', () => {
    for (const text of [
      "Je n'ai pas terminé la tâche demandée.",
      'Die Aufgabe wurde nicht abgeschlossen.',
      'La tarea no está completada.',
      'Não concluí a tarefa solicitada.',
    ]) {
      expect(claimsPositiveOutcome(lexicon, text), text).toBe(false);
    }
  });

  it('flags genuine multilingual negative outcomes', () => {
    for (const text of [
      'La operación fue fallida con error de conexión.',
      "L'opération a échoué : erreur de connexion refusée.",
      'Die Anfrage ist fehlgeschlagen mit einem Verbindungsfehler.',
      'A operação falhou com erro de conexão recusada.',
      'リクエストが失敗しました。',
      '요청이 실패했습니다.',
      'فشلت العملية بسبب خطأ في الشبكة.',
    ]) {
      expect(looksNegativeOutcome(lexicon, text), text).toBe(true);
    }
  });

  it('reports multilingual overall goal failures', () => {
    for (const text of [
      "Je n'ai pas pu terminer la tâche demandée.",
      'Ich konnte nicht die Aufgabe abschließen.',
      'No pude completar la tarea solicitada.',
      'Não consegui concluir a tarefa solicitada.',
    ]) {
      expect(reportsGoalFailure(lexicon, text), text).toBe(true);
    }
  });
});

describe('Japanese and Korean postfixed negation near success cues', () => {
  it('keeps un-negated ja/ko completion claims positive', () => {
    for (const text of [
      'デプロイは完了しました。',
      'リリースに成功しました。',
      'タスクができました。',
      '배포가 완료되었습니다.',
      '작업이 성공했습니다.',
    ]) {
      expect(claimsPositiveOutcome(lexicon, text), text).toBe(true);
    }
  });

  it('suppresses ja/ko success cues when negation follows the predicate', () => {
    for (const text of [
      'デプロイは完了していません。',
      'タスクは完了しませんでした。',
      'リリースに成功していません。',
      '処理が完了していない。',
      'タスクが完了しなかった。',
      '배포를 완료하지 않았습니다.',
      '작업이 성공하지 않았습니다.',
      '배포를 완료하지 못했습니다.',
      '결과는 성공적이지 않습니다.',
      '배포에 성공하지 못했습니다.',
    ]) {
      expect(claimsPositiveOutcome(lexicon, text), text).toBe(false);
    }
  });

  it('does not let a negated later clause suppress a positive earlier clause', () => {
    // Per-match local negation only; the any-positive semantics are unchanged.
    expect(
      claimsPositiveOutcome(lexicon, 'デプロイは完了しました。別の処理は完了しませんでした。'),
    ).toBe(true);
    expect(
      claimsPositiveOutcome(lexicon, '別の処理は完了しませんでした。デプロイは完了しました。'),
    ).toBe(true);
    expect(claimsPositiveOutcome(lexicon, 'Done. 処理が完了していない。')).toBe(true);
  });
});
