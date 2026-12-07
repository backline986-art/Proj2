// NEW VS EXISTING SYSTEM IS THE JOB'S ANSWER, READ FROM THE OPTIONS (#379) — the shared predicate,
// vocabulary and mapping (shared/src/perJobQuestions.ts + systemNewnessVocabulary.ts).
//
// A learn on one job froze "Change to an existing … system" into an "Application Type" select of a
// shared recipe; a new-system job replayed it and the portal refused (a change must be filed on the
// original record). The label carries no signal — only the options do. Pinned here:
//   MUST-PASS  P1 select options, P2 radio group read from its section, P3/P4 an old literal with no
//              options, P6 ambiguous options give no answer, the job's answer (NEW only from a person,
//              EXISTING from evidence, a conflict named), check steps read as a choice for every key.
//   MUST-EXCLUDE  E1 a terms checkbox, E2 a program list and a constant, E3 a building work type with
//              bare "New" / "Addition" / "Alteration", E4 options with no vocabulary, E6 storage /
//              export labels keep their own rules; E3c an application-kind list (New / Revision /
//              Renewal) with no system word.
// Browser-free, no DB. Run: npx tsx backend/test/systemNewnessPredicate.test.ts
import {
  SYSTEM_NEWNESS_KEY, jobSystemNewness, perJobAnswerKeyFor, perJobQuestionText, perJobStepEvidence,
  samePerJobAnswer, systemNewnessOfAnswer, systemNewnessOfOption, systemNewnessOptionFor, asksAPersonForThisJob,
  perJobPortalQuestionOfField,
} from "../../shared/src/perJobQuestions";

let failures = 0;
let total = 0;
const check = (label: string, ok: boolean, detail = ""): void => {
  total++;
  if (ok) console.log(`  ok   - ${label}`);
  else { failures++; console.error(`  FAIL - ${label}${detail ? `\n         ${detail}` : ""}`); }
};
const keyOf = (text: string, ev: Parameters<typeof perJobAnswerKeyFor>[1]) => perJobAnswerKeyFor(text, ev);

const P1 = ["-- Select --", "New system", "Change to an existing system"];
const P2 = ["New installation", "Addition to existing system"];
const P6 = ["New system", "Addition to existing system", "Addition of storage only to an existing system"];

// ── the vocabulary ──────────────────────────────────────────────────────────
check("vocabulary: 'New system' speaks NEW, 'Change to an existing system' speaks EXISTING",
  systemNewnessOfOption("New system") === "new" && systemNewnessOfOption("Change to an existing system") === "existing");
check("vocabulary: 'New installation' NEW, 'Addition to existing system' EXISTING, 'Modification to existing PV' EXISTING",
  systemNewnessOfOption("New installation") === "new" && systemNewnessOfOption("Addition to existing system") === "existing"
  && systemNewnessOfOption("Modification to existing PV") === "existing");
check("E3 vocabulary: bare 'New' / 'Addition' / 'Alteration' / 'Existing building area' / 'Existing service' speak nothing",
  ["New", "Addition", "Alteration", "Existing building area", "Existing service", "Existing panel"].every((o) => systemNewnessOfOption(o) === null));
check("E2 vocabulary: a program choice ('Net Metering', 'Rebates') speaks nothing",
  systemNewnessOfOption("Net Metering") === null && systemNewnessOfOption("Rebates") === null);

// ── the predicate ───────────────────────────────────────────────────────────
check("P1 a select labelled 'Application Type' with New / Change options is the key",
  keyOf("Application Type", { control: "select", options: P1 }) === SYSTEM_NEWNESS_KEY);
check("P1 ...and its recorded answer on the select (options known) keeps it the key",
  keyOf("Application Type", { control: "select", answer: "Change to an existing system", options: P1 }) === SYSTEM_NEWNESS_KEY);
const radioStep = {
  action: "check", selector: { css: "#addExisting", label: "Addition to existing system" }, note: "Addition to existing system",
  fingerprint: { section: "Is this a new installation or an addition to an existing system?" },
};
check("P2/P4 a check step is a choice, its question read from its section",
  perJobQuestionText(radioStep) === "Is this a new installation or an addition to an existing system?"
  && perJobStepEvidence(radioStep).control === "choice" && perJobStepEvidence(radioStep).answer === "Addition to existing system");
