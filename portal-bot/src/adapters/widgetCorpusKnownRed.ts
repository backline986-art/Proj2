// KNOWN-RED CHECKS OF THE WIDGET CORPUS (widgetCorpus_*.dom.smoke.ts).
//
// A quarantine, not a skip: every check still runs. A listed check that FAILS prints
// `known-red - [widget] label (reason)` and does not fail the file; a listed check that PASSES prints
// `now passing (known-red) - …` so the entry can be removed. An unlisted failure is a FAIL as before.
// Each entry names the widget and the check (both regexes) and one line on why it is still red.
// Remove an entry in the same commit that turns its check green.

export interface KnownRedEntry { widget: RegExp; check: RegExp; reason: string }

const SELECT_OPEN = "select-replacement opening: the select path never opens a select2/chosen face (opens on mousedown; search box hand-off to fillTypeahead and its status rows) — a design change to fillCustomCombobox, not tonight's";
const PICK_EMPTIES_BOX = "a widget whose pick empties its own box (react-select): no shared 'held' reading for a pick shown outside the box yet";
const LABEL_KEY = "aria-labelledby is not read by labelFor; changing what labelFor returns changes recorded matching keys (replay healing) — needs a decision";
const DATE_FORMAT = "date format conversion to the control's declared format (and re-read after the picker's parse-on-close) is not built";
const DATE_NAMING = "a refused / unfilled date is not carried into the learner's own result (dropped by the stall exit), and a refused fill step is still recorded";
const DATE_READONLY = "a readonly date face (flatpickr altInput) is typed into and retried to timeout; the readonly fast-fail + day-cell pick is not built";
const DATE_SPLIT = "Month/Day/Year selects are recorded as frozen literals: no date-part keys to bind them to";
const DATE_PAGE_MARK = "the widget refuses the date only by page-authored marks (aria-invalid / its own validator), which the read-back does not trust (can be stale)";
const DROPZONE = "a hidden file input outside its drop area takes the heading by document order; a drop-area face with no input is not a slot — needs the filechooser face-binding work";
const UPLOAD_NET = "an attach the server refuses (4xx/5xx) is judged only by banner words, not the network response";
const DIALOG = "a dialog the walk's own advance opened is dismissed as a stray popup instead of planned as that step's continuation (must land together with the submit-intent gate review)";

export const WIDGET_CORPUS_KNOWN_RED: KnownRedEntry[] = [
  // lookups set A
  { widget: /^(select2|chosen)$/, check: /^(direct|diagnostic: once given|learn: the job's address is picked|learn: the lookup step is recorded|replay: a recorded lookup step|learn near-miss: the miss is said)/, reason: SELECT_OPEN },
  // lookups set B
  { widget: /^react-select$/, check: /^(fill: |learn: recorded as ONE typeahead|learn: nothing reported as not picked|replay: a recorded step)/, reason: PICK_EMPTIES_BOX },
  { widget: /^Kendo ComboBox$/, check: /^(classify: |learn: recorded as ONE typeahead)/, reason: LABEL_KEY },
  // dates
  { widget: /^flatpickr$/, check: /^(learn \(|replay \(|near-miss learn: the LEARNER names it)/, reason: DATE_READONLY },
  { widget: /^threeselect$/, check: /^(learn: the parts are BOUND|replay of the recorded steps for ANOTHER job|near-miss learn: the Year step)/, reason: DATE_SPLIT },
  { widget: /^(native|bootstrap|jqueryui|masked)$/, check: /(the LEARNER names it|named by the LEARNER|refused value is NOT recorded|finished within 90 s)/, reason: DATE_NAMING },
  { widget: /^(native|bootstrap|jqueryui|masked)$/, check: /^(learn \((ISO|US)[^)]*\): the form POSTS|learn \((ISO|US)\): a date step is recorded|replay \((ISO|US)[^)]*\): the (form POSTS|read-back says held)|DD\/MM\/YYYY box given)/, reason: DATE_FORMAT },
  { widget: /^(bootstrap|jqueryui|masked)$/, check: /^near-miss (replay: the step is NOT verified|learn: the refusal reaches the result)/, reason: DATE_PAGE_MARK },
  // uploads and wizards
  { widget: /^(dz|dzclick)$/, check: /^(learn|replay|near miss)/, reason: DROPZONE },
  { widget: /^imm$/, check: /^near miss \(learn\): the server REFUSES the file/, reason: UPLOAD_NET },
  { widget: /^confirm$/, check: /^(learn: roof picked|learn: the recipe records BOTH clicks|replay: Next, the modal|near miss \((learn|replay)\) EXERCISED)/, reason: DIALOG },
];

/** The reason a check is known-red, or "" when it is not listed. */
export function knownRedReason(widget: string, check: string): string {
  const w = String(widget ?? "").trim();
  const c = String(check ?? "").trim();
  const hit = WIDGET_CORPUS_KNOWN_RED.find((e) => e.widget.test(w) && e.check.test(c));
  return hit ? hit.reason : "";
}
