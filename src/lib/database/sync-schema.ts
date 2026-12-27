import { createClient } from '@libsql/client';
import { pushSQLiteSchema } from 'drizzle-kit/api';
import { drizzle } from 'drizzle-orm/libsql';
import { Config, Effect, Option, Redacted } from 'effect';

import * as DbSchema from './schema.js';

// drizzle-kit draws a progress spinner on stdout during a push and has no
// option to turn it off. Railway would record each frame as a log line.
const muteStdout = Effect.acquireRelease(
	Effect.sync(() => {
		const write = process.stdout.write;
		process.stdout.write = (() => true) as typeof process.stdout.write;
		return write;
	}),
	(write) =>
		Effect.sync(() => {
			process.stdout.write = write;
		}),
);

export const syncDatabaseSchema = Effect.fn('Database.syncSchema')(
	function* () {
		const url = yield* Config.String('DATABASE_URL');
		const authToken = yield* Config.option(
			Config.Redacted('DATABASE_AUTH_TOKEN'),
		);
		const client = yield* Effect.acquireRelease(
			Effect.sync(() =>
				createClient({
					url,
					authToken: Option.isSome(authToken)
						? Redacted.value(authToken.value)
						: undefined,
				}),
			),
			(client) => Effect.sync(() => client.close()),
		);
		// Retire pending scheduling intents; reminders are now updated directly.
		yield* Effect.tryPromise(() =>
			client.execute('DROP TABLE IF EXISTS pet_food_scheduling_outbox'),
		);
		const db = drizzle(client, { schema: DbSchema });
		const schemaPush = yield* Effect.scoped(
			Effect.andThen(
				muteStdout,
				Effect.tryPromise(() => pushSQLiteSchema(DbSchema, db)),
			),
		);

		if (schemaPush.hasDataLoss) {
			return yield* Effect.die(
				new Error(
					'Automatic schema push would lose data. Apply this schema change manually.',
				),
			);
		}

		for (const warning of schemaPush.warnings) {
			yield* Effect.logWarning(`[Database schema]: ${warning}`);
		}

		yield* Effect.tryPromise(() => schemaPush.apply());
	},
);
