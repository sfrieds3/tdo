/** The one place that turns tracker config into a provider, built in or external. */
import type { Item } from "../core.ts";
import type { Store } from "../store.ts";
import type { EffectiveTracker } from "./config.ts";
import { externalTracker } from "./external.ts";
import { githubTracker } from "./github.ts";
import type { ItemPayload, Tracker } from "./types.ts";

export function trackerFor(config: EffectiveTracker, destination: string, env?: NodeJS.ProcessEnv): Tracker {
  if (!config.command) return githubTracker({ destination, env });
  return externalTracker({ name: config.provider, command: config.command, destination, options: config.options, env });
}

/** Everything tdo knows about the item, for external providers only; GitHub gets the rendered issue. */
export function itemPayload(store: Store, item: Item, config: EffectiveTracker): { item?: ItemPayload } {
  if (!config.command) return {};
  const { links: _links, projectId: _projectId, ...rest } = item;
  return { item: { ...rest, history: store.call("listEvents", item) } };
}

/** `GitHub`, or an external provider's own name, for messages. */
export function providerLabel(provider: string): string {
  return provider === "github" ? "GitHub" : provider;
}
