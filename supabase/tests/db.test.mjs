// Tests the database migration and its security rules on PGlite (Postgres in Node).
// Run from the repository root:  npm install && npm run test:db
import { PGlite } from "@electric-sql/pglite";
import { readFileSync, readdirSync } from "node:fs";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const migrationsDir = join(here, "..", "migrations");

const db = new PGlite();
await db.exec(readFileSync(join(here, "supabase-stub.sql"), "utf8"));
for (const f of readdirSync(migrationsDir).filter((x) => x.endsWith(".sql")).sort()) {
  await db.exec(readFileSync(join(migrationsDir, f), "utf8"));
}

const U = {
  alice: "00000000-0000-0000-0000-00000000000a",
  bob: "00000000-0000-0000-0000-00000000000b",
  sam: "00000000-0000-0000-0000-00000000000c",
  ada: "00000000-0000-0000-0000-00000000000d",
};

let passed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log("ok   " + name);
  } catch (e) {
    console.error("FAIL " + name + "\n     " + (e && e.message));
    process.exitCode = 1;
  } finally {
    await db.exec("reset role; select set_config('request.jwt.claim.sub', '', false);");
  }
}

// Run SQL as a given role, optionally as a signed-in user.
async function as(role, user, sql, params) {
  await db.exec(`reset role; select set_config('request.jwt.claim.sub', '${user || ""}', false); set role ${role};`);
  try {
    return await db.query(sql, params);
  } finally {
    await db.exec("reset role; select set_config('request.jwt.claim.sub', '', false);");
  }
}
async function fails(promise, pattern) {
  let err = null;
  try { await promise; } catch (e) { err = e; }
  assert.ok(err, "expected an error");
  if (pattern) assert.match(String(err.message), pattern);
}

await test("sign-up creates a profile from the form data", async () => {
  for (const [name, id] of Object.entries(U)) {
    await db.query(
      "insert into auth.users (id, email, raw_user_meta_data) values ($1, $2, $3)",
      [id, `${name}@example.com`, JSON.stringify({ full_name: name.toUpperCase() + " Test", phone: "0803", learner_type: "Worker" })],
    );
  }
  const r = await db.query("select full_name, role, phone, learner_type from public.profiles where id = $1", [U.alice]);
  assert.equal(r.rows[0].full_name, "ALICE Test");
  assert.equal(r.rows[0].role, "student");
  assert.equal(r.rows[0].learner_type, "Worker");
  await db.query("update public.profiles set role = 'super_admin' where id = $1", [U.sam]);
});

await test("ten starting courses and one open cohort", async () => {
  const c = await db.query("select count(*)::int n from public.courses");
  assert.equal(c.rows[0].n, 10);
  const h = await db.query("select name from public.cohorts where is_open");
  assert.equal(h.rows[0].name, "January 2027");
});

await test("visitors can read courses but not profiles or payments", async () => {
  const r = await as("anon", null, "select id from public.courses");
  assert.equal(r.rows.length, 10);
  await fails(as("anon", null, "select * from public.profiles"), /permission denied/);
  await fails(as("anon", null, "select * from public.payments"), /permission denied/);
});

await test("the server records a payment and a confirmed payment enrolls the student", async () => {
  await as("service_role", null,
    "insert into public.payments (reference, user_id, email, course_id, cohort_id, amount_kobo) values ('REF-A', $1, 'alice@example.com', 'da', '2027-01', 10000000)",
    [U.alice]);
  const r = await as("service_role", null,
    "select public.fulfil_payment('REF-A', 10000000, 'NGN', 111, 'card', now()) as s");
  assert.equal(r.rows[0].s, "paid");
  const e = await db.query("select status, payment_reference from public.enrollments where user_id = $1 and course_id = 'da'", [U.alice]);
  assert.equal(e.rows.length, 1);
  assert.equal(e.rows[0].status, "active");
});

await test("confirming the same payment twice changes nothing", async () => {
  const r = await as("service_role", null, "select public.fulfil_payment('REF-A', 10000000, 'NGN', 111, 'card', now()) as s");
  assert.equal(r.rows[0].s, "paid");
  const e = await db.query("select count(*)::int n from public.enrollments where user_id = $1", [U.alice]);
  assert.equal(e.rows[0].n, 1);
});

await test("a wrong amount is held for review and does not enroll", async () => {
  await as("service_role", null,
    "insert into public.payments (reference, user_id, email, course_id, cohort_id, amount_kobo) values ('REF-B', $1, 'bob@example.com', 'ml', '2027-01', 15000000)",
    [U.bob]);
  const r = await as("service_role", null, "select public.fulfil_payment('REF-B', 100, 'NGN', 222, 'card', now()) as s");
  assert.equal(r.rows[0].s, "review");
  const e = await db.query("select count(*)::int n from public.enrollments where user_id = $1", [U.bob]);
  assert.equal(e.rows[0].n, 0);
});

await test("a failed payment is marked failed, but a paid one is never downgraded", async () => {
  await as("service_role", null,
    "insert into public.payments (reference, user_id, email, course_id, cohort_id, amount_kobo) values ('REF-C', $1, 'bob@example.com', 'dv', '2027-01', 10000000)",
    [U.bob]);
  const f = await as("service_role", null, "select public.fail_payment('REF-C', 'failed') as s");
  assert.equal(f.rows[0].s, "failed");
  const p = await as("service_role", null, "select public.fail_payment('REF-A', 'failed') as s");
  assert.equal(p.rows[0].s, "paid");
  const unknown = await as("service_role", null, "select public.fulfil_payment('NOPE', 1, 'NGN', 1, 'card', now()) as s");
  assert.equal(unknown.rows[0].s, "unknown");
});

