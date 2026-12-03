/**
 * Request-domain vocabulary parsed from the incoming model field.
 *
 * Body metadata, parsing and pipeline contexts keep their own modules; this
 * file only holds the cross-module request types.
 */

export interface GatewayModelReference {
  raw: string;
  model: string;
  provider?: string;
  order: number;
}
