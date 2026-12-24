// Package provon is the official Go client for the Provon public HTTP API.
//
// Methods are grouped by HTTP route family:
//
//   - Client.Guard: synchronous allow, deny, or ask decisions for a pending
//     tool call (POST /v1/guard) and GuardSession conversation state.
//   - Client.Memories: project memory context and memory records (/v1/memories...).
//   - Client.Traces: OTLP trace ingest and trace reads (/v1/traces...).
//
// Pass a ProjectID in per-call options to target the /v1/projects/:projectId/...
// twin where the API provides one. The client has zero dependencies beyond the
// Go standard library.
package provon

import "time"

// Version is the released SDK version and is sent as the User-Agent suffix.
const Version = "0.1.0"

// DefaultBaseURL is the production API origin used when WithBaseURL is unset.
const DefaultBaseURL = "https://api.provon.dev"

// DefaultTimeout is the per-request deadline used when WithTimeout is unset.
const DefaultTimeout = 8 * time.Second

const userAgent = "provon-go/" + Version
