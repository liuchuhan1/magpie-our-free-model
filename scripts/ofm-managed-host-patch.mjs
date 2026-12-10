// Magpie host integration patches for standalone service.mjs & management.mjs:
// 1. Do not persist a transient fallback port as the configured standalonePort.
// 2. Expose `managedModels` in `/api/management/summary` so a second attached
//    Magpie host discovers identical model metadata without reconstructing rows.

function replaceExact(source, before, after, label) {
  const count = source.split(before).length - 1;
  if (count !== 1) {
    throw new Error(`ofm-managed-host-patch: ${label} anchor matched ${count} time(s), expected 1`);
  }
  return source.replace(before, () => after);
}

export function patchPortPersistence(source) {
  const before = `    management.setPort(listener.port)
    settings.update({ standalonePort: listener.port })
    settings.flush()`;
  const after = `    management.setPort(listener.port)
    // A nearby fallback is a runtime recovery, not a new user preference. Do
    // not turn a transient bind race into a permanent port ratchet; callers
    // that explicitly request an ephemeral port still retain the selected
    // port for the next managed connection.
    if (requestedPort === 0 || listener.port === requestedPort) {
      settings.update({ standalonePort: listener.port })
      settings.flush()
    }`;
  return replaceExact(source, before, after, 'standalonePort persistence');
}

export function patchManagedSummary(source) {
  let out = replaceExact(
    source,
    "import { buildStats } from '../../src/core/stats.js'",
    "import { buildStats } from '../../src/core/stats.js'\nimport { effortsFor } from '../../src/effort.js'",
    'effortsFor import',
  );
  out = replaceExact(
    out,
    `        visibilityLane: visibilityLaneOf(entry),
        ...measured, availability: measured.availabilitySource === 'listing' ? 'listed' : measured.availability,
      }) }),
    }
  }`,
    `        visibilityLane: visibilityLaneOf(entry),
        ...measured, availability: measured.availabilitySource === 'listing' ? 'listed' : measured.availability,
      }) }),
      managedModels: managedModelRows(state.catalog, entry => routableRows === undefined ? routableIds.has(entry.id) : routableRows.has(entry)),
    }
  }

  /**
   * The plugin host reads this instead of rebuilding rows over HTTP:
   * \`/api/management/summary\` flattens each model's thinking menu to a
   * boolean and \`/v1/models\` drops the name and the menu entirely, so a
   * second Magpie host (a CLI run next to the desktop app) could only publish
   * wrong capability metadata. Same shape the plugin's own runner emits.
   */
  function managedModelRows(catalog, isRoutable) {
    return catalog
      .filter(entry => isRoutable(entry))
      .map(entry => ({
        id: entry.id, name: entry.name, vision: entry.vision,
        context_window: entry.contextWindow ?? entry.context_window,
        max_tokens: entry.maxOutput ?? entry.max_tokens,
        input: entry.input,
        reasoning: typeof entry.reasoning === 'object' ? entry.reasoning : entry.reasoning === true,
        reasoning_efforts: entry.reasoning && typeof entry.reasoning === 'object'
          ? entry.reasoning.efforts : effortsFor(entry),
      }))
  }`,
    'managedModels summary',
  );
  return out;
}
