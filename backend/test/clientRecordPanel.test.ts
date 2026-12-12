// THE PROJECT PAGE SAYS WHAT THE CLIENT WAS TOLD, AND WHAT THEY WOULD HAVE BEEN TOLD
// (owner process review 2026-12-01, item 3).
//
// With client email switched off, the client's update notes and emails are now recorded and the
// emails kept as HELD (clientEmailHeldRecords.test.ts pins the backend). Staff see them on the
// project page's "Client updates" panel, and the Next step's ask line. Lifted from
// frontend/dashboard.js and run with stubbed globals:
//   MUST PASS    the tracker notes are listed; a held email shows its words and says NOT sent and
//                why; a sent one says Sent; the held count is stated; every server string is esc()'d.
//   MUST NOT     a held, drafted, failed or unknown-status email reads as "Sent"; a held ask reads
//                as sent or as "email is not set up"; a non-client note (a PM note) is listed.
//
//   npx tsx backend/test/clientRecordPanel.test.ts
import "./_isolate";
import { REPO } from "./_isolate";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const src = fs.readFileSync(process.env.DASHBOARD_JS_PATH || path.join(REPO, "frontend", "dashboard.js"), "utf8").replace(/\r\n/g, "\n");
const lift = (name: string): string => {
  const m = new RegExp(`^(?:async )?function ${name}\\(`, "m").exec(src);
  if (!m) throw new Error(`dashboard.js: could not find ${name}`);
  let i = src.indexOf("{", src.indexOf(")", m.index));
  let depth = 0;
  for (; i < src.length; i++) {
    const ch = src[i];
    if (ch === "{" || ch === "[" || ch === "(") depth++;
    else if (ch === "}" || ch === "]" || ch === ")") { depth--; if (depth === 0) { i++; break; } }
  }
  return src.slice(m.index, i);
};

let passed = 0;
let failures = 0;
const check = (label: string, fn: () => void): void => {
  try { fn(); passed++; console.log(`  ok   - ${label}`); }
  catch (err) { failures++; console.error(`  FAIL - ${label}\n         ${err instanceof Error ? err.message : String(err)}`); }
};

const sandbox: Record<string, unknown> = {
  esc: (v: unknown) => String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"),
  fmtDate: (v: unknown) => String(v ?? "").slice(0, 10),
};
let loaded = true;
try {
  vm.runInNewContext(["clientEmailDeliveryLabel", "clientRecordHtml", "clientAskLine"].map(lift).join("\n\n"), sandbox);
} catch (err) {
  loaded = false;
  failures++;
  console.error(`  FAIL - lift the panel functions\n         ${err instanceof Error ? err.message : String(err)}`);
}
type Out = { count: number; held: number; html: string };
const clientRecordHtml = sandbox.clientRecordHtml as (notes: unknown[], comms: unknown[]) => Out;
const clientAskLine = sandbox.clientAskLine as (a: Record<string, unknown>) => string;

const NOTE = { noteType: "client_update", body: "Your permit was issued by the City of Example.", createdAt: "2026-12-01T10:00:00Z" };
const PM = { noteType: "pm_note", body: "INTERNAL: client is chasing, do not mention the fee", createdAt: "2026-12-01T10:00:00Z" };
const email = (deliveryStatus: string, extra: Record<string, unknown> = {}) => ({
  direction: "outbound", channel: "email", subject: `Example — ${deliveryStatus || "blank"}`, body: `Body for ${deliveryStatus || "blank"}`,
  occurredAt: "2026-12-01T10:00:00Z", recipient: "updates@example.test", deliveryStatus, deliveryDetail: "", ...extra,
});
/** The single <article> holding a given subject. */
const card = (html: string, subject: string): string => html.split("<article").find((a) => a.includes(subject)) ?? "";

