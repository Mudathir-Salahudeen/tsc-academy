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
  assert.equal(h.rows.length, 1);
  assert.equal(h.rows[0].name, "December 2026");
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

await test("only Data Analysis is open; the rest are on a waitlist", async () => {
  const r = await as("anon", null, "select id from public.courses where enroll_status = 'open'");
  assert.deepEqual(r.rows.map((x) => x.id), ["da"]);
  const w = await as("anon", null, "select count(*)::int n from public.courses where enroll_status = 'waitlist'");
  assert.equal(w.rows[0].n, 8); // Programming for Kids was hidden by an earlier test
});

await test("anyone can join a waitlist once, and only staff can read it", async () => {
  await as("anon", null, "insert into public.waitlist (course_id, full_name, email, phone) values ('ml', 'Musa Bello', 'musa@example.com', '08030000000')");
  await fails(as("anon", null, "insert into public.waitlist (course_id, full_name, email, phone) values ('ml', 'Musa Bello', 'MUSA@example.com', '08030000000')"), /duplicate|unique/);
  await fails(as("anon", null, "insert into public.waitlist (course_id, full_name, email, phone) values ('ml', 'Musa Bello', 'not-an-email', '08030000000')"), /check/);
  const a = await as("anon", null, "select * from public.waitlist");
  assert.equal(a.rows.length, 0);
  const b = await as("authenticated", U.bob, "select * from public.waitlist");
  assert.equal(b.rows.length, 0);
  const s = await as("authenticated", U.sam, "select email from public.waitlist");
  assert.deepEqual(s.rows.map((x) => x.email), ["musa@example.com"]);
});

const today = "private.lagos_today()";
await test("sessions open only when the tutor opens them, answers only when released", async () => {
  await as("service_role", null, "insert into public.enrollments (user_id, course_id, cohort_id) values ($1, 'da', '2026-12')", [U.alice]);
  await db.exec(`
    insert into public.lessons (course_id, cohort_id, num, title, class_date) values
      ('da','2026-12',1,'Past class', ${today} - 2),
      ('da','2026-12',2,'Today class', ${today}),
      ('da','2026-12',3,'Future class', ${today} + 3);
    insert into public.lesson_content (lesson_id, body) select id, jsonb_build_object('t', title) from public.lessons;
    insert into public.lesson_answers (lesson_id, body) select id, jsonb_build_object('a', title) from public.lessons;
    insert into public.lesson_files (course_id, cohort_id, lesson_id, title, path, audience) values
      ('da','2026-12',(select id from public.lessons where num=1),'S1 data','da/2026-12/s01/data.xlsx','student'),
      ('da','2026-12',(select id from public.lessons where num=1),'S1 answers','da/2026-12/s01/solution.ipynb','after'),
      ('da','2026-12',(select id from public.lessons where num=2),'S2 answers','da/2026-12/s02/solution.ipynb','after'),
      ('da','2026-12',(select id from public.lessons where num=3),'S3 data','da/2026-12/s03/data.xlsx','student'),
      ('da','2026-12',null,'Handout','da/2026-12/course/handout.pdf','student'),
      ('da','2026-12',null,'Teaching guide','da/2026-12/staff/guide.docx','staff');
    insert into storage.objects (bucket_id, name) select 'course-files', path from public.lesson_files;
    update public.lessons set is_open = true where num in (1, 2);
    update public.lessons set answers_open = true where num in (1, 3);`);
  const outline = await as("authenticated", U.alice, "select num from public.lessons order by num");
  assert.deepEqual(outline.rows.map((x) => x.num), [1, 2, 3]);
  const content = await as("authenticated", U.alice, "select l.num from public.lesson_content c join public.lessons l on l.id = c.lesson_id order by 1");
  assert.deepEqual(content.rows.map((x) => x.num), [1, 2]);
  const ans = await as("authenticated", U.alice, "select l.num from public.lesson_answers a join public.lessons l on l.id = a.lesson_id");
  assert.deepEqual(ans.rows.map((x) => x.num), [1]);
  const files = await as("authenticated", U.alice, "select title from public.lesson_files order by title");
  assert.deepEqual(files.rows.map((x) => x.title), ["Handout", "S1 answers", "S1 data"]);
  const objs = await as("authenticated", U.alice, "select name from storage.objects order by name");
  assert.deepEqual(objs.rows.map((x) => x.name), ["da/2026-12/course/handout.pdf", "da/2026-12/s01/data.xlsx", "da/2026-12/s01/solution.ipynb"]);
});

await test("dates no longer matter: a future session the tutor opens is visible, a past one closed is not", async () => {
  await db.exec("update public.lessons set is_open = true where num = 3; update public.lessons set is_open = false where num = 1;");
  const c = await as("authenticated", U.alice, "select l.num from public.lesson_content c join public.lessons l on l.id = c.lesson_id order by 1");
  assert.deepEqual(c.rows.map((x) => x.num), [2, 3]);
  const a = await as("authenticated", U.alice, "select l.num from public.lesson_answers a join public.lessons l on l.id = a.lesson_id order by 1");
  assert.deepEqual(a.rows.map((x) => x.num), [3]);
  await db.exec("update public.lessons set is_open = true where num = 1; update public.lessons set is_open = false where num = 3;");
});

await test("someone not on the course sees no sessions or files", async () => {
  for (const t of ["public.lessons", "public.lesson_content", "public.lesson_answers", "public.lesson_files", "storage.objects"]) {
    const r = await as("authenticated", U.bob, `select * from ${t}`);
    assert.equal(r.rows.length, 0, t);
  }
  const a = await as("anon", null, "select * from public.lessons");
  assert.equal(a.rows.length, 0);
});

await test("students cannot change sessions or upload files; the super admin can", async () => {
  await fails(as("authenticated", U.alice, "insert into public.lessons (course_id, cohort_id, num, title, class_date) values ('da','2026-12',9,'x',current_date)"), /row-level security/);
  await fails(as("authenticated", U.alice, "insert into storage.objects (bucket_id, name) values ('course-files', 'da/2026-12/s01/hack.xlsx')"), /row-level security/);
  const s = await as("authenticated", U.sam, "select count(*)::int n from public.lesson_files");
  assert.equal(s.rows[0].n, 6);
  await as("authenticated", U.sam, "insert into storage.objects (bucket_id, name) values ('course-files', 'da/2026-12/s03/slides.pptx')");
  await as("authenticated", U.sam, "insert into public.lessons (course_id, cohort_id, num, title, class_date) values ('da','2026-12',4,'Added', current_date)");
  const o = await as("authenticated", U.sam, "select count(*)::int n from storage.objects");
  assert.equal(o.rows[0].n, 7);
});

console.log(`\n${passed} passed${process.exitCode ? ", some failed" : ""}`);
