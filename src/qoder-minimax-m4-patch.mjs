// Qoder (Global & China) MiniMax-M4 fallback catalog patch.
//
// Adds MiniMax-M4 (`mmodel_latest`) to both `QODER_FALLBACK_MODELS` and
// `QODER_CN_FALLBACK_MODELS` in the upstream channel bundle so it is available
// during limited-time free campaigns even before a live catalog refresh or when
// the live catalog endpoint is unreachable.
//
// Anchors are matched line-ending agnostically (LF/CRLF), applied idempotently,
// and fail closed if the upstream bundle shape no longer matches.

const MINIMAX_M4_ENTRY =
  '{ id: "mmodel_latest", name: "MiniMax-M4", contextWindow: 1e6, supportsImage: true, supportsThinking: true, isFree: true, priceFactor: 0, originalPriceFactor: 0.2, efforts: ["low", "medium", "high", "xhigh", "max"], defaultEffort: "xhigh" },';

const QODER_GLOBAL_START = 'var QODER_FALLBACK_MODELS = [';
const QODER_GLOBAL_END = 'var QODER = {';
const QODER_GLOBAL_ANCHOR =
  '  { id: "mmodel", name: "MiniMax-M3", contextWindow: 1e6, supportsImage: true, supportsThinking: false, priceFactor: 0.2 }';

const QODER_CN_START = 'var QODER_CN_FALLBACK_MODELS = [';
const QODER_CN_END = 'var QODER_CN = {';
const QODER_CN_ANCHOR =
  '  { id: "mmodel", name: "MiniMax-M2.7", contextWindow: 2e5, priceFactor: 0.2 }';

function sliceSection(source, startMarker, endMarker, label) {
  const start = source.indexOf(startMarker);
  if (start === -1) throw new Error(`qoder minimax-m4 patch: ${label} start marker not found`);
  const end = source.indexOf(endMarker, start + startMarker.length);
  if (end === -1) throw new Error(`qoder minimax-m4 patch: ${label} end marker not found`);
  return { start, end, body: source.slice(start, end) };
}

function sectionHasM4(source, startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  if (start === -1) return false;
  const end = source.indexOf(endMarker, start + startMarker.length);
  if (end === -1) return false;
  return source.slice(start, end).includes('"mmodel_latest"');
}

function insertBeforeInSection(source, startMarker, endMarker, anchor, label, newline) {
  const { start, end, body } = sliceSection(source, startMarker, endMarker, label);
  if (body.includes('"mmodel_latest"')) return source;
  const escaped = anchor.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`^${escaped}$`, 'gm');
  const hits = [...body.matchAll(pattern)];
  if (hits.length !== 1) {
    throw new Error(`qoder minimax-m4 patch: ${label} anchor matched ${hits.length} time(s), expected exactly 1`);
  }
  const updatedBody = body.replace(pattern, () => `  ${MINIMAX_M4_ENTRY}${newline}${anchor}`);
  return source.slice(0, start) + updatedBody + source.slice(end);
}

/** True when both Qoder Global and Qoder CN fallback tables include MiniMax-M4 (`mmodel_latest`). */
export function qoderMiniMaxM4Patched(source) {
  return (
    sectionHasM4(source, QODER_GLOBAL_START, QODER_GLOBAL_END) &&
    sectionHasM4(source, QODER_CN_START, QODER_CN_END)
  );
}

/**
 * Add MiniMax-M4 (`mmodel_latest`) to both Qoder Global and Qoder China
 * fallback tables in a channel bundle.
 *
 * Idempotent: returns `source` unchanged when both tables already contain
 * `"mmodel_latest"`. Fail-closed: throws if either table or anchor is missing
 * or ambiguous.
 *
 * @param {string} source the upstream channel bundle text
 * @returns {string} the patched bundle text
 */
export function applyQoderMiniMaxM4Patch(source) {
  if (qoderMiniMaxM4Patched(source)) return source;
  const newline = source.includes('\r\n') ? '\r\n' : '\n';
  let out = insertBeforeInSection(source, QODER_GLOBAL_START, QODER_GLOBAL_END, QODER_GLOBAL_ANCHOR, 'QODER_FALLBACK_MODELS', newline);
  out = insertBeforeInSection(out, QODER_CN_START, QODER_CN_END, QODER_CN_ANCHOR, 'QODER_CN_FALLBACK_MODELS', newline);
  if (!qoderMiniMaxM4Patched(out)) {
    throw new Error('qoder minimax-m4 patch: anchors matched but mmodel_latest was not added to both tables');
  }
  return out;
}
