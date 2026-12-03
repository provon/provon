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
	"go.opentelemetry.io/otel/baggage"
	"go.opentelemetry.io/otel/exporters/otlp/otlptrace/otlptracehttp"
	"go.opentelemetry.io/otel/propagation"
	"go.opentelemetry.io/otel/sdk/resource"
	sdktrace "go.opentelemetry.io/otel/sdk/trace"
	semconv "go.opentelemetry.io/otel/semconv/v1.26.0"
	"go.opentelemetry.io/otel/trace"
)

const (
	defaultOTLPEndpoint = "http://127.0.0.1:3000"
	serviceName         = "provon-agent-observability-go"
)

type chatRequest struct {
	Input string `json:"input"`
}

type chatResponse struct {
	Output string `json:"output"`
}

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
	defer stop()

	shutdown, err := initTracing(ctx)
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

func initTracing(ctx context.Context) (func(context.Context) error, error) {
	if os.Getenv("OTEL_EXPORTER_OTLP_ENDPOINT") == "" {
		if err := os.Setenv("OTEL_EXPORTER_OTLP_ENDPOINT", defaultOTLPEndpoint); err != nil {
			return nil, err
		}
	}

	exporter, err := otlptracehttp.New(ctx)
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
	otel.SetTextMapPropagator(propagation.NewCompositeTextMapPropagator(
		propagation.TraceContext{},
		propagation.Baggage{},
	))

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

	ctx := otel.GetTextMapPropagator().Extract(r.Context(), propagation.HeaderCarrier(r.Header))
	ctx, provonAttrs := contextWithProvonBaggage(ctx, r)

	tracer := otel.Tracer(serviceName)
	spanAttrs := append([]attribute.KeyValue{
		attribute.String("agent.name", "refund-support-agent"),
		attribute.String("agent.input", input),
		attribute.String("http.request.method", r.Method),
		attribute.String("url.path", r.URL.Path),
	}, provonAttrs...)
	ctx, span := tracer.Start(ctx, "agent.chat",
		trace.WithSpanKind(trace.SpanKindServer),
		trace.WithAttributes(spanAttrs...),
	)
	defer span.End()

	kbAnswer := lookupKnowledgeBase(ctx, tracer, input, provonAttrs)
	output := fmt.Sprintf("I checked the knowledge base and found: %s", kbAnswer)
	span.SetAttributes(attribute.String("agent.output", output))

	writeJSON(w, chatResponse{Output: output})
}

func contextWithProvonBaggage(ctx context.Context, r *http.Request) (context.Context, []attribute.KeyValue) {
	bag := baggage.FromContext(ctx)
	taskID := firstNonEmpty(
		baggageMemberValue(bag, "provon.task_id"),
		r.Header.Get("x-provon-task-id"),
		os.Getenv("PROVON_TASK_ID"),
	)
	taskRunID := firstNonEmpty(
		baggageMemberValue(bag, "provon.task_run_id"),
		r.Header.Get("x-provon-task-run-id"),
		os.Getenv("PROVON_TASK_RUN_ID"),
	)

	attrs := make([]attribute.KeyValue, 0, 2)
	attrs = appendProvonAttribute(attrs, "provon.task_id", taskID)
	attrs = appendProvonAttribute(attrs, "provon.task_run_id", taskRunID)

	var changed bool
	bag, changed = setProvonBaggage(bag, "provon.task_id", taskID, changed)
	bag, changed = setProvonBaggage(bag, "provon.task_run_id", taskRunID, changed)
	if !changed {
		return ctx, attrs
	}

	return baggage.ContextWithBaggage(ctx, bag), attrs
}

func appendProvonAttribute(attrs []attribute.KeyValue, key string, value string) []attribute.KeyValue {
	if value == "" {
		return attrs
	}
	return append(attrs, attribute.String(key, value))
}

func setProvonBaggage(bag baggage.Baggage, key string, value string, changed bool) (baggage.Baggage, bool) {
	if value == "" {
		return bag, changed
	}
	member, err := baggage.NewMember(key, value)
	if err != nil {
		return bag, changed
	}
	bag, err = bag.SetMember(member)
	if err != nil {
		return bag, changed
	}
	return bag, true
}

func baggageMemberValue(bag baggage.Baggage, key string) string {
	return bag.Member(key).Value()
}

func lookupKnowledgeBase(ctx context.Context, tracer trace.Tracer, input string, provonAttrs []attribute.KeyValue) string {
	spanAttrs := append([]attribute.KeyValue{
		attribute.String("tool.name", "kb_lookup"),
		attribute.String("kb.query", input),
	}, provonAttrs...)
	_, span := tracer.Start(ctx, "tool.kb_lookup",
		trace.WithAttributes(spanAttrs...),
	)
	defer span.End()

	time.Sleep(40 * time.Millisecond)
	return "refunds are available within 30 days when the order has not shipped"
}

func writeJSON(w http.ResponseWriter, value any) {
	w.Header().Set("Content-Type", "application/json")
	if err := json.NewEncoder(w).Encode(value); err != nil {
		http.Error(w, "failed to encode response", http.StatusInternalServerError)
	}
}

func firstNonEmpty(values ...string) string {
	for _, value := range values {
		if strings.TrimSpace(value) != "" {
			return strings.TrimSpace(value)
		}
	}
	return ""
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
