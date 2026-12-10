// Reproducible standalone service and console adaptations for Magpie.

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

export function patchDisabledMiddlewareStatus(source) {
  return replaceExact(source, '      return serveCandidateRpc(nativeCandidate, req, res, pathname.slice(`${PREFIX}/native/`.length))',
    `      if (!nativeCandidate && method === 'GET' && pathname === \`\${PREFIX}/native/status\`) {
        return json(res, 200, { packagesManager: { enabled: false, packages: [] } })
      }
      return serveCandidateRpc(nativeCandidate, req, res, pathname.slice(\`\${PREFIX}/native/\`.length))`, 'native status route');
}

// Keep public test responses and pre-3.0.2 samples readable in Magpie.
export function patchChannelTestCompatibility(source) {
  source = replaceExact(source,
    '        const testModelId = state.modelTestIds?.get(entry)\n        const measured = modelAvailability(testModelId ?? entry.id, available, Boolean(entry.channel))',
    `        const testModelId = state.modelTestIds?.get(entry)
        const previous = available.manualResults?.[entry.id]
        const current = available.manualResults?.[testModelId]
        const usePrevious = previous && previous.stale !== true && (!current || current.stale === true || previous.at > current.at)
        const measured = modelAvailability(usePrevious ? entry.id : testModelId ?? entry.id, available, Boolean(entry.channel))`, 'public channel availability');
  return replaceExact(source, '        if (!controller.signal.aborted) json(res, 200, result)\n      } catch (error) {\n        if (!controller.signal.aborted) throw fail(error.status === 404',
    '        if (!controller.signal.aborted) json(res, 200, { ...result, model: body.model })\n      } catch (error) {\n        if (!controller.signal.aborted) throw fail(error.status === 404', 'public model test response');
}

export function patchWorkbenchStatusUi(source) {
  for (const [heading, notInstalled] of [
    ['工作台尚不可运行', '尚未安装独立工作台'],
    ['Workbench is not ready to run', 'Standalone workbench is not installed'],
    ['Рабочая область не готова к запуску', 'Отдельная рабочая область не установлена'],
  ]) {
    const before = `"engine.notReady":${JSON.stringify(heading)}`;
    source = replaceExact(source, before, `${before},"engine.notInstalled":${JSON.stringify(notInstalled)}`, 'workbench translation');
  }
  source = replaceExact(source,
    'o("engine.notReady")),O?.state?e("code",null,O.state):null)',
    'o(T?.reason==="MAGPIE_NOT_INSTALLED"?"engine.notInstalled":"engine.notReady")),O?.state&&T?.reason!=="MAGPIE_NOT_INSTALLED"?e("code",null,O.state):null)', 'optional workbench heading');
  return replaceExact(source,
    'T?.reason?e("p",{className:"ofm_note ofm_optionalreason"},e("code",null,T.reason)):null',
    'T?.reason&&!["MAGPIE_NOT_INSTALLED","MAGPIE_LAUNCHER_MISSING","MAGPIE_SIGNATURE_TRUST_MISSING"].includes(T.reason)?e("p",{className:"ofm_note ofm_optionalreason"},e("code",null,T.reason)):null', 'optional workbench message');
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
