import { Effect, Layer, Schema } from 'effect';
import { Headers, HttpServerRequest, HttpServerResponse } from 'effect/http';
import {
	HttpApiError,
	HttpApiMiddleware,
	HttpApiSchema,
} from 'effect/http-api';

export const DatabaseErrorResponse = Schema.Struct({
	message: Schema.Literal('Database error'),
}).pipe(HttpApiSchema.status(500));

export const InvalidRequestBody = Schema.Struct({
	message: Schema.Literal('Invalid request body'),
	issue: Schema.optional(Schema.String),
}).pipe(HttpApiSchema.status(400));

export class RequestValidation extends HttpApiMiddleware.Service<RequestValidation>()(
	'api/RequestValidation',
	{ error: InvalidRequestBody },
) {}

export const RequestValidationLive = Layer.succeed(
	RequestValidation,
	(httpEffect) =>
		Effect.gen(function* () {
			const request = yield* HttpServerRequest.HttpServerRequest;
			const contentType = request.headers['content-type'];
			// Retain the previous JSON media types; reject other bodies with a 400.
			// Read a body without a Content-Type as JSON, as HttpApi does: Railway
			// delivers requests to the bot without the client's Content-Type.
			if (
				contentType !== undefined &&
				!/^application\/([a-z.-]+\+)?json(;\s*[a-zA-Z0-9-]+=([^;]+))*$/.test(
					contentType,
				)
			) {
				return HttpServerResponse.jsonUnsafe(
					{
						message: 'Invalid request body',
						issue: `Expected a JSON Content-Type, got ${JSON.stringify(contentType)}`,
					},
					{ status: 400 },
				);
			}
			const jsonRequest = request.modify({
				headers: Headers.set(
					request.headers,
					'content-type',
					'application/json',
				),
			});
			return yield* httpEffect.pipe(
				Effect.provideService(HttpServerRequest.HttpServerRequest, jsonRequest),
				Effect.catch((error) =>
					HttpApiError.HttpApiSchemaError.is(error) && error.kind === 'Payload'
						? // Payloads decode after ApiKeyAuth, so only authenticated callers
							// see the issue. Schema issues name paths and expectations, not values.
							Effect.succeed(
								HttpServerResponse.jsonUnsafe(
									{
										message: 'Invalid request body',
										issue: error.cause.message,
									},
									{ status: 400 },
								),
							).pipe(
								// TEMPORARY: show what Railway delivers, to debug its requests.
								request.headers['x-debug-body'] !== '1'
									? (self) => self
									: Effect.zipWith(
											jsonRequest.text.pipe(
												Effect.orElseSucceed(() => '<unreadable>'),
											),
											(_, text) =>
												HttpServerResponse.jsonUnsafe(
													{
														message: 'Invalid request body',
														issue: error.cause.message,
														received: {
															headers: Object.keys(request.headers),
															bodyLength: text.length,
															head: text
																.slice(0, 120)
																.replaceAll(
																	request.headers.authorization?.slice(7) ||
																		'\u0000',
																	'<key>',
																),
														},
													},
													{ status: 400 },
												),
										),
							)
						: Effect.fail(error),
				),
			);
		}),
);
