// ONE CONTACT, ONE IDENTITY.
//
// A portal contact block (an Accela "Contact Information" dialog, a PowerClerk contact card) is
// ONE person or company. Every name / business / address / email / phone box in it answers for the
// SAME identity — the one its SECTION names. Live City of Corvallis electrical learn, 2026-09-28:
// the Applicant dialog came out as the HOMEOWNER's full name, mailing address and e-mail beside
// the COMPANY's business name and office phone. The same portal's building recipe (learned an hour
// earlier, operator-approved) binds that dialog to the installer's keys, every box.
//
// One set of predicates, asked by the learner's contact pass and its dialog guard (portal-bot
// autoLearnAdapter), the section-email pass (same file), and the replay binder
// (backend recipeReplayBinding R10), so the three cannot disagree about which identity a section
// names or which key a box takes.
//
//   contactSectionRole(heading)   which identity a SECTION HEADING names (company / owner / none)
//   isOptionalExtraSection(text)  "Optional additional inspection contact." — left empty
//   planContactSections(...)      heading order, never position: which section gets which identity
//   contactFieldKind(label)       which part of an identity a box asks for (name, business, …)
//   contactKeyFor(role, kind)     the recipe key that box binds to for that identity
//   contactKeyRole(key)           the identity + kind a recipe key belongs to (both directions)

export type ContactRole = "company" | "owner";

export type ContactFieldKind =
  | "fullName" | "firstName" | "lastName" | "business"
  | "street" | "city" | "state" | "zip" | "email" | "phone";

/** Whose track a filing is on. On a PERMIT portal "Applicant" is the filing company (the operator's
 *  Accela recipes, and every Oregon ePermitting walk); on a utility interconnection "applicant" is
 *  the customer, as fillSectionEmails has always read it. */
export type ContactTrack = "permit" | "nem";

function norm(text: string | null | undefined): string {
  return String(text ?? "").replace(/\s+/g, " ").replace(/[*:]+/g, " ").trim().toLowerCase();
}

// Word-anchored on purpose (filter lists fail both ways): "owner" must not fire inside "business
// owner"'s neighbours by accident, "contractor" must not read "subcontractor agreement" as a
// section, and every term is tested MUST-PASS and MUST-EXCLUDE (contactIdentity.test).
const COMPANY_SECTION = /\b(?:contractors?|licensed professionals?|installers?|permit applicant|inspection contacts?|contractor contact|preparer)\b/;
const APPLICANT = /\bapplicants?\b/;
const OWNER_SECTION = /\b(?:property owners?|home ?owners?|owners?|site contacts?|on[- ]site contact|customers?|account holders?|generation system owner)\b/;
// A heading that names no one's identity, whatever else it says.
const NOT_A_PARTY = /\b(?:billing|emergency|designer|engineer|tenant|property manager|interested party|complainant|city staff)\b/;

/** IS THIS CONTROL A CONTACT SECTION'S OPENER — the click that opens a section's contact dialog
 *  ("Add New", "Select from Account", "Edit", "Add Contact")? Asked of a control's own words (its
 *  label / accessible name / text, or a recorded step's name + note) by the learner (whose dialog
 *  opens next; which re-opens are refused), the replay (its dialog guard; a dialog step is not a
 *  page advance) and the replay binder (R10's contact blocks) — ONE answer. A "Look Up" (a search)
 *  is not one. */
const CONTACT_OPENER = /\b(?:add new|select from account|edit|add (?:a |new )?contact)\b/i;
export function isContactOpener(words: string | null | undefined): boolean {
  return CONTACT_OPENER.test(String(words ?? ""));
}

/** WHICH IDENTITY DOES THIS SECTION HEADING NAME? null when it names none, or names BOTH
 *  ("Owner/Applicant", "Applicant or Owner") — a block that could be either is never guessed. */
export function contactSectionRole(heading: string | null | undefined, opts: { track?: ContactTrack } = {}): ContactRole | null {
  const h = norm(heading);
  if (!h) return null;
  if (NOT_A_PARTY.test(h)) return null;
  const track = opts.track ?? "permit";
  const company = COMPANY_SECTION.test(h) || (track === "permit" && APPLICANT.test(h));
  const owner = OWNER_SECTION.test(h) || (track === "nem" && APPLICANT.test(h));
  if (company && owner) return null;
  if (company) return "company";
  if (owner) return "owner";
  return null;
}

