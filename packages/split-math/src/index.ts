// Money math for Dibs. Pure, deterministic, integer cents only (see docs/SPEC.md §5).
export { allocate } from "./allocate.js";
export { expandUnits } from "./expand-units.js";
export { tipCents, type Tip } from "./tip-cents.js";
export { formatCents, parseCents } from "./cents-text.js";
export {
  computeSplit,
  type ClaimedUnit,
  type ParticipantSplit,
  type SplitInput,
  type SplitResult,
} from "./compute-split.js";
export { formatBps, parsePercentBps } from "./percent-text.js";
export {
  checkDraft,
  LIMITS,
  mergeLines,
  type CheckStatus,
  type Draft,
  type DraftChecks,
  type DraftLine,
  type LimitViolation,
} from "./draft.js";