if (loaded) {
  check("MUST PASS: a held email shows the words the client would have been told and says NOT sent, held, switch off", () => {
    const out = clientRecordHtml([NOTE], [email("held")]);
    const c = card(out.html, "Example — held");
    assert.match(c, /Body for held/);
    assert.match(c, /NOT sent/);
    assert.match(c, /client email is switched off/);
    assert.match(c, /would have been told/);
    assert.ok(!/>Sent/.test(c), c);
    assert.equal(out.held, 1);
    assert.match(out.html, /1 email\(s\) were held, NOT sent/);
  });
  check("MUST PASS: the tracker notes are listed, a PM note is NOT (only client_update)", () => {
    const out = clientRecordHtml([NOTE, PM], []);
    assert.match(out.html, /Your permit was issued/);
    assert.ok(!out.html.includes("INTERNAL"), "a PM note leaked into the client panel");
    assert.match(out.html, /Latest updates\): 1/);
  });
  check("MUST PASS: a sent email says Sent", () => {
    const out = clientRecordHtml([], [email("sent")]);
    assert.match(card(out.html, "Example — sent"), /Sent to updates@example\.test/);
  });
  check("MUST NOT: no draft, failed, pending or unknown-status email reads as Sent", () => {
    for (const s of ["draft", "failed", "pending", "", "weird"]) {
      const c = card(clientRecordHtml([], [email(s)]).html, `Example — ${s || "blank"}`);
      assert.ok(!/<strong>Sent/.test(c), `${s || "blank"} read as sent: ${c}`);
    }
    assert.match(card(clientRecordHtml([], [email("")]).html, "Example — blank"), /Delivery unknown/);
  });
  check("MUST NOT: inbound mail and logged notes are not listed as client emails", () => {
    const out = clientRecordHtml([], [email("sent", { direction: "inbound", subject: "Inbound one" }), email("", { channel: "note", subject: "A logged call" })]);
    assert.ok(!out.html.includes("Inbound one") && !out.html.includes("A logged call"));
    assert.equal(out.count, 0);
    assert.match(out.html, /Nothing has been recorded/);
  });
  check("every server string is escaped", () => {
    const out = clientRecordHtml([{ ...NOTE, body: "<img src=x onerror=1>" }], [email("held", { subject: "<b>s</b>", body: "<script>x</script>" })]);
    assert.ok(!/<img|<script|<b>s/.test(out.html), out.html);
  });
  check("the Next step's ask line: held says NOT sent and the client has not been asked; never 'sent' or 'not set up'", () => {
    const line = clientAskLine({ kind: "intake", sentAt: "2026-12-01T10:00:00Z", recipient: "updates@example.test", needs: ["Utility bill"], deliveryStatus: "held" });
    assert.match(line, /NOT sent/);
    assert.match(line, /switched off/);
    assert.match(line, /has not been asked/);
    assert.ok(!/ sent to /.test(line) && !/not set up/.test(line), line);
    const unknown = clientAskLine({ kind: "intake", sentAt: "2026-12-01", recipient: "u@example.test", deliveryStatus: "" });
    assert.match(unknown, /delivery unknown/);
    const sent = clientAskLine({ kind: "intake", sentAt: "2026-12-01", recipient: "u@example.test", deliveryStatus: "sent" });
    assert.match(sent, /sent to u@example\.test/);
  });
}

// A LATE ANSWER NEVER LANDS ON ANOTHER PROJECT (Helm's 12-02 review, item 4). loadClientComms is lifted
// with a stubbed api whose answers the test releases by hand: the person opens A, then B before A's
// list arrives. Kill check: write state.clientComms without the project check and MUST NOT fails.
{
  const pending: Array<{ path: string; resolve: (v: unknown) => void; reject: (e: unknown) => void }> = [];
  const state: Record<string, unknown> = { selectedProjectId: null, clientComms: "untouched" };
  const ctx = vm.createContext({ state, api: (p: string) => new Promise((resolve, reject) => { pending.push({ path: p, resolve, reject }); }) });
  vm.runInContext(`${lift("loadClientComms")}\nthis.loadClientComms = loadClientComms;`, ctx);
  const load = (ctx as unknown as { loadClientComms: () => Promise<void> }).loadClientComms;
  const A = [{ id: "a1", subject: "A's email" }];
  const B = [{ id: "b1", subject: "B's email" }];

  state.selectedProjectId = "proj-A";
  const forA = load();
  state.selectedProjectId = "proj-B";
  const forB = load();
  pending[1].resolve(B);
  await forB;
  pending[0].resolve(A);
  await forA;
  check("MUST PASS: each read asks for the project it started on", () => {
    assert.deepEqual(pending.map((x) => x.path), ["/api/projects/proj-A/communications", "/api/projects/proj-B/communications"]);
  });
  check("MUST NOT: A's late list is never written over open project B's", () => {
    assert.deepEqual(state.clientComms, B, JSON.stringify(state.clientComms));
  });

  // A late FAILURE for A must not blank B's list either (null would read "could not be loaded").
  pending.length = 0;
  state.selectedProjectId = "proj-A";
  const failA = load();
  state.selectedProjectId = "proj-B";
  pending[0].reject(new Error("network"));
  await failA;
  check("MUST NOT: A's late failure never blanks open project B's list", () => {
    assert.deepEqual(state.clientComms, B, JSON.stringify(state.clientComms));
  });

  // The open project's own answer still lands, and its own failure reads as null (could not load).
  pending.length = 0;
  const own = load();
  pending[0].reject(new Error("network"));
  await own;
  check("MUST PASS: the open project's own failure reads as null, not an empty list", () => {
    assert.equal(state.clientComms, null);
  });
}

console.log(`\n${passed} passed, ${failures} failed`);
if (failures) console.error(`FAIL - ${failures} check(s) failed`);
process.exit(failures ? 1 : 0);
