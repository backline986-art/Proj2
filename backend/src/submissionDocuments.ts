import type { ProjectRecord, SubmittalTrackType } from "../../shared/src/types";
import type { AppDb } from "./db";
import { filledFormsByDocType, formContradictsPath } from "./ahjForms";
import { generatedDocFilesByType } from "./generatedDocFiles";
import { resolvePermitPath } from "./permitPath";
import { projectDocsByType, SUBMISSION_CONFIRMATION_DOC_TYPE } from "./projectDocuments";
import { docDisciplineFor, docFitsTrack } from "./docDiscipline";
// A deliberate import cycle: requiredDocuments imports this module's uploadedSubmissionDocuments /
// duplicateUploads, and this module asks requiredDocuments's requiredListCheck which utility
// documents an AHJ names (OD-4). Both use each other only inside function bodies, so ESM
// instantiation resolves it (function declarations are bound before either module evaluates).
import { requiredListCheck, WITH_PERMIT_DOC_TYPE } from "./requiredDocuments";
import { nemFiledWithPermit } from "./utilityFilingLookup";
import { createHash } from "node:crypto";
import fs from "node:fs";

/** One selection policy for learning and replay. An explicitly uploaded document
 * takes precedence over a filled form of the same type. Filled official forms are
 * filtered against the current permit path before merging (filledFormsByDocType), and
 * the generated package is read from its last render's manifest only when that render
 * was made on the current permit path (generatedDocFilesByType) — its worksheets carry
 * their own generated_* keys and never occupy an official form's key.
 *
 * AND IT IS SCOPED TO THE TRACK (docs-audit PLAN D3). `track` is REQUIRED: the filing this
 * run makes ("building", "electrical", "combo", "mpu", "permit" or "nem"), or an explicit
 * `null` for a legacy trackless stage that files everything. A run is handed only its own
 * track's documents plus the shared plan-set family — the ONE table in docDiscipline.ts, the
 * same one the staging gate reads — so an electrical run no longer carries the BCD 5952, the
 * building application, the utility bill or the meter photo (Michael 53266857: 16 keys). An AHJ
 * track takes a utility document only when that AHJ's own required list names it (OD-4).
 * Omitting the track throws rather than failing open: callers tsc cannot see (tests, scripts)
 * must say which filing they assemble. */
export function submissionDocumentsByType(db: AppDb, project: ProjectRecord, track: SubmittalTrackType | null): Record<string, string> {
  if (track === undefined) {
    throw new Error("submissionDocumentsByType: name the track this run files (null = every track) — an omitted track would hand a run every document the project holds.");
  }
  // Layering is one-directional and load-bearing (operator ruling 2026-09-21, "the bot can
  // attach them all"): the GENERATED package (transfer sheet, worksheets — rendered by
  // generatedDocFiles.ts) is the floor, the jurisdiction's own FILLED official forms outrank
  // it on any shared docType, and anything a person UPLOADED by hand outranks both.
  const permitPath = resolvePermitPath(project).path;
  const all: Record<string, string> = {
    ...generatedDocFilesByType(project.id, permitPath),
    ...filledFormsByDocType(db, project.id, permitPath),
    ...uploadedSubmissionDocuments(db, project),
  };
  if (track === null) return all;
  // Only an AHJ track holding a utility document needs to ask the AHJ's list.
  const needsAhjList = track !== "nem" && Object.keys(all).some((t) => docDisciplineFor(t).lane === "nem");
  const ahjNamed = needsAhjList ? utilityDocsNamedByAhj(db, project) : new Set<string>();
  return Object.fromEntries(Object.entries(all).filter(([docType]) => docFitsTrack(docType, track, ahjNamed)));
}

/**
 * The utility-lane docTypes this project's AHJ's OWN required list names — the job's cited
 * per-job lookup, else its shipped/seeded profile list (requiredListCheck: the same list the
 * packet's "required list" row reads). An item the list itself marks as entered in the portal or
 * as the other permit path's does not count. No list, or any failure reading it, names nothing:
 * the utility bill carries the account number, so the answer fails CLOSED (OD-4).
 */
function utilityDocsNamedByAhj(db: AppDb, project: ProjectRecord): Set<string> {
  const named = new Set<string>();
  // #664: a utility a person VERIFIED as filing inside the permit application — its application (and
  // only that: never the bill or the meter photo) travels in the permit packet.
  try {
    if (nemFiledWithPermit(db, project)) named.add(WITH_PERMIT_DOC_TYPE);
  } catch { /* fail closed: nothing added */ }
  try {
    const list = requiredListCheck(db, project, { required: [], presence: [], missingBlocking: [], missingAdvisory: [] });
    if (list.source === "unknown") return named;
    for (const item of list.items) {
      if (item.skipped) continue;
      for (const t of item.docTypes) if (docDisciplineFor(t).lane === "nem") named.add(t);
    }
  } catch { /* fail closed */ }
  return named;
}

/** Explicit wrong-path uploads cannot override a compatible generated form.
 * Generic applications remain valid; arbitrary body prose is not a title. */
// THE SAME FILE IS NEVER TWO DOCUMENTS. City of Jefferson's inverter_spec upload was byte-identical
// to its module_spec (1,051,462 bytes): an intake mis-slot the staging would have attached twice as
// two different documents. The first doc type in DUPLICATE_PRECEDENCE keeps the file; the later one
// is dropped from the upload set and reported, so the inventory can say "same file as …".
const DUPLICATE_PRECEDENCE = ["plan_set", "sld", "site_plan", "structural", "structural_letter", "stamped_plans", "module_spec", "inverter_spec",
  "racking_spec", "battery_spec", "ess_detail", "labels", "utility_bill", "meter_photo"];