await test("a student sees only their own profile, payments and enrollments", async () => {
  const p = await as("authenticated", U.alice, "select id from public.profiles");
  assert.deepEqual(p.rows.map((x) => x.id), [U.alice]);
  const pay = await as("authenticated", U.alice, "select reference from public.payments");
  assert.deepEqual(pay.rows.map((x) => x.reference), ["REF-A"]);
  const b = await as("authenticated", U.bob, "select reference from public.payments order by reference");
  assert.deepEqual(b.rows.map((x) => x.reference), ["REF-B", "REF-C"]);
  const e = await as("authenticated", U.bob, "select * from public.enrollments");
  assert.equal(e.rows.length, 0);
});

await test("a student can edit their name but not their role", async () => {
  await as("authenticated", U.alice, "update public.profiles set full_name = 'Alice Bello' where id = $1", [U.alice]);
  const r = await db.query("select full_name from public.profiles where id = $1", [U.alice]);
  assert.equal(r.rows[0].full_name, "Alice Bello");
  await fails(as("authenticated", U.alice, "update public.profiles set role = 'super_admin' where id = $1", [U.alice]), /permission denied/);
  await as("authenticated", U.alice, "update public.profiles set full_name = 'Hacked' where id = $1", [U.bob]);
  const b = await db.query("select full_name from public.profiles where id = $1", [U.bob]);
  assert.equal(b.rows[0].full_name, "BOB Test");
});

await test("a student cannot write payments, confirm payments or manage staff", async () => {
  await fails(as("authenticated", U.bob,
    "insert into public.payments (reference, user_id, email, course_id, cohort_id, amount_kobo) values ('X', $1, 'b', 'da', '2027-01', 1)", [U.bob]), /permission denied/);
  await fails(as("authenticated", U.bob, "select public.fulfil_payment('REF-B', 15000000, 'NGN', 1, 'card', now())"), /permission denied/);
  await fails(as("authenticated", U.bob, "select public.set_staff('bob@example.com', 'super_admin', '{}')"), /Only the super admin/);
  await fails(as("authenticated", U.bob, "insert into public.enrollments (user_id, course_id, cohort_id) values ($1, 'ml', '2027-01')", [U.bob]), /row-level security/);
});

await test("the super admin sees everything and can appoint an admin for a course", async () => {
  const pay = await as("authenticated", U.sam, "select count(*)::int n from public.payments");
  assert.equal(pay.rows[0].n, 3);
  await as("authenticated", U.sam, "select public.set_staff('ADA@example.com', 'admin', array['da','zz'])");
  const s = await db.query("select course_id from public.course_staff where user_id = $1", [U.ada]);
  assert.deepEqual(s.rows.map((x) => x.course_id), ["da"]);
  await fails(as("authenticated", U.sam, "select public.set_staff('sam@example.com', 'student', '{}')"), /own super admin/);
  await fails(as("authenticated", U.sam, "select public.set_staff('nobody@example.com', 'admin', '{}')"), /No account/);
});

await test("an admin sees the students on their course, and nothing else", async () => {
  const e = await as("authenticated", U.ada, "select user_id, course_id from public.enrollments");
  assert.deepEqual(e.rows.map((x) => x.course_id), ["da"]);
  const p = await as("authenticated", U.ada, "select id from public.profiles order by id");
  assert.deepEqual(p.rows.map((x) => x.id).sort(), [U.alice, U.ada].sort());
  const pay = await as("authenticated", U.ada, "select * from public.payments");
  assert.equal(pay.rows.length, 0);
  const upd = await as("authenticated", U.ada, "update public.courses set fee_naira = 1000 where id = 'da' returning id");
  assert.equal(upd.rows.length, 0);
});

await test("the super admin can change a fee and hide a course from visitors", async () => {
  const upd = await as("authenticated", U.sam, "update public.courses set fee_naira = 120000, is_active = false where id = 'kids' returning fee_naira");
  assert.equal(upd.rows[0].fee_naira, 120000);
  const anon = await as("anon", null, "select id from public.courses");
  assert.equal(anon.rows.length, 9);
  const staff = await as("authenticated", U.ada, "select id from public.courses");
  assert.equal(staff.rows.length, 10);
});

await test("removing an admin takes away their course access", async () => {
  await as("authenticated", U.sam, "select public.set_staff('ada@example.com', 'student', '{}')");
  const e = await as("authenticated", U.ada, "select * from public.enrollments");
  assert.equal(e.rows.length, 0);
});

await test("the access helpers are not reachable through the public API", async () => {
  const r = await db.query(
    "select count(*)::int n from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname in ('is_super_admin','is_staff','is_course_admin','can_view_profile')",
  );
  assert.equal(r.rows[0].n, 0);
  await fails(as("anon", null, "select public.set_staff('x@example.com', 'admin', '{}')"), /permission denied/);
});

console.log(`\n${passed} passed${process.exitCode ? ", some failed" : ""}`);
