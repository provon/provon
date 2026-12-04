package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"time"

	"go.opentelemetry.io/otel"
	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/codes"
	"go.opentelemetry.io/otel/exporters/otlp/otlptrace/otlptracehttp"
	"go.opentelemetry.io/otel/propagation"
	"go.opentelemetry.io/otel/sdk/resource"
	sdktrace "go.opentelemetry.io/otel/sdk/trace"
	semconv "go.opentelemetry.io/otel/semconv/v1.26.0"
	"go.opentelemetry.io/otel/trace"
)

const (
	defaultOTLPEndpoint   = "http://127.0.0.1:3000"
	serviceName           = "agent-observability-go"
	defaultConversationID = "conv-agent-observability-go"
)

type chatRequest struct {
	Input string `json:"input"`
}

type chatResponse struct {
	Output string `json:"output"`
}

func main() {
	apiKey := strings.TrimSpace(os.Getenv("PROVON_API_KEY"))
	if apiKey == "" {
		log.Fatal("PROVON_API_KEY is required (project key with telemetry:ingest)")
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
	defer stop()

	shutdown, err := initTracing(ctx, apiKey)
	if err != nil {
		log.Fatalf("init tracing: %v", err)
	}
	defer func() {
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if err := shutdown(shutdownCtx); err != nil {
			log.Printf("shutdown tracing: %v", err)
		}
	}()

	mux := http.NewServeMux()
	mux.HandleFunc("POST /chat", handleChat)

	server := &http.Server{
		Addr:              portAddr(),
		Handler:           mux,
		ReadHeaderTimeout: 5 * time.Second,
	}

	errCh := make(chan error, 1)
	go func() {
		log.Printf("agent observability example listening on http://127.0.0.1%s", server.Addr)
		errCh <- server.ListenAndServe()
	}()

	select {
	case <-ctx.Done():
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if err := server.Shutdown(shutdownCtx); err != nil {
			log.Printf("shutdown server: %v", err)
		}
	case err := <-errCh:
		if err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Fatalf("serve: %v", err)
		}
	}
}

func initTracing(ctx context.Context, apiKey string) (func(context.Context) error, error) {
	if os.Getenv("OTEL_EXPORTER_OTLP_ENDPOINT") == "" {
		if err := os.Setenv("OTEL_EXPORTER_OTLP_ENDPOINT", defaultOTLPEndpoint); err != nil {
			return nil, err
		}
	}

	exporter, err := otlptracehttp.New(ctx, otlptracehttp.WithHeaders(map[string]string{
		"Authorization": "Bearer " + apiKey,
	}))
	if err != nil {
		return nil, err
	}

	provider := sdktrace.NewTracerProvider(
		sdktrace.WithBatcher(exporter),
		sdktrace.WithResource(resource.NewWithAttributes(
			semconv.SchemaURL,
			semconv.ServiceName(serviceName),
		)),
	)

	otel.SetTracerProvider(provider)
	otel.SetTextMapPropagator(propagation.TraceContext{})

	return provider.Shutdown, nil
}

func handleChat(w http.ResponseWriter, r *http.Request) {
	if r.Body != nil {
		defer r.Body.Close()
	}

	var req chatRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		http.Error(w, "invalid JSON body", http.StatusBadRequest)
		return
	}

	input := strings.TrimSpace(req.Input)
	if input == "" {
		http.Error(w, "input is required", http.StatusBadRequest)
		return
	}

	conversationID := strings.TrimSpace(r.Header.Get("x-otel-gen-ai-conversation-id"))
	if conversationID == "" {
		conversationID = defaultConversationID
	}

	ctx := otel.GetTextMapPropagator().Extract(r.Context(), propagation.HeaderCarrier(r.Header))
	tracer := otel.Tracer(serviceName)
	ctx, span := tracer.Start(ctx, "agent.chat",
		trace.WithSpanKind(trace.SpanKindServer),
		trace.WithAttributes(
			attribute.String("gen_ai.operation.name", "invoke_agent"),
			attribute.String("gen_ai.agent.name", "refund-support-agent"),
			attribute.String("gen_ai.conversation.id", conversationID),
			attribute.String("gen_ai.input.messages", mustJSON([]map[string]string{
				{"role": "user", "content": input},
			})),
		),
	)
	defer span.End()

	callID := fmt.Sprintf("call-%d", time.Now().UnixNano())
	kbAnswer := lookupKnowledgeBase(ctx, tracer, input, conversationID, callID)
	output := fmt.Sprintf("I checked the knowledge base and found: %s", kbAnswer)
	span.SetAttributes(attribute.String("gen_ai.output.messages", mustJSON([]map[string]string{
		{"role": "assistant", "content": output},
	})))
	span.SetStatus(codes.Ok, "")

	writeJSON(w, chatResponse{Output: output})
}

func lookupKnowledgeBase(
	ctx context.Context,
	tracer trace.Tracer,
	input string,
	conversationID string,
	callID string,
) string {
	ctx, span := tracer.Start(ctx, "tool.kb_lookup",
		trace.WithSpanKind(trace.SpanKindInternal),
		trace.WithAttributes(
			attribute.String("gen_ai.operation.name", "execute_tool"),
			attribute.String("gen_ai.tool.name", "kb_lookup"),
			attribute.String("gen_ai.tool.call.id", callID),
			attribute.String("gen_ai.tool.call.arguments", mustJSON(map[string]string{"query": input})),
			attribute.String("gen_ai.conversation.id", conversationID),
		),
	)
	defer span.End()

	time.Sleep(40 * time.Millisecond)
	reply := "refunds are available within 30 days when the order has not shipped"
	span.SetAttributes(attribute.String("gen_ai.tool.call.result", mustJSON(map[string]any{
		"reply": reply,
		"hit":   true,
	})))
	return reply
}

func mustJSON(value any) string {
	encoded, err := json.Marshal(value)
	if err != nil {
		return "{}"
	}
	return string(encoded)
}

func writeJSON(w http.ResponseWriter, value any) {
	w.Header().Set("Content-Type", "application/json")
	if err := json.NewEncoder(w).Encode(value); err != nil {
		http.Error(w, "failed to encode response", http.StatusInternalServerError)
	}
}

func portAddr() string {
	value := strings.TrimSpace(os.Getenv("PORT"))
	if value == "" {
		return ":8080"
	}
	if strings.HasPrefix(value, ":") {
		return value
	}
	return ":" + value
}