/** "Optional additional inspection contact." A section the portal itself calls OPTIONAL is left
 *  empty — the building learn left Corvallis's second Inspection Contact empty and the operator
 *  approved it. Anchored on "optional": the APPLICANT section's own instruction says "To add
 *  additional contacts, please call or email us", which is not an optional section. */
export function isOptionalExtraSection(text: string | null | undefined): boolean {
  return /\boptional\b/.test(norm(text));
}

export interface ContactSectionOnPage {
  /** The section's heading ("Applicant", "Inspection Contact", "Licensed Professional"). */
  heading: string;
  /** The section's instruction text (for "Optional additional …"). */
  text?: string;
  /** The section offers an Add New control (a Look Up section does not). */
  canAdd?: boolean;
}

export interface ContactSectionPlan {
  index: number;
  heading: string;
  role: ContactRole | null;
  why: string;
}

/** WHICH SECTION GETS WHICH IDENTITY — by HEADING, never by position. Corvallis Step 4 prints
 *  Licensed Professional (a CCB look-up), Inspection Contact, and a second, optional Inspection
 *  Contact: position 0/1 would have put the company in the look-up and the HOMEOWNER in the
 *  optional box. A heading that names no identity, an optional section, a repeat of a heading
 *  already planned, and a section with no Add New are all left alone, each with its reason. */
export function planContactSections(sections: ContactSectionOnPage[], opts: { track?: ContactTrack } = {}): ContactSectionPlan[] {
  const seen = new Set<string>();
  return sections.map((s, index) => {
    const heading = String(s.heading ?? "").replace(/\s+/g, " ").trim();
    const key = norm(heading);
    const role = contactSectionRole(heading, opts);
    if (!role) return { index, heading, role: null, why: heading ? "the heading names no identity" : "no heading found" };
    if (isOptionalExtraSection(s.text) || isOptionalExtraSection(heading)) return { index, heading, role: null, why: "the portal calls this section optional — left empty" };
    if (seen.has(key)) return { index, heading, role: null, why: "a repeat of a section already filled — left empty" };
    if (s.canAdd === false) return { index, heading, role: null, why: "no Add New control (a look-up section)" };
    seen.add(key);
    return { index, heading, role, why: role === "company" ? "the filing company" : "the property owner" };
  });
}

/** WHICH PART OF AN IDENTITY DOES THIS BOX ASK FOR? null for anything else in a contact dialog
 *  ("Type:", "Title", "Fax", "Address Line 2"). */