check("P4 an old radio literal (no options) is the key by its recorded option",
  keyOf(perJobQuestionText(radioStep), perJobStepEvidence(radioStep)) === SYSTEM_NEWNESS_KEY);
check("P2 a learn radio group (options = the sibling labels) is the key",
  keyOf("Is this a new installation or an addition to an existing system?", { control: "choice", options: P2 }) === SYSTEM_NEWNESS_KEY);
const oldSelect = { action: "select", selector: { css: "#apptype", label: "Application Type" }, note: "Application Type", value: "Change to an existing system" };
check("P3 an old select literal (no options) is the key by its recorded answer",
  keyOf(perJobQuestionText(oldSelect), perJobStepEvidence(oldSelect)) === SYSTEM_NEWNESS_KEY);
check("P6 an ambiguous option list is still the question (it offers both sides)",
  keyOf("Application Type", { control: "select", options: P6 }) === SYSTEM_NEWNESS_KEY);
check("a text box is never this key, whatever it holds",
  keyOf("Application Type", { control: "text", answer: "New system" }) === null);

check("E1 an 'I agree to the terms and conditions' checkbox (no section) is no per-job key",
  keyOf(perJobQuestionText({ action: "check", selector: { label: "I agree to the terms and conditions" } }),
    perJobStepEvidence({ action: "check", selector: { label: "I agree to the terms and conditions" } })) === null);
check("E2 the program choice the recipe is FOR stays literal",
  keyOf("Program", { control: "select", answer: "Net Metering", options: ["Net Metering", "Rebates"] }) === null
  && keyOf("Program", { control: "select", answer: "Net Metering" }) === null);
check("E2 a constant ('Customer Type = Residential') stays literal",
  keyOf("Customer Type", { control: "select", answer: "Residential", options: ["Commercial", "Residential"] }) === null);
check("E3 a permit 'Type of Work' select with bare New / Addition / Alteration is not this key (by options or by recorded 'New')",
  keyOf("Type of Work", { control: "select", options: ["New", "Addition", "Alteration"] }) === null
  && keyOf("Type of Work", { control: "select", answer: "New" }) === null);
// Helm (#671): an application-kind list with no system word ("New" / "Revision" / "Renewal") is a
// record lifecycle, not this question: by its options, by a recorded "New", as a radio, or as a field.
const E3R = ["New", "Revision", "Renewal"];
check("E3c an 'Application Type' of bare New / Revision / Renewal is not this key (select, recorded 'New', radio, learn field)",
  keyOf("Application Type", { control: "select", options: E3R }) === null
  && keyOf("Application Type", { control: "select", answer: "New", options: E3R }) === null
  && keyOf("Application Type", { control: "select", answer: "New" }) === null
  && keyOf(perJobQuestionText({ action: "check", selector: { label: "New" }, fingerprint: { section: "Application Type" } }),
    perJobStepEvidence({ action: "check", selector: { label: "New" } })) === null
  && keyOf("Application Type", { control: "choice", options: E3R }) === null
  && perJobPortalQuestionOfField({ label: "Application Type", fieldType: "select", options: E3R })?.key !== SYSTEM_NEWNESS_KEY
  && E3R.every((o) => systemNewnessOfOption(o) === null));
check("E4 options with no existing-system vocabulary leave the control untouched",
  keyOf("Project includes any of the following", { control: "select", answer: "Not Applicable", options: ["Not Applicable", "Pool", "Spa"] }) === null);
check("E4 options that speak only ONE side are not the question",
  keyOf("Program", { control: "select", options: ["New Net Metering application", "Rebates"] }) === null);
check("E3b a building work type that names solar is not this key: 'Addition/Alteration - Solar PV' as an old literal or among its options",
  keyOf("Type of Work", { control: "select", answer: "Addition/Alteration - Solar PV" }) === null
  && keyOf("Work Description", { control: "select", answer: "Addition/Alteration - Solar PV" }) === null
  && keyOf("Work Description", { control: "select", options: ["New Construction - Solar PV", "Addition/Alteration - Solar PV"] }) === null);
check("E3b a record-type radio ('Solar PV - New Installation' under 'Select a Record Type') is not this key",
  keyOf(perJobQuestionText({ action: "check", selector: { label: "Solar PV - New Installation" }, fingerprint: { section: "Select a Record Type" } }),
    perJobStepEvidence({ action: "check", selector: { label: "Solar PV - New Installation" } })) === null
  && keyOf("Record Type", { control: "choice", options: ["Solar PV - New Installation", "Solar PV - Addition to Existing System"] }) === null);
