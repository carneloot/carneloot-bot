import * as NodeSdk from '@effect/opentelemetry/NodeSdk';
import * as OtelTracer from '@effect/opentelemetry/OtelTracer';
import { context, diag, DiagLogLevel } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { OTLPTraceExporter as OTLPJsonTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { OTLPTraceExporter as OTLPProtoTraceExporter } from '@opentelemetry/exporter-trace-otlp-proto';
import { BatchSpanProcessor } from '@opentelemetry/sdk-trace-base';
import { Effect, Layer } from 'effect';

import { Env } from '../common/env.js';
import { JsonLoggerLive } from './logger.js';

let contextUsers = 0;
let contextManager: AsyncLocalStorageContextManager | undefined;

const ContextPropagationLive = Layer.effectDiscard(
	Effect.acquireRelease(
		Effect.sync(() => {
			if (contextUsers++ !== 0) return;
			const manager = new AsyncLocalStorageContextManager().enable();
			if (context.setGlobalContextManager(manager)) contextManager = manager;
			else manager.disable();
		}),
		() =>
			Effect.sync(() => {
				if (--contextUsers !== 0 || !contextManager) return;
				context.disable();
				contextManager = undefined;
			}),
	),
);

// Exporters report failed exports only to OpenTelemetry's diagnostics logger,
// which drops them unless one is registered.
const DiagnosticsLive = Layer.effectDiscard(
	Effect.gen(function* () {
		const run = Effect.runForkWith(yield* Effect.context<never>());
		const forward =
			(log: typeof Effect.logError) =>
			(message: string, ...args: unknown[]) => {
				run(log(`OpenTelemetry: ${message}`, ...args));
			};
		const ignore = () => {};
		yield* Effect.acquireRelease(
			Effect.sync(() =>
				diag.setLogger(
					{
						error: forward(Effect.logError),
						warn: forward(Effect.logWarning),
						info: ignore,
						debug: ignore,
						verbose: ignore,
					},
					{ logLevel: DiagLogLevel.WARN, suppressOverrideMessage: true },
				),
			),
			() => Effect.sync(() => diag.disable()),
		);
	}),
);

// The trace exporter reads the standard OTEL_EXPORTER_OTLP_* variables, which
// Railway provides when tracing is enabled for the service. Each exporter
// package has a fixed encoding, so the protocol variable picks the package.
export const TelemetryLive = OtelTracer.layer.pipe(
	// Expose the native tracer as well as Effect's tracer, without registering
	// a second global provider for grammY instrumentation.
	Layer.provide(
		Layer.unwrap(
			Effect.sync(() =>
				NodeSdk.layerTracerProvider(
					new BatchSpanProcessor(
						Env.OTEL_EXPORTER_OTLP_PROTOCOL === 'http/json'
							? new OTLPJsonTraceExporter()
							: new OTLPProtoTraceExporter(),
					),
				),
			),
		),
	),
	Layer.provideMerge(
		NodeSdk.layer(() => ({
			resource: {
				serviceName: 'carneloot-bot',
				serviceVersion: Env.SOURCE_COMMIT?.slice(0, 6),
			},
		})),
	),
	Layer.provideMerge(DiagnosticsLive),
	Layer.provideMerge(JsonLoggerLive),
	Layer.provide(ContextPropagationLive),
);