export function contactFieldKind(label: string | null | undefined): ContactFieldKind | null {
  const l = norm(label).replace(/\(.*?\)/g, " ").replace(/\s+/g, " ").trim();
  if (!l) return null;
  if (/\bfax\b/.test(l)) return null;
  // A SECOND phone / e-mail is not the identity's ("Secondary Phone:" on Oregon ePermitting's contact
  // dialog, which the approved Coos Bay recipe always left blank — the learner's own phone selector
  // already excludes it). Only the primary box binds; the rest are left as the portal has them.
  if (/\b(?:phone|telephone|mobile|cell|e-?mail)\b/.test(l) && /\b(?:secondary|alternate|alt|other|second|2nd|additional)\b|\b(?:phone|e-?mail)\s*#?\s*2\b/.test(l)) return null;
  // ONE BOX ASKING FOR CITY, STATE AND ZIP TOGETHER is none of the three (#687): typing only the zip
  // into "Contractor City State Zip" is a wrong fill, not a part of one. That box binds to the
  // composite key (contractorBlockKey), never to a part.
  if (isCityStateZipLabel(label)) return null;
  if (/\bfirst\s*name\b|\bgiven name\b/.test(l)) return "firstName";
  if (/\blast\s*name\b|\bsurname\b|\bfamily name\b/.test(l)) return "lastName";
  // "<WHOSE> ADDRESS" IS A STREET LINE (#687, a permit page's "Contractor Address"). Asked before the
  // business-name rule, which would otherwise read "Business Address" as the company's NAME. An
  // e-mail address and a second address line are not it.
  if (/\b(?:contractors?|installers?|company|business|office|applicants?|owners?|customers?)'?s?\s+(?:mailing\s+|street\s+)?address\b/.test(l)
    && !/\be-?mail\b/.test(l) && !/\b(?:address )?line ?2\b|\bapt\b|\bsuite\b|\bunit\b/.test(l)) return "street";
  if (/\bname of (?:business|company|organi[sz]ation|firm)\b|\b(?:business|company|organi[sz]ation|firm)(?: name)?\b|\bdba\b/.test(l)) return "business";
  if (/\be-?mail\b/.test(l)) return "email";
  if (/\b(?:phone|telephone|mobile|cell)\b/.test(l)) return "phone";
  if (/\b(?:zip|postal)\b/.test(l)) return "zip";
  if (/^state\b|\bstate\s*\/\s*province\b/.test(l)) return "state";
  if (/^city\b|\bcity\s*\/\s*town\b/.test(l)) return "city";
  if (/\b(?:address )?line ?2\b|\bapt\b|\bsuite\b|\bunit\b/.test(l)) return null;
  // A SPLIT street (the work-location search: "Street No.", "Street Name") is not a contact box.
  if (/\bstreet\s*(?:no\b|num|#|name|type|suffix|dir)/.test(l)) return null;
  if (/\bmailing address\b|\bstreet(?: address)?\b|^address(?: line)?(?: ?1)?\b|\baddress line ?1\b/.test(l)) return "street";
  if (/\bfull name\b|^name$|\bcontact name\b|\bapplicant name\b|\bowner name\b|\bcontact person\b/.test(l)) return "fullName";
  return null;
}

/** IS THIS ONE BOX ASKING FOR CITY, STATE AND ZIP TOGETHER? Any two of the three named in one label
 *  ("City State Zip", "City, State ZIP", "City/State", "CityStateZip"). A lone "City" / "State" /
 *  "Zip" box is not. */
export function isCityStateZipLabel(label: string | null | undefined): boolean {
  // A form field name written as one word ("CityStateZip") is split at its capitals first.
  const l = String(label ?? "").replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase().replace(/[^a-z]+/g, " ");
  const parts = [/\bcity\b/, /\bstate\b/, /\b(?:zip|postal)\b/].filter((re) => re.test(l)).length;
  return parts >= 2;
}

/** A label or heading that names the FILING COMPANY in its own words (contractor, installer,
 *  licensed professional, …). Not the permit track's "Applicant" reading: a box labelled only
 *  "Applicant Name" is left to the contact-dialog passes that know the page's sections. */
function namesCompanyOwnWords(text: string | null | undefined): boolean {
  const h = norm(text);
  if (!h || NOT_A_PARTY.test(h) || OWNER_SECTION.test(h)) return false;
  return COMPANY_SECTION.test(h);
}

/** A label that names SOME party in its own words — then its own words decide, never its section. */
function namesAnyIdentity(text: string | null | undefined): boolean {
  const h = norm(text);
  return COMPANY_SECTION.test(h) || APPLICANT.test(h) || OWNER_SECTION.test(h);
}

export interface ContractorBlockBox {
  label?: string | null;
  section?: string | null;
}

export interface ContractorBlockBinding {
  /** Index into the boxes passed in. */
  index: number;
  /** The recipe key the box binds to (installerCompanyName, installerCityStateZip, …). */
  key: string;
}

/** THE CONTRACTOR BLOCK ON A PLAIN PAGE (#687): "Contractor Business Name", "Contractor Address",
 *  "Contractor City State Zip", "Contractor or Representative Contact Name", "Contractor Email
 *  Address" — free boxes, not a contact dialog. Each box whose OWN label names the filing company
 *  (or, when its label names no one, whose section heading does) and asks for a part of that
 *  identity binds to the company's key (CONTACT_KEYS.company): bound by KEY, so a replay types the
 *  replaying job's client's own value, never the learn job's.
 *
 *  - One combined city/state/zip box → installerCityStateZip (ONE composite binding, composed from
 *    the client's three parts by clients.clientStagingOverlay at fill time).
 *  - An address box → the street line when the block also asks for the city/state/zip (in one box
 *    or three), the full one-line address (installerAddress) when it does not.
 *  - A box whose label names another identity (an owner's address beside the block) is not the
 *    block's; a licence / phone-type / anything without a contact kind is left alone.
 *  Pure: labels in, keys out. */
export function contractorBlockBindings(boxes: ContractorBlockBox[]): ContractorBlockBinding[] {
  const inBlock = boxes.map((b) => {
    const label = String(b.label ?? "");
    if (namesAnyIdentity(label)) return namesCompanyOwnWords(label);
    return namesCompanyOwnWords(b.section);
  });
  const blockAsksCityStateZip = boxes.some((b, i) => inBlock[i]
    && (isCityStateZipLabel(b.label) || ["city", "state", "zip"].includes(String(contactFieldKind(b.label)))));
  const out: ContractorBlockBinding[] = [];
  boxes.forEach((b, index) => {
    if (!inBlock[index]) return;
    // A licence / registration / any NUMBER box is not a part of the identity ("State License
    // Number" under a Contractor heading is not the company's state).
    if (/\blicen[cs]e|\bregistration\b|\bnumber\b|#/.test(norm(b.label))) return;
    if (isCityStateZipLabel(b.label)) { out.push({ index, key: "installerCityStateZip" }); return; }
    const kind = contactFieldKind(b.label);
    if (!kind) return;
    if (kind === "street") { out.push({ index, key: blockAsksCityStateZip ? "installerStreet" : "installerAddress" }); return; }
    const key = CONTACT_KEYS.company[kind];
    if (key) out.push({ index, key });
  });
  return out;
}

/**
 * THE CONTRACTOR BLOCK IS THE CLIENT'S, FILLED BY KEY (#687).
 *
 * A permit page's free contractor boxes ("Contractor Business Name", "Contractor Address", "Contractor
 * City State Zip", "Contractor or Representative Contact Name", "Contractor Email Address") were left
 * to the model, and a supervised learn (2026-12-08) left all five blank beside a filled licence
 * number; the offline heuristic put the PROJECT's city into the combined box. Nothing outside the
 * model bound such a block: the contact pass runs only inside a contact dialog.
 *
 * Run on every learn plan (autoLearn.buildPortalPlanner wraps the model's and the heuristic's alike):
 * each box contractorBlockBindings (above) names is filled from the filing client's own record and
 * recorded BOUND to its key, so a replay types the replaying job's client's value. A value the
 * client's record lacks leaves the box EMPTY (still bound, so a client who has it gets it filled) and
 * the returned note says which box and why — never the model's guess, never another client's value.
 * Runs before applyFilingContactEmail, which never names a contractor's own email box. Mutates
 * `fills`; returns one line per box left empty. Pure, so the real-Chromium smoke runs the same pass.
 */
export function applyContractorBlock(
  fields: Array<{ label?: string; fieldType?: string; section?: string } | undefined>,
  fills: Array<{ selectorIndex: number; value: string; field?: string }>,
  projectFields: Record<string, string>,
): string[] {
  const at: number[] = [];
  const boxes: Array<{ label?: string; section?: string }> = [];
  fields.forEach((f, i) => {
    if (!f || (f.fieldType !== "text" && f.fieldType !== "other")) return;
    at.push(i);
    boxes.push({ label: f.label, section: f.section });
  });
  const empty: string[] = [];
  for (const { index, key } of contractorBlockBindings(boxes)) {
    const i = at[index];
    const value = String(projectFields[key] ?? "").trim();
    const fill = { selectorIndex: i, value, field: key };
    const k = fills.findIndex((f) => f.selectorIndex === i);
    if (k >= 0) fills[k] = fill; else fills.push(fill);
    if (!value) empty.push(`"${String(boxes[index].label ?? "").slice(0, 60)}" left empty: the client's record has no ${CONTRACTOR_VALUE_NAMES[key] ?? key}`);
  }
  return empty;
}

/** Every key contractorBlockBindings can bind a box to. resolveRecipeFieldValues defines each one
 *  ("" when the client's record lacks it) for a job with a client, so a blank is named, never silent. */
export const CONTRACTOR_BLOCK_KEYS: readonly string[] = [
  "installerCompanyName", "installerStreet", "installerAddress", "installerCityStateZip", "installerCity", "installerState",
  "installerZip", "installerContactName", "installerFirstName", "installerLastName", "installerEmail", "installerPhone",
];

// What a person reads for each contractor-block key in the "left empty" note.
const CONTRACTOR_VALUE_NAMES: Record<string, string> = {
  installerCompanyName: "company name", installerStreet: "business street address",
  installerAddress: "business address", installerCityStateZip: "business city, state and zip",
  installerCity: "business city", installerState: "business state", installerZip: "business zip",
  installerContactName: "contact name", installerFirstName: "contact first name", installerLastName: "contact last name",
  installerEmail: "business email", installerPhone: "business phone",
};

/** The recipe key each part of each identity binds to — the keys resolveRecipeFieldValues
 *  defines (clients.clientStagingOverlay for the company; the project's own for the owner, whose
 *  mailing address is the installation address when none is on file — operator ruling 2026-09-27). */
export const CONTACT_KEYS: Record<ContactRole, Record<ContactFieldKind, string | null>> = {
  company: {
    fullName: "installerContactName", firstName: "installerFirstName", lastName: "installerLastName",
    business: "installerCompanyName", street: "installerStreet", city: "installerCity", state: "installerState",
    zip: "installerZip", email: "installerEmail", phone: "installerPhone",
  },
  owner: {
    fullName: "homeownerName", firstName: "homeownerFirstName", lastName: "homeownerLastName",
    // A homeowner has no business name: an Owner block's business box stays blank.
    business: null, street: "street", city: "city", state: "state", zip: "zip",
    email: "homeownerEmail", phone: "homeownerPhone",
  },
};

export function contactKeyFor(role: ContactRole, kind: ContactFieldKind): string | null {
  return CONTACT_KEYS[role][kind];
}

// Keys a planner or an older recipe binds identity boxes to beyond the canonical ones.
const KEY_ALIASES: Record<string, { role: ContactRole; kind: ContactFieldKind }> = {
  installerAddress: { role: "company", kind: "street" },
  installerStreetName: { role: "company", kind: "street" },
  projectName: { role: "owner", kind: "fullName" },
  ownerEmail: { role: "owner", kind: "email" },
  ownerPhone: { role: "owner", kind: "phone" },
  projectAddress: { role: "owner", kind: "street" },
  ubAccountHolder: { role: "owner", kind: "fullName" },
  ubAccountHolderFirstName: { role: "owner", kind: "firstName" },
  ubAccountHolderLastName: { role: "owner", kind: "lastName" },
  ubAccountHolderEmail: { role: "owner", kind: "email" },
  ubAccountHolderPhone: { role: "owner", kind: "phone" },
};

/** Which identity (and which part of it) a recipe key belongs to — the canonical keys, the phone
 *  segment keys (installerPhoneArea / …Prefix / …Line), and the aliases above. null for any key
 *  that is not a contact identity's (a licence number, a fee box, the valuation). */
export function contactKeyRole(key: string | null | undefined): { role: ContactRole; kind: ContactFieldKind; segment: string } | null {
  const k = String(key ?? "").trim();
  if (!k) return null;
  const seg = /^(.*Phone)(Area|Prefix|Line)$/.exec(k);
  const base = seg ? seg[1] : k;
  const segment = seg ? seg[2] : "";
  for (const role of ["company", "owner"] as ContactRole[]) {
    for (const [kind, key2] of Object.entries(CONTACT_KEYS[role]) as Array<[ContactFieldKind, string | null]>) {
      if (key2 && key2 === base) return { role, kind, segment };
    }
  }
  const alias = KEY_ALIASES[base];
  return alias ? { ...alias, segment } : null;
}

/** The key a box bound to `key` takes in a block that belongs to `role` — itself when it already
 *  belongs to that identity; the other identity's matching key when it does not (phone segments
 *  keep their segment); null when that identity has no such part (an Owner block's business
 *  name). Undefined when `key` is not an identity key at all (leave the step alone). */
export function contactKeyForRole(key: string | null | undefined, role: ContactRole): string | null | undefined {
  const owned = contactKeyRole(key);
  if (!owned) return undefined;
  if (owned.role === role) return String(key);
  const counterpart = CONTACT_KEYS[role][owned.kind];
  if (!counterpart) return null;
  return owned.segment && owned.kind === "phone" ? `${counterpart}${owned.segment}` : counterpart;
}

/** The role a recorded step's own words say its contact block belongs to: the learner's
 *  "[applicant]" / "[site contact]" note marks and "contact(applicant): …" notes, then an ACA
 *  section control id ("…_Applicant_9479Edit_btnAddNew"), then the recorded section heading. null
 *  when nothing says. */
export function contactRoleOfStep(step: {
  note?: string; selector?: { css?: string; name?: string; label?: string; text?: string; fallbacks?: Array<{ css?: string }> };
  fingerprint?: { id?: string; section?: string };
}, opts: { track?: ContactTrack } = {}): ContactRole | null {
  const note = String(step.note ?? "");
  const mark = /(?:\[|contact\()\s*(applicant|contractor|company|licensed professional|inspection contact|site contact|owner|property owner|homeowner)\s*(?:\]|\))/i.exec(note);
  if (mark) return contactSectionRole(mark[1], opts);
  const ids = [step.fingerprint?.id, step.selector?.css, ...(step.selector?.fallbacks ?? []).map((f) => f.css)].map((v) => String(v ?? ""));
  for (const id of ids) {
    const m = /PlaceHolderMain_([A-Za-z]+?)(?:\d+)?_\w*?Edit_/.exec(id);
    if (!m) continue;
    const r = contactSectionRole(m[1].replace(/([a-z])([A-Z])/g, "$1 $2"), opts);
    if (r) return r;
  }
  return contactSectionRole(step.fingerprint?.section, opts);
}