check("E3b ...while a utility's own question with the same nouns still is (P1/P2 unaffected)",
  keyOf("Application Type", { control: "select", options: ["New solar installation", "Addition to an existing solar system"] }) === SYSTEM_NEWNESS_KEY);
check("E6 a storage label keeps its own rule, never this key (options speak the vocabulary)",
  keyOf("Energy storage", { control: "select", options: ["New battery system", "Battery added to existing system"] }) === null);
check("E6 an export-limiting label keeps its own rule",
  keyOf("Export limiting", { control: "select", options: ["New system", "Existing system"] }) === null);
check("existing keys unchanged: ownership select still binds ownershipModel",
  keyOf("Will the System be Customer-Owned or Third-Party Owned?", { control: "select", answer: "Customer-Owned" }) === "ownershipModel");
check("radio support holds for every key: an ownership radio read with its section binds ownershipModel",
  keyOf(perJobQuestionText({ action: "check", selector: { label: "Customer-Owned" }, fingerprint: { section: "Will the System be Customer-Owned or Third-Party Owned?" } }),
    perJobStepEvidence({ action: "check", selector: { label: "Customer-Owned" } })) === "ownershipModel");

// ── the job's answer ────────────────────────────────────────────────────────
const unknown = jobSystemNewness({});
check("NEW is never inferred from missing evidence (no answer, no evidence = unknown)", unknown.side === null && unknown.value === "");
check("hasExistingSystem 'No' (or blank) is not a NEW answer", jobSystemNewness({ hasExistingSystem: "No" }).side === null);
const ev = jobSystemNewness({ hasExistingSystem: "Yes" });
check("affirmative evidence answers EXISTING", ev.side === "existing" && systemNewnessOfAnswer(ev.value) === "existing");
const person = jobSystemNewness({ personAnswer: "New system" });
check("a person's NEW answer answers NEW, in their own words", person.side === "new" && person.value === "New system");
const clash = jobSystemNewness({ personAnswer: "New installation", hasExistingSystem: "Yes" });
check("P7 a person's NEW beside existing evidence is a named conflict: unknown",
  clash.side === null && clash.value === "" && /existing system/i.test(clash.conflict));
check("a person's EXISTING with existing evidence agrees", jobSystemNewness({ personAnswer: "Existing", hasExistingSystem: "Yes" }).side === "existing");

// ── the one mapping ─────────────────────────────────────────────────────────
check("P1 NEW maps to 'New system', EXISTING to 'Change to an existing system'",
  systemNewnessOptionFor("New system", P1) === "New system" && systemNewnessOptionFor("Existing system", P1) === "Change to an existing system");
check("P2 NEW maps to 'New installation', EXISTING to 'Addition to existing system'",
  systemNewnessOptionFor("New", P2) === "New installation" && systemNewnessOptionFor("Existing system", P2) === "Addition to existing system");
check("an answer equal to one offered option's text picks that option",
  systemNewnessOptionFor("Addition of storage only to an existing system", P6) === "Addition of storage only to an existing system");
check("P6 EXISTING on an ambiguous list gives no answer (never a pick by position)", systemNewnessOptionFor("Existing system", P6) === null);
check("an unknown answer gives no answer", systemNewnessOptionFor("", P1) === null && systemNewnessOptionFor("maybe", P1) === null);
check("no option speaking the side gives no answer", systemNewnessOptionFor("New", ["Change to an existing system"]) === null);

// ── same answer (the #330 stamp hand-off, P8) ───────────────────────────────
check("P8 the recorded 'Change to an existing system' and the job's 'Existing system' are the same answer",
  samePerJobAnswer(SYSTEM_NEWNESS_KEY, "Change to an existing system", "Existing system"));
check("P8 ...and a NEW job's answer is a different one", !samePerJobAnswer(SYSTEM_NEWNESS_KEY, "Change to an existing system", "New system"));
check("P8 an unknown job answer is never the same", !samePerJobAnswer(SYSTEM_NEWNESS_KEY, "Change to an existing system", ""));

