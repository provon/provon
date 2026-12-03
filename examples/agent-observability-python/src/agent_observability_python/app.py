from __future__ import annotations

import os
from contextlib import asynccontextmanager

import uvicorn
from fastapi import FastAPI, Request
from pydantic import BaseModel

from opentelemetry import baggage, propagate, trace
from opentelemetry.baggage.propagation import W3CBaggagePropagator
from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter
from opentelemetry.propagators.composite import CompositePropagator
from opentelemetry.sdk.resources import Resource
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import BatchSpanProcessor
from opentelemetry.trace import SpanKind, Status, StatusCode
from opentelemetry.trace.propagation.tracecontext import TraceContextTextMapPropagator

DEFAULT_OTLP_ENDPOINT = "http://127.0.0.1:3000"
SERVICE_NAME = os.getenv("OTEL_SERVICE_NAME", "agent-observability-python")
OTLP_ENDPOINT = os.getenv("OTEL_EXPORTER_OTLP_ENDPOINT", DEFAULT_OTLP_ENDPOINT)

REPLIES = {
    "I need the refund policy for order #1234": "Order #1234 is eligible for a refund review.",
    "What evidence will Provon show?": "Provon will show the agent root span and kb lookup span.",
    "hi": "Hello from the Python agent.",
}


class ChatRequest(BaseModel):
    input: str


class ChatResponse(BaseModel):
    output: str


def _traces_url(endpoint: str) -> str:
    return f"{endpoint.rstrip('/')}/v1/traces"


provider = TracerProvider(resource=Resource.create({"service.name": SERVICE_NAME}))
provider.add_span_processor(
    BatchSpanProcessor(
        OTLPSpanExporter(endpoint=_traces_url(OTLP_ENDPOINT)),
        schedule_delay_millis=50,
        max_export_batch_size=32,
    )
)
trace.set_tracer_provider(provider)
propagate.set_global_textmap(
    CompositePropagator([TraceContextTextMapPropagator(), W3CBaggagePropagator()])
)
tracer = trace.get_tracer(SERVICE_NAME)


@asynccontextmanager
async def lifespan(_: FastAPI):
    try:
        yield
    finally:
        provider.shutdown()


app = FastAPI(title="Provon Python Agent Observability Example", lifespan=lifespan)


def _lookup_knowledge(input_text: str) -> tuple[str, bool]:
    if input_text in REPLIES:
        return REPLIES[input_text], True
    return "I do not have enough grounded evidence to answer that yet.", False


@app.post("/chat", response_model=ChatResponse)
async def chat(
    payload: ChatRequest,
    request: Request,
) -> ChatResponse:
    parent_context = propagate.extract(dict(request.headers))
    task_id = baggage.get_baggage("provon.task_id", parent_context)
    task_run_id = baggage.get_baggage("provon.task_run_id", parent_context)

    with tracer.start_as_current_span(
        "agent.chat",
        context=parent_context,
        kind=SpanKind.SERVER,
    ) as root_span:
        if task_id:
            root_span.set_attribute("provon.task_id", task_id)
        if task_run_id:
            root_span.set_attribute("provon.task_run_id", task_run_id)

        root_span.set_attribute("agent.input.length", len(payload.input))

        try:
            with tracer.start_as_current_span(
                "tool.kb_lookup",
                kind=SpanKind.INTERNAL,
                attributes={"tool.name": "kb_lookup"},
            ) as tool_span:
                output, found = _lookup_knowledge(payload.input)
                tool_span.set_attribute("kb.query.length", len(payload.input))
                tool_span.set_attribute("kb.hit", found)
                if task_id:
                    tool_span.set_attribute("provon.task_id", task_id)
                if task_run_id:
                    tool_span.set_attribute("provon.task_run_id", task_run_id)

            root_span.set_attribute("agent.output.length", len(output))
            root_span.set_status(Status(StatusCode.OK))
            return ChatResponse(output=output)
        except Exception as exc:
            root_span.record_exception(exc)
            root_span.set_status(Status(StatusCode.ERROR, str(exc)))
            raise


@app.get("/healthz")
async def healthz() -> dict[str, bool]:
    return {"ok": True}


def main() -> None:
    port = int(os.getenv("PORT", "8000"))
    uvicorn.run(app, host="127.0.0.1", port=port)


if __name__ == "__main__":
    main()
