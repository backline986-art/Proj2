// AN EXPIRED INTAKE LINK IS NEVER HANDED OUT AGAIN (process review 2026-12-01, "close silent dead ends").
//
// createIntakeRequest reused the newest PENDING request for a project so a re-click did not spawn
// duplicates. It did not ask whether that request had EXPIRED, so the reminder (and a person's
// "send intake link") re-sent a link whose public page answers 410 "This intake link has expired".
// Now: a live pending request is still reused (same token); an expired one gets a fresh link that opens.
//
// Synthetic values only. Run: npx tsx backend/test/expiredIntakeLinkFresh.test.ts
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { removeTempDir } from "./_tmpdir";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "expired-intake-link-test-"));
process.env.AUTOPILOT_DB_PATH = path.join(tmpDir, "test.sqlite");
process.env.SEED_TEST_INSTALLER = "false";
process.env.AUTOPILOT_AUTO_START = "0";
process.env.CLIENT_NOTIFICATIONS = "off";

const { openDatabase } = await import("../src/db");
const { createProject } = await import("../src/repository");
const intake = await import("../src/intakeRequests");

const db = await openDatabase();
intake.setPortalQuestionSource(() => []);

let failures = 0;
const check = async (label: string, fn: () => unknown | Promise<unknown>) => {
  try { await fn(); console.log(`  ok   - ${label}`); } catch (err) { failures++; console.error(`  FAIL - ${label}: ${err instanceof Error ? err.message : String(err)}`); }
};
const assert = (ok: unknown, msg: string) => { if (!ok) throw new Error(msg); };

const make = (owner: string) => createProject(db, {
  owner, street: "12 Sample Lane", city: "Testville", state: "NM", zip: "87000",
  ahj: "Village of Testville", utility: "Example Power", dcKw: "5.2",
} as never).project.id;

await check("must-pass: a live pending request is reused — same token, so a re-click sends no duplicate", async () => {
  const pid = make("Pat Example");
  const first = await intake.createIntakeRequest(db, pid, { expiresInDays: 14 });
  const again = await intake.createIntakeRequest(db, pid, { expiresInDays: 14 });
  assert(again.token === first.token, `a live link was replaced: ${first.token} -> ${again.token}`);
  assert(intake.getIntakeRequestPublic(db, again.token).status === "pending", "the reused link does not open");
});

await check("must-exclude: an EXPIRED pending request is not handed out again — a fresh link that opens is minted", async () => {
  const pid = make("Sam Example");
  const first = await intake.createIntakeRequest(db, pid, { expiresInDays: 14 });
  db.run("UPDATE project_intake_requests SET expires_at = ? WHERE id = ?", [new Date(Date.now() - 86_400_000).toISOString(), first.id]);
  let expiredStatus = 0;
  try { intake.getIntakeRequestPublic(db, first.token); } catch (err) { expiredStatus = Number((err as { status?: number }).status); }
  assert(expiredStatus === 410, `fixture premise: the old link should answer 410, got ${expiredStatus}`);
  const again = await intake.createIntakeRequest(db, pid, { expiresInDays: 14 });
  assert(again.token !== first.token, "the expired link was re-sent");
  assert(again.path.includes(again.token), "the new path does not carry the new token");
  assert(intake.getIntakeRequestPublic(db, again.token).status === "pending", "the fresh link does not open");
  // and the next re-click reuses the fresh one, not the dead one
  const third = await intake.createIntakeRequest(db, pid, { expiresInDays: 14 });
  assert(third.token === again.token, "the fresh link was not reused on the next click");
});

await check("must-pass: a request with no expiry is never treated as expired", async () => {
  const pid = make("Lee Example");
  const first = await intake.createIntakeRequest(db, pid);
  const again = await intake.createIntakeRequest(db, pid);
  assert(again.token === first.token, "a link with no expiry was replaced");
});

db.close?.();
removeTempDir(tmpDir);
console.log(failures === 0 ? "\nAll expiredIntakeLinkFresh checks passed." : `\n${failures} expiredIntakeLinkFresh check(s) FAILED.`);
process.exit(failures === 0 ? 0 : 1);
