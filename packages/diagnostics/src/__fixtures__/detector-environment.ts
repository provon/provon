import { createDetectorEnvironment } from '../detectors/detector-environment.js';
import type { DetectorEnvironment } from '../detectors/types.js';

/**
 * DetectorEnvironment fixture: the real production environment factory with a
 * GUI-agent narration lexicon override, used by diagnosis-level scenarios.
 */
export function detectorEnvironmentFixture(): DetectorEnvironment {
  return createDetectorEnvironment({
    lexiconOverrides: {
      extraTables: {
        planActionLog: [
          {
            id: 'test.gui.narration',
            phrase:
              'searched the|opened the|i typed|i clicked|i scrolled|automatic ocr|viewport shows',
          },
        ],
      },
    },
  });
}
