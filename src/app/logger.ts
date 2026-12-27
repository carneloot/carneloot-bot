import { Array as Arr, Context, Formatter, Logger, Tracer } from 'effect';

// Railway reads one JSON object per line and lets queries filter on its
// top-level fields, so annotations stay flat and the active span links the log
// line to its trace.
const RailwayJsonLogger = Logger.withConsoleLog(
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

export const JsonLoggerLive = Logger.layer([RailwayJsonLogger]);