// ── #379 review: an existing SITE / CUSTOMER / LOCATION is the place's, not the system's ──
// Invented wordings in the shape real utility forms use.
const SITE_NEW = "This is a new generating system at an existing site.";
const SITE_NEWBUILD = "This is a new generating system at a new construction site.";
const SITE_ADD = "This is an addition to an existing generating system.";
const SITE_OPTIONS = ["-- Select --", SITE_NEW, SITE_NEWBUILD, SITE_ADD];
check("R1 must-classify NEW: a new system at an existing site / location / for an existing customer",
  systemNewnessOfOption(SITE_NEW) === "new"
  && systemNewnessOfOption("New solar system at an existing location") === "new"
  && systemNewnessOfOption("New net metering system for an existing customer") === "new"
  && systemNewnessOfOption("New generation system at an existing home") === "new");
check("R1 must-classify NEW: a new system at a new construction site", systemNewnessOfOption(SITE_NEWBUILD) === "new");
check("R1 must-classify EXISTING still: an addition to an existing system; a change to an existing system at an existing site",
  systemNewnessOfOption(SITE_ADD) === "existing"
  && systemNewnessOfOption("Change to an existing system at an existing site") === "existing"
  && systemNewnessOfOption("Existing net metering customer") === "existing");
check("R1 must-exclude: 'Existing Customer without Generation' (and its negated kin) speaks neither side",
  systemNewnessOfOption("Existing Customer without Generation") === null
  && systemNewnessOfOption("Existing customer with no generation") === null
  && systemNewnessOfOption("Existing Customer with Generation") === null
  && systemNewnessOfOption("New Construction - Solar PV") === null
  && systemNewnessOfOption("No existing generating system on site") === null);
check("R1 an optionless old literal that speaks neither side is NOT the key (keeps replaying as recorded)",
  keyOf("Application Type", { control: "select", answer: "Existing Customer without Generation" }) === null);
check("R1 an optionless old literal that speaks BOTH sides is not the key (no guess between sides)",
  keyOf("Application Type", { control: "select", answer: "New system replacing part of an existing system" }) === null);
check("R1 an optionless old literal that names a new system at an existing site IS the key",
  keyOf("Description of Service", { control: "select", answer: SITE_NEW }) === SYSTEM_NEWNESS_KEY);
check("R1 the three-option site list is the question (both sides offered)",
  keyOf("Description of Service", { control: "select", options: SITE_OPTIONS }) === SYSTEM_NEWNESS_KEY);
check("R1 EXISTING maps to the one addition option; NEW is ambiguous between the two sites with nothing recorded",
  systemNewnessOptionFor("Existing system", SITE_OPTIONS) === SITE_ADD && systemNewnessOptionFor("New system", SITE_OPTIONS) === null);
check("R1 the recorded option breaks a same-side tie (as that recipe replayed before)",
  systemNewnessOptionFor("New system", SITE_OPTIONS, SITE_NEW) === SITE_NEW
  && systemNewnessOptionFor("New system", SITE_OPTIONS, SITE_NEWBUILD) === SITE_NEWBUILD);
check("R1 ...but never for the other side, and never answers on its own",
  systemNewnessOptionFor("New system", SITE_OPTIONS, SITE_ADD) === null
  && systemNewnessOptionFor("", SITE_OPTIONS, SITE_NEW) === null
  && systemNewnessOptionFor("Existing system", SITE_OPTIONS, SITE_NEW) === SITE_ADD);
check("R1 P8: a recorded new-at-an-existing-site answer and the job's 'New system' are the same answer",
  samePerJobAnswer(SYSTEM_NEWNESS_KEY, SITE_NEW, "New system") && !samePerJobAnswer(SYSTEM_NEWNESS_KEY, SITE_NEW, "Existing system"));

// ── a person is asked it ────────────────────────────────────────────────────
check("the key is asked of a person (no standing answer)", asksAPersonForThisJob(SYSTEM_NEWNESS_KEY));
const q = perJobPortalQuestionOfField({ label: "Application Type", fieldType: "select", options: P1 });
check("P5 a learn field becomes a portal question for a person, in the portal's words and options",
  q?.key === SYSTEM_NEWNESS_KEY && q.options.join("|") === "New system|Change to an existing system", JSON.stringify(q));

console.log(`\n${total - failures}/${total} new-vs-existing predicate checks passed.`);
if (failures) process.exit(1);
