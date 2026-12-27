import * as NodeSdk from '@effect/opentelemetry/NodeSdk';
import * as OtelTracer from '@effect/opentelemetry/OtelTracer';
import { context } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { OTLPTraceExporter as OTLPJsonTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { OTLPTraceExporter as OTLPProtoTraceExporter } from '@opentelemetry/exporter-trace-otlp-proto';
import { BatchSpanProcessor } from '@opentelemetry/sdk-trace-base';
import {
	Array as Arr,
	Context,
	Effect,
	Formatter,
	Layer,
	Logger,
	Tracer,
} from 'effect';

import { Env } from '../common/env.js';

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

// Railway reads one JSON object per line and lets queries filter on its
// top-level fields, so annotations stay flat and the active span links the log
// line to its trace.
export const RailwayJsonLogger = Logger.withConsoleLog(
	Logger.make((options) => {
		const log = Logger.formatStructured.log(options);
		const span = Context.getOrUndefined(
			options.fiber.context,
			Tracer.ParentSpan,
		);
		return Formatter.formatJson({
			...log.annotations,
			timestamp: log.timestamp,
			level: log.level.toLowerCase(),
			message: Arr.ensure(log.message)
				.map((part) =>
					typeof part === 'string' ? part : Formatter.formatJson(part),
				)
				.join(' '),
			cause: log.cause,
			traceId: span?.traceId,
			spanId: span?.spanId,
		});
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
	Layer.provideMerge(Logger.layer([RailwayJsonLogger])),
	Layer.provide(ContextPropagationLive),
);