//
// ONE SHEET THE SPLITTER CUT UNDER TWO TYPES IS NOT A MIS-SLOT (audit 2026-11-28). A combined
// "MODULE / INVERTER SPECIFICATION" sheet, and an AC module's one data sheet (docSplitter, the
// AC-module rule), are cut from the plan set into the module spec AND the inverter spec — the same
// bytes on purpose. Dropping the second left a portal's inverter-spec slot with no file. So two
// files that are both splitter cuts (`splitCuts`, splitCutFiles below) are reported as a `splitTwin`:
// the upload set KEEPS both, so each slot gets its sheet, and the inventory still words the row
// "same file as … confirm it covers …" (review of PR #303: without the report a combined sheet's
// inverter row lost its prompt to a person). A person's or the intake's byte-identical uploads are
// still one document, never a twin.
// `splitCuts` is required, not optional: a caller that forgot it would silently drop the file again.
export function splitCutFiles(db: AppDb, projectId: string): Set<string> {
  return new Set(db.query<{ stored_path: string | null }>(
    "SELECT stored_path FROM project_documents WHERE project_id = ? AND source = 'split'", [projectId],
  ).map((r) => String(r.stored_path ?? "")).filter(Boolean));
}
export function duplicateUploads(docs: Record<string, string>, splitCuts: ReadonlySet<string>): Array<{ docType: string; sameAs: string; splitTwin?: true }> {
  const rank = (t: string) => { const i = DUPLICATE_PRECEDENCE.indexOf(t); return i < 0 ? DUPLICATE_PRECEDENCE.length : i; };
  const hashes = new Map<string, string>();
  const out: Array<{ docType: string; sameAs: string; splitTwin?: true }> = [];
  // Two files of different length are never the same file, so only an upload whose length another
  // upload shares is read and hashed (#263: every job read used to hash every upload, plan set
  // included). If any upload cannot be sized, every upload is read as before.
  const sizeOf = new Map<string, number>();
  const sharing = new Map<number, number>();
  let allSized = true;
  for (const [type, file] of Object.entries(docs)) {
    try { const size = fs.statSync(file).size; sizeOf.set(type, size); sharing.set(size, (sharing.get(size) || 0) + 1); } catch { allSized = false; }
  }
  for (const [type, file] of Object.entries(docs).sort((a, b) => rank(a[0]) - rank(b[0]))) {
    if (allSized && sharing.get(sizeOf.get(type) as number) === 1) continue;
    let digest = "";
    try { digest = createHash("sha256").update(fs.readFileSync(file)).digest("hex"); } catch { continue; }
    const first = hashes.get(digest);
    if (first && first !== type) {
      out.push({ docType: type, sameAs: first, ...(splitCuts.has(file) && splitCuts.has(docs[first]) ? { splitTwin: true as const } : {}) });
    } else hashes.set(digest, type);
  }
  return out;
}

export function uploadedSubmissionDocuments(db: AppDb, project: ProjectRecord): Record<string, string> {
  const docs = projectDocsByType(db, project.id);
  // A filing's confirmation screenshot (#569) is evidence that it went, never a document to upload.
  delete docs[SUBMISSION_CONFIRMATION_DOC_TYPE];
  // A splitter twin is kept: one sheet cut under two types fills both slots.
  for (const dup of duplicateUploads(docs, splitCutFiles(db, project.id))) if (!dup.splitTwin) delete docs[dup.docType];
  const permitPath = resolvePermitPath(project).path;
  const rows = db.query<{ doc_type: string; stored_path: string; original_filename: string }>(
    "SELECT doc_type, stored_path, original_filename FROM project_documents WHERE project_id = ?", [project.id]);
  for (const row of rows) {
    if (!/^(building_application|permit_application|solar_checklist)$/.test(row.doc_type)) continue;
    if (docs[row.doc_type] !== row.stored_path) continue;
    if ((row.doc_type === "solar_checklist" && permitPath === "engineered")
      || formContradictsPath(row.original_filename, permitPath)) delete docs[row.doc_type];
  }
  return docs;
}

/** Re-read project + selected file immediately before each actual upload. A path
 * change or replacement during a long browser run must stop the old payload.
 *
 * `scope` names the filing. `{ track }` compares against the SAME track-scoped map the run
 * was handed (docs-audit PLAN D3), so an attach of a document outside the track throws —
 * defense in depth behind the scoped payload. The legacy boolean (true = an AHJ run, false =
 * the utility run) still compares against the every-track map, exactly as before; its callers
 * are handed a scoped payload already and move to `{ track }` in their own files' rounds. */
export function uploadDocumentGuard(
  db: AppDb,
  projectId: string,
  scope: boolean | { track: SubmittalTrackType | null },
): (docType: string, file: string) => void {
  const track = typeof scope === "boolean" ? null : scope.track;
  const permitLane = typeof scope === "boolean" ? scope : track !== "nem";
  return (docType, file) => {
    const row = db.get<Record<string, unknown>>("SELECT * FROM projects WHERE id = ?", [projectId]);
    if (!row) throw new Error("Project no longer exists; upload stopped.");
    const project = { id: projectId, state: row.state, ahj: row.ahj, city: row.city, utility: row.utility,
      parserSnapshot: JSON.parse(String(row.parser_json || "{}")) } as ProjectRecord;
    if (permitLane && resolvePermitPath(project).path === "unknown") throw new Error("Permit path changed or is unknown; upload stopped.");
    if (submissionDocumentsByType(db, project, track)[docType] !== file) {
      // The leading words are a matching key: portalRecipes' run-failure attribution reads
      // "document changed or no longer matches" as a DOCUMENT gate, never the recipe's fault.
      throw new Error(`The ${docType} document changed or no longer matches this permit path${track ? ` or the ${track} filing` : ""}. Rebuild and restart the run.`);
    }
  };
}
