// One-off: copy this stack from the account's shared Cloudflare state store
// into the project's own store before the first deploy that uses it, so
// Alchemy finds the existing Railway and Cloudflare resources instead of
// creating new ones. It only reads the shared store.
//
//   bun infrastructure/copy-alchemy-state.ts <stack> <store-worker-name>
//
// A stage whose output is already in the new store was copied (or deployed)
// before, so reruns skip it. Records without an output mean an earlier copy
// stopped partway, which fails instead of deploying on partial state.
import * as Alchemist from 'alchemy/Alchemist';
import { AlchemyContextLive } from 'alchemy/AlchemyContext';
import { ArtifactStore, createArtifactStore } from 'alchemy/Artifacts';
import { CredentialsStoreLive } from 'alchemy/Auth/Credentials';
import { ProfileStoreLive } from 'alchemy/Auth/Profile';
import { selectRenderer } from 'alchemy/Cli/selectCli';
import type { StateService } from 'alchemy/State';
import { PlatformServices, runMain } from 'alchemy/Util/PlatformServices';
import * as ConfigProvider from 'effect/ConfigProvider';
import * as Console from 'effect/Console';
import * as Effect from 'effect/Effect';
import * as FetchHttpClient from 'effect/http/FetchHttpClient';
import * as Layer from 'effect/Layer';

export const copyStack = Effect.fn('copyStack')(function* (
	stack: string,
	from: StateService,
	to: StateService,
) {
	const stages = yield* from.listStages(stack);
	if (stages.length === 0) {
		return yield* Effect.die(`The shared store has no stack named ${stack}.`);
	}
	for (const stage of stages) {
		if ((yield* to.getOutput({ stack, stage })) !== undefined) {
			yield* Console.log(`${stack}/${stage}: already in the new store`);
			continue;
		}
		if ((yield* to.list({ stack, stage })).length > 0) {
			return yield* Effect.die(
				`${stack}/${stage}: the new store holds records without an output, from a copy that stopped partway. Delete them there first.`,
			);
		}
		const fqns = yield* from.list({ stack, stage });
		for (const fqn of fqns) {
			const value = yield* from.get({ stack, stage, fqn });
			if (value !== undefined) yield* to.set({ stack, stage, fqn, value });
		}
		const copied = yield* to.list({ stack, stage });
		if (copied.length !== fqns.length) {
			return yield* Effect.die(
				`${stack}/${stage}: copied ${copied.length} of ${fqns.length} records.`,
			);
		}
		// The output goes last: it marks the stage as fully copied.
		const output = yield* from.getOutput({ stack, stage });
		yield* to.setOutput({ stack, stage, value: output ?? {} });
		yield* Console.log(`${stack}/${stage}: copied ${fqns.length} records`);
	}
});

const services = Layer.mergeAll(
	Layer.provideMerge(AlchemyContextLive, PlatformServices),
	Layer.provide(ProfileStoreLive, PlatformServices),
	Layer.provide(CredentialsStoreLive, PlatformServices),
	Layer.provide(selectRenderer(), PlatformServices),
	Layer.succeed(ArtifactStore, createArtifactStore()),
	FetchHttpClient.layer,
	ConfigProvider.layer(ConfigProvider.fromEnv()),
).pipe(Layer.provideMerge(PlatformServices));

if (import.meta.main) {
	const [stack, name] = process.argv.slice(2);
	Effect.gen(function* () {
		if (!stack || !name) {
			return yield* Effect.die(
				'Usage: bun infrastructure/copy-alchemy-state.ts <stack> <store-worker-name>',
			);
		}
		const from = yield* Alchemist.State.store({
			type: 'provider',
			backend: 'cloudflare',
		});
		const target = {
			type: 'provider',
			backend: 'cloudflare',
			name,
		} as const;
		// In CI, opening a missing store fails instead of deploying it.
		// Bootstrap deploys the store, or adopts it once it exists.
		yield* Alchemist.State.bootstrap(target);
		const to = yield* Alchemist.State.store(target);
		yield* copyStack(stack, from, to);
	}).pipe(Effect.scoped, Effect.provide(services), runMain);
}
