import type { GatewayPipelineContext } from '@provon/gateway/request/pipeline';
import {
  createClientUnmaskTransform,
  type ClientUnmaskRedactor,
  type ClientUnmaskTransform,
} from '@provon/gateway/request/client-unmask';
import { clientUnmaskEnabled } from '@provon/guardrails/sensitive/config';
import {
  hasDanglingRedactionToken,
  RedactionRestoreStream,
  type RedactionTokens,
} from '@provon/guardrails/sensitive/redaction-tokens';
import { GUARDRAIL_STATE, configuredGuardrailPlugins } from './state.js';
import { stateValue } from '../state.js';
import type { GatewayServiceRequestInput } from '../../proxy/service-dependencies.js';
import { isGatewayEventStreamResponse } from '../http-body.js';

/**
 * Adapts the guardrails token codec to the transport-framing port gateway
 * defines, so gateway never imports the guardrails token grammar.
 */
function redactorForVault(vault: RedactionTokens): ClientUnmaskRedactor {
  return {
    restore: (text) => vault.restore(text),
    hasDanglingToken: (text) => hasDanglingRedactionToken(text),
    createRestoreStream: () => {
      const stream = new RedactionRestoreStream(vault);
      return { transform: (chunk) => stream.transform(chunk), flush: () => stream.flush() };
    },
  };
}

/** Request-state wiring only; restoration and response wrapping are Gateway-owned. */
export function clientUnmaskTransform(
  input: GatewayServiceRequestInput,
  ctx: GatewayPipelineContext,
): ClientUnmaskTransform | null {
  const vault = stateValue<RedactionTokens | undefined>(ctx, GUARDRAIL_STATE.redactionVault);
  if (!vault?.hasRestorableValues || !clientUnmaskEnabled(configuredGuardrailPlugins(input, ctx)))
    return null;
  return createClientUnmaskTransform(
    redactorForVault(vault),
    !!ctx.response && isGatewayEventStreamResponse(ctx.response.headers),
  );
}
