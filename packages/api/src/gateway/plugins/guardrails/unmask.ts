import type { GatewayPipelineContext } from '@provon/gateway/request/pipeline';
import {
  createClientUnmaskTransform,
  type ClientUnmaskTransform,
} from '@provon/gateway/request/client-unmask';
import { clientUnmaskEnabled } from '@provon/guardrails/sensitive/config';
import type { RedactionTokens } from '@provon/guardrails/sensitive/redaction-tokens';
import { GUARDRAIL_STATE, configuredGuardrailPlugins } from './state.js';
import { stateValue } from '../state.js';
import type { GatewayServiceRequestInput } from '../../proxy/service-dependencies.js';
import { isGatewayEventStreamResponse } from '../http-body.js';
/** Request-state wiring only; restoration and response wrapping are Gateway-owned. */
export function clientUnmaskTransform(
  input: GatewayServiceRequestInput,
  ctx: GatewayPipelineContext,
): ClientUnmaskTransform | null {
  const vault = stateValue<RedactionTokens | undefined>(ctx, GUARDRAIL_STATE.redactionVault);
  if (!vault?.hasRestorableValues || !clientUnmaskEnabled(configuredGuardrailPlugins(input, ctx)))
    return null;
  return createClientUnmaskTransform(
    vault,
    !!ctx.response && isGatewayEventStreamResponse(ctx.response.headers),
  );
}
