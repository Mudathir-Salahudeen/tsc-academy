/* Test data: Data Analysis, UI/UX and Power BI are open so the tests can pay for more than one course; the rest are on the waitlist.
   A stand-in for supabase-js used by the browser tests. It keeps a small
   database in sessionStorage and copies the security rules from the migration
   closely enough to test the pages. It is never loaded by the real site. */
(function () {
  var KEY = "tsc-mock-db", SKEY = "tsc-mock-session";
  function load() { try { return JSON.parse(sessionStorage.getItem(KEY)); } catch (e) { return null; } }
  function seed() {
    var courses = [["da", "Data Analysis", "data", "Beginner", 3, 100000], ["ux", "UI/UX Design", "design", "Beginner", 3, 100000],
      ["dv", "Data Visualisation with Power BI", "data", "Beginner", 3, 100000], ["de", "Data Engineering on Azure", "cloud", "Intermediate", 6, 150000],
      ["aml", "Azure Machine Learning", "cloud", "Intermediate", 3, 150000], ["air", "AI for Research", "research", "Beginner", 3, 150000],
      ["ml", "Machine Learning", "data", "Intermediate", 6, 150000], ["ds", "Data Science", "data", "Intermediate", 6, 150000],
      ["dev", "Software Development with AI", "software", "Beginner", 3, 150000], ["kids", "Programming for Kids", "kids", "Beginner", 3, 100000]]
      .map(function (c, i) { return { id: c[0], name: c[1], school: c[2], level: c[3], months: c[4], fee_naira: c[5], is_active: true, sort: i + 1, enroll_status: ["da", "ux", "dv"].indexOf(c[0]) >= 0 ? "open" : "waitlist", length_label: c[0] === "da" ? "8 weeks" : null, schedule: c[0] === "da" ? "Mondays to Wednesdays, 11am to 1pm" : null }; });
    return {
      courses: courses,
      cohorts: [{ id: "2027-01", name: "January 2027", starts_on: null, is_open: false }, { id: "2026-12", name: "December 2026", starts_on: "2026-12-07", is_open: true }],
      users: [{ id: "u-sam", email: "sam@tsc.test", password: "password123" }, { id: "u-ada", email: "ada@tsc.test", password: "password123" }],
      profiles: [
        { id: "u-sam", email: "sam@tsc.test", full_name: "Mudathir Salahudeen", phone: "08030000000", learner_type: null, child_name: null, role: "super_admin" },
        { id: "u-ada", email: "ada@tsc.test", full_name: "Ada Obi", phone: "08030000001", learner_type: "Worker", child_name: null, role: "student" }],
      payments: [], enrollments: [], course_staff: [], lessons: [], lesson_content: [], lesson_answers: [], lesson_files: [], waitlist: [], coupons: [], coupon_redemptions: [], coupon_invites: [], objects: {}, paystack: {}, seq: 1, calls: []
    };
  }
  var DB = load() || seed();
  function save() { sessionStorage.setItem(KEY, JSON.stringify(DB)); }
  window.__MOCKDB = DB; window.__mockSave = save;

  function session() { try { return JSON.parse(localStorage.getItem(SKEY)); } catch (e) { return null; } }
  function me() { var s = session(); return (s && DB.profiles.filter(function (p) { return p.id === s.user.id; })[0]) || null; }
  function role() { var p = me(); return p ? p.role : "anon"; }
  function isStaff() { var r = role(); return r === "admin" || r === "super_admin"; }
  function staffCourses() { var p = me(); return p ? DB.course_staff.filter(function (c) { return c.user_id === p.id; }).map(function (c) { return c.course_id; }) : []; }

  function visible(table, row) {
    var p = me(), r = role();
    if (table === "courses") return row.is_active || isStaff();
    if (table === "cohorts") return true;
    if (!p) return false;
    if (r === "super_admin") return true;
    if (table === "lessons") return isAdminOf(row.course_id) || enrolled(row.course_id, row.cohort_id);
    if (table === "lesson_content" || table === "lesson_answers") { var st = lessonState(row.lesson_id); return st === "staff" || st === "after" || (table === "lesson_content" && st === "open"); }
    if (table === "lesson_files") return canReadFile(row);
    if (table === "waitlist") return isAdminOf(row.course_id);
    if (table === "profiles") return row.id === p.id || (r === "admin" && DB.enrollments.some(function (e) { return e.user_id === row.id && staffCourses().indexOf(e.course_id) >= 0; }));
    if (table === "payments") return row.user_id === p.id;
    if (table === "enrollments") return row.user_id === p.id || (r === "admin" && staffCourses().indexOf(row.course_id) >= 0);
    if (table === "course_staff") return row.user_id === p.id;
    return false;
  }
  function today() { return new Date().toLocaleDateString("en-CA", { timeZone: "Africa/Lagos" }); }
  function isAdminOf(cid) { return role() === "super_admin" || (role() === "admin" && staffCourses().indexOf(cid) >= 0); }
  function enrolled(cid, coh) { var p = me(); return !!p && DB.enrollments.some(function (e) { return e.user_id === p.id && e.course_id === cid && e.cohort_id === coh && e.status === "active"; }); }
  function lessonState(id) { var l = DB.lessons.filter(function (x) { return x.id === id; })[0]; if (!l) return "none";
    if (isAdminOf(l.course_id)) return "staff"; if (!enrolled(l.course_id, l.cohort_id)) return "none";
    return l.is_open && l.answers_open ? "after" : l.is_open ? "open" : "locked"; }
  function canReadFile(f) { if (isAdminOf(f.course_id)) return true; if (f.audience === "staff" || !enrolled(f.course_id, f.cohort_id)) return false;
    if (!f.lesson_id) return true; var st = lessonState(f.lesson_id); return f.audience === "after" ? st === "after" : st === "open" || st === "after"; }
  window.__mockToday = today;
  function canWrite(table, row) {
    if (["lessons", "lesson_files"].indexOf(table) >= 0) return isAdminOf(row.course_id);
    if (["lesson_content", "lesson_answers"].indexOf(table) >= 0) return lessonState(row.lesson_id) === "staff";
    if (table === "waitlist") return role() === "super_admin";
    var p = me();
    if (table === "profiles") return p && row.id === p.id;
    if (["courses", "cohorts", "course_staff", "enrollments", "coupons"].indexOf(table) >= 0) return role() === "super_admin";
    return false;
  }
  function embed(table, row, sel) {
    var out = Object.assign({}, row);
    if (/profiles/.test(sel) && (table === "enrollments" || table === "payments")) {
      var pr = DB.profiles.filter(function (p) { return p.id === row.user_id; })[0];
      out.profiles = pr ? { full_name: pr.full_name, email: pr.email, phone: pr.phone, learner_type: pr.learner_type, child_name: pr.child_name } : null;
    }
    return out;
  }

  function Q(table) { this.t = table; this.f = []; this.o = null; this.lim = null; this.mode = "select"; this.single = false; this.sel = "*"; this.patch = null; this.ret = false; }
  Q.prototype.select = function (sel) { if (this.mode === "select") this.sel = sel || "*"; else this.ret = true; return this; };
  Q.prototype.eq = function (k, v) { this.f.push(function (r) { return r[k] === v; }); return this; };
  Q.prototype.in = function (k, vs) { this.f.push(function (r) { return vs.indexOf(r[k]) >= 0; }); return this; };
  Q.prototype.order = function (k, o) { this.o = [k, !o || o.ascending !== false]; return this; };
  Q.prototype.limit = function (n) { this.lim = n; return this; };
  Q.prototype.maybeSingle = function () { this.single = true; return this; };
  Q.prototype.update = function (obj) { this.mode = "update"; this.patch = obj; return this; };
  Q.prototype.insert = function (rows) { this.mode = "insert"; this.rows = [].concat(rows); return this; };
  Q.prototype.upsert = function (rows, o) { this.mode = "upsert"; this.rows = [].concat(rows); this.conflict = ((o && o.onConflict) || "id").split(","); return this; };
  Q.prototype.delete = function () { this.mode = "delete"; return this; };
  Q.prototype.gt = function (k, v) { this.f.push(function (r) { return r[k] > v; }); return this; };
  Q.prototype.is = function (k, v) { this.f.push(function (r) { return r[k] === v || (v === null && r[k] == null); }); return this; };
  Q.prototype.then = function (res, rej) { var self = this; return new Promise(function (r) { setTimeout(function () { r(self.run()); }, 5); }).then(res, rej); };
  Q.prototype.run = function () {
    var t = this.t, self = this, rows = DB[t] || [];
    var hit = rows.filter(function (r) { return self.f.every(function (fn) { return fn(r); }); });
    if (this.mode === "insert" || this.mode === "upsert") {
      var out = [];
      for (var i = 0; i < this.rows.length; i++) {
        var row = Object.assign({}, this.rows[i]);
        if (t === "waitlist") {
          if (DB.waitlist.some(function (w) { return w.course_id === row.course_id && w.email.toLowerCase() === row.email.toLowerCase(); }))
            return { data: null, error: { message: "duplicate key value violates unique constraint \"waitlist_once\"", code: "23505" } };
          row.id = "w" + (DB.seq++); row.created_at = new Date().toISOString(); DB.waitlist.push(row); out.push(row); continue;
        }
        if (t === "coupons" && DB.coupons.some(function (c) { return c.code === row.code; })) return { data: null, error: { message: "duplicate key value violates unique constraint \"coupons_pkey\"" } };
        if (t === "coupons" && row.is_active === undefined) row.is_active = true;
        if (!canWrite(t, row)) return { data: null, error: { message: "new row violates row-level security policy for table \"" + t + "\"" } };
        var keys = this.conflict || ["id"], ex = this.mode === "upsert" ? rows.filter(function (r) { return keys.every(function (k) { return r[k] === row[k]; }); })[0] : null;
        if (ex) { Object.assign(ex, row); out.push(ex); }
        else { if (!row.id && t !== "lesson_content" && t !== "lesson_answers") row.id = t.slice(0, 2) + (DB.seq++); row.created_at = row.created_at || new Date().toISOString(); (DB[t] = DB[t] || []).push(row); out.push(row); }
      }
      save(); return { data: this.ret ? out : null, error: null };
    }
    if (this.mode === "delete") {
      var gone = hit.filter(function (r) { return visible(t, r) && canWrite(t, r); });
      DB[t] = rows.filter(function (r) { return gone.indexOf(r) < 0; }); save();
      return { data: null, error: null };
    }
    if (this.mode === "update") {
      if (t === "profiles" && ("role" in this.patch || "email" in this.patch)) return { data: null, error: { message: "permission denied for table profiles" } };
      var changed = [];
      hit.forEach(function (r) { if (!visible(t, r) || !canWrite(t, r)) return; Object.assign(r, self.patch); changed.push(r); });
      save();
      return { data: this.ret ? changed : null, error: null };
    }
    if (t === "profiles" && role() === "anon") return { data: null, error: { message: "permission denied for table profiles" } };
    var vis = hit.filter(function (r) { return visible(t, r); });
    if (this.o) {
      var k = this.o[0], asc = this.o[1];
      vis = vis.slice().sort(function (a, b) { var x = a[k], y = b[k]; if (x == null && y == null) return 0; if (x == null) return 1; if (y == null) return -1; return (x < y ? -1 : x > y ? 1 : 0) * (asc ? 1 : -1); });
    }
    if (this.lim != null) vis = vis.slice(0, this.lim);
    vis = vis.map(function (r) { return embed(t, r, self.sel); });
    return this.single ? { data: vis[0] || null, error: null } : { data: vis, error: null };
  };

  var listeners = [];
  function emit(ev) { var s = session(); listeners.forEach(function (cb) { try { cb(ev, s); } catch (e) { } }); }
  function fail(status, body) {
    return { data: null, error: { name: "FunctionsHttpError", message: "Edge Function returned a non-2xx status code",
      context: new Response(JSON.stringify(body), { status: status, headers: { "Content-Type": "application/json" } }) } };
  }
  function settle(ref) {
    var pay = DB.payments.filter(function (p) { return p.reference === ref; })[0];
    if (!pay) return "unknown";
    if (pay.status === "paid") return "paid";
    var ps = DB.paystack[ref];
    if (ps === "success") {
      pay.status = "paid"; pay.paid_at = new Date().toISOString(); pay.channel = pay.channel || "card";
      var ex = DB.enrollments.filter(function (e) { return e.user_id === pay.user_id && e.course_id === pay.course_id && e.cohort_id === pay.cohort_id; })[0];
      if (ex) { ex.status = "active"; ex.payment_reference = ref; }
      else DB.enrollments.push({ id: "e" + (DB.seq++), user_id: pay.user_id, course_id: pay.course_id, cohort_id: pay.cohort_id, status: "active", payment_reference: ref, created_at: new Date().toISOString() });
      if (pay.coupon_code) { var cc = DB.coupons.filter(function (c) { return c.code === pay.coupon_code; })[0];
        DB.coupon_redemptions.push({ code: pay.coupon_code, user_id: pay.user_id, course_id: pay.course_id, cohort_id: pay.cohort_id, payment_reference: ref, percent_off: cc ? cc.percent_off : 0, discount_kobo: pay.discount_kobo || 0, paid_kobo: pay.amount_kobo, created_at: new Date().toISOString() }); }
      save(); return "paid";
    }
    if (ps === "failed") { if (pay.status === "pending") { pay.status = "failed"; save(); } return pay.status; }
    return "pending";
  }

  var client = {
    auth: {
      getSession: function () { return Promise.resolve({ data: { session: session() }, error: null }); },
      onAuthStateChange: function (cb) { listeners.push(cb); return { data: { subscription: { unsubscribe: function () { } } } }; },
      signInWithPassword: function (o) {
        var u = DB.users.filter(function (x) { return x.email.toLowerCase() === String(o.email).toLowerCase(); })[0];
        if (!u || u.password !== o.password) return Promise.resolve({ data: { session: null, user: null }, error: { message: "Invalid login credentials" } });
        var s = { access_token: "tok-" + u.id, user: { id: u.id, email: u.email } };
        localStorage.setItem(SKEY, JSON.stringify(s)); emit("SIGNED_IN");
        return Promise.resolve({ data: { session: s, user: s.user }, error: null });
      },
      signUp: function (o) {
        var email = String(o.email).toLowerCase();
        if (DB.users.some(function (x) { return x.email === email; })) return Promise.resolve({ data: { user: null, session: null }, error: { message: "User already registered" } });
        var id = "u-" + (DB.seq++), md = (o.options && o.options.data) || {};
        DB.users.push({ id: id, email: email, password: o.password });
        DB.profiles.push({ id: id, email: email, full_name: md.full_name || "", phone: md.phone || null, learner_type: md.learner_type || null, child_name: md.child_name || null, role: "student" });
        save();
        if (window.__MOCK_CONFIRM_EMAIL) return Promise.resolve({ data: { user: { id: id, email: email, identities: [{}] }, session: null }, error: null });
        var s = { access_token: "tok-" + id, user: { id: id, email: email } };
        localStorage.setItem(SKEY, JSON.stringify(s)); emit("SIGNED_IN");
        return Promise.resolve({ data: { user: { id: id, email: email, identities: [{}] }, session: s }, error: null });
      },
      signOut: function () { localStorage.removeItem(SKEY); emit("SIGNED_OUT"); return Promise.resolve({ error: null }); },
      resend: function (o) { DB.calls.push(["resend", o.email, o.type]); save(); return Promise.resolve({ data: {}, error: null }); },
      resetPasswordForEmail: function (email, opts) { DB.calls.push(["reset", email, opts && opts.redirectTo]); save(); return Promise.resolve({ data: {}, error: null }); },
      updateUser: function (o) {
        var s = session(); if (!s) return Promise.resolve({ data: null, error: { message: "Not logged in" } });
        var u = DB.users.filter(function (x) { return x.id === s.user.id; })[0]; if (o.password) u.password = o.password; save();
        return Promise.resolve({ data: { user: s.user }, error: null });
      }
    },
    from: function (t) { return new Q(t); },
    storage: { from: function (bucket) { return {
      upload: function (path, blob, o) {
        if (!isAdminOf(path.split("/")[0])) return Promise.resolve({ data: null, error: { message: "new row violates row-level security policy" } });
        if (DB.objects[path] && !(o && o.upsert)) return Promise.resolve({ data: null, error: { message: "The resource already exists" } });
        DB.objects[path] = blob && blob.size || 0; save(); return Promise.resolve({ data: { path: path }, error: null });
      },
      createSignedUrl: function (path, secs, o) {
        var f = DB.lesson_files.filter(function (x) { return x.path === path; })[0];
        if (!(path in DB.objects) || !(isAdminOf(path.split("/")[0]) || (f && canReadFile(f)))) return Promise.resolve({ data: null, error: { message: "Object not found" } });
        DB.calls.push(["signed", path]); save(); return Promise.resolve({ data: { signedUrl: window.__REAL_FILES ? "https://files.mock/" + path : "data:text/plain,mock-file" }, error: null });
      },
      remove: function (paths) { paths.forEach(function (x) { if (isAdminOf(x.split("/")[0])) delete DB.objects[x]; }); save(); return Promise.resolve({ data: [], error: null }); }
    }; } },
    rpc: function (fn, args) {
      var p = me();
      if (fn !== "set_staff") return Promise.resolve({ data: null, error: { message: "unknown function" } });
      if (role() !== "super_admin") return Promise.resolve({ data: null, error: { message: "Only the super admin can manage staff" } });
      var target = DB.profiles.filter(function (x) { return x.email.toLowerCase() === String(args.p_email).trim().toLowerCase(); })[0];
      if (!target) return Promise.resolve({ data: null, error: { message: "No account uses that email yet. Ask them to create an account on the site first." } });
      if (target.id === p.id && args.p_role !== "super_admin") return Promise.resolve({ data: null, error: { message: "You cannot remove your own super admin role" } });
      target.role = args.p_role;
      DB.course_staff = DB.course_staff.filter(function (c) { return c.user_id !== target.id; });
      if (args.p_role === "admin") (args.p_courses || []).forEach(function (cid) { if (DB.courses.some(function (c) { return c.id === cid; })) DB.course_staff.push({ course_id: cid, user_id: target.id }); });
      save(); return Promise.resolve({ data: null, error: null });
    },
    functions: {
      invoke: function (name, opts) {
        var body = (opts && opts.body) || {}, p = me(); DB.calls.push([name, body]); save();
        return new Promise(function (res) {
          setTimeout(function () {
            if (!p && name !== "join-waitlist") return res(fail(401, { error: "Please log in again, then try once more." }));
            if (name === "sweep-payments") return res({ data: { checked: 0, paid: 0, references: [] }, error: null });
            if (name === "start-payment") {
              if (body.mode_check) return res({ data: { test_mode: true }, error: null });
              var c = DB.courses.filter(function (x) { return x.id === body.course_id; })[0];
              if (!c || !c.is_active) return res(fail(400, { error: "This course is not open for enrollment right now." }));
              var co = DB.cohorts.filter(function (x) { return x.is_open; })[0];
              if (DB.enrollments.some(function (e) { return e.user_id === p.id && e.course_id === c.id && e.cohort_id === co.id && e.status === "active"; }))
                return res(fail(409, { error: "You are already enrolled in this course.", enrolled: true }));
              var code = String(body.coupon || "").trim().toUpperCase(), pct = 0;
              if (code) {
                var bad = function (m) { return res(fail(400, { error: m, coupon_error: true })); };
                var cp = DB.coupons.filter(function (x) { return x.code === code; })[0];
                if (!cp || !cp.is_active) return bad("That coupon code is not valid.");
                if (new Date(cp.expires_at).getTime() < Date.now()) return bad("This coupon has expired.");
                if (cp.course_id && cp.course_id !== c.id) return bad("This coupon is for a different course.");
                var uses = DB.coupon_redemptions.filter(function (r) { return r.code === code; });
                if (uses.some(function (r) { return r.user_id === p.id; })) return bad("You have already used this coupon.");
                if (cp.max_uses && uses.length >= cp.max_uses) return bad("This coupon has been used up.");
                pct = cp.percent_off;
              }
              var disc = Math.round(c.fee_naira * pct / 100), pay = c.fee_naira - disc;
              if (body.preview) return res({ data: { coupon: code || null, percent_off: pct, fee_naira: c.fee_naira, discount_naira: disc, pay_naira: pay }, error: null });
              var ref = "TSC-" + c.id.toUpperCase() + "-" + (DB.seq++);
              if (code && pay === 0) {
                DB.payments.push({ reference: ref, user_id: p.id, email: p.email, course_id: c.id, cohort_id: co.id, amount_kobo: 0, currency: "NGN", status: "paid", channel: "coupon", paid_at: new Date().toISOString(), note: "Free with coupon " + code, coupon_code: code, discount_kobo: disc * 100, created_at: new Date().toISOString() });
                DB.enrollments.push({ id: "e" + (DB.seq++), user_id: p.id, course_id: c.id, cohort_id: co.id, status: "active", payment_reference: ref, created_at: new Date().toISOString() });
                DB.coupon_redemptions.push({ code: code, user_id: p.id, course_id: c.id, cohort_id: co.id, payment_reference: ref, percent_off: 100, discount_kobo: disc * 100, paid_kobo: 0, created_at: new Date().toISOString() });
                save(); return res({ data: { free: true, reference: ref, course: c.name, cohort: co.name, amount_naira: 0 }, error: null });
              }
              DB.payments.push({ reference: ref, user_id: p.id, email: p.email, course_id: c.id, cohort_id: co.id, amount_kobo: pay * 100, currency: "NGN", status: "pending", channel: null, paid_at: null, note: null, coupon_code: code || null, discount_kobo: disc * 100, created_at: new Date().toISOString() });
              save();
              return res({ data: { reference: ref, access_code: "AC_" + ref, amount_naira: pay, fee_naira: c.fee_naira, discount_naira: disc, coupon: code || null, course: c.name, cohort: co.name }, error: null });
            }
            if (name === "send-coupon") {
              if (p.role !== "super_admin") return res(fail(403, { error: "Only the super admin or an admin of this course can send this coupon." }));
              var cpn = DB.coupons.filter(function (x) { return x.code === body.code; })[0];
              if (!cpn) return res(fail(404, { error: "That coupon does not exist." }));
              var outs = (body.emails || []).map(function (em) { em = String(em).toLowerCase(); DB.coupon_invites.push({ code: body.code, email: em, sent: true, created_at: new Date().toISOString() }); DB.calls.push(["coupon-mail", em, body.code, body.message || ""]); return { email: em, sent: true }; });
              save(); return res({ data: { sent: outs.length, failed: 0, results: outs }, error: null });
            }
            if (name === "verify-payment") {
              var pay = DB.payments.filter(function (x) { return x.reference === body.reference; })[0];
              if (!pay || (pay.user_id !== p.id && p.role !== "super_admin")) return res(fail(404, { error: "We could not find that payment." }));
              return res({ data: { status: settle(body.reference) }, error: null });
            }
            if (name === "join-waitlist") {
              if (DB.waitlist.some(function (w) { return w.course_id === body.course_id && w.email === body.email; })) return res({ data: { ok: true, already: true }, error: null });
              DB.waitlist.push({ id: "w" + (DB.seq++), course_id: body.course_id, full_name: body.full_name, email: body.email, phone: body.phone, note: body.note, created_at: new Date().toISOString() });
              DB.calls.push(["mail", body.email]); save(); return res({ data: { ok: true, emailed: true }, error: null });
            }
            if (name === "add-student") {
              if (p.role !== "super_admin") return res(fail(403, { error: "Only the super admin or an admin of this course can add students." }));
              var email = String(body.email || "").trim().toLowerCase(), coh = DB.cohorts.filter(function (x) { return x.is_open; })[0];
              var prof = DB.profiles.filter(function (x) { return x.email === email; })[0], created = false, pw = null;
              if (!prof) { var nid = "u-" + (DB.seq++); pw = "Tmp" + nid + "xyz"; DB.users.push({ id: nid, email: email, password: pw });
                prof = { id: nid, email: email, full_name: body.full_name, phone: body.phone, learner_type: "Student", child_name: null, role: "student" }; DB.profiles.push(prof); created = true; }
              if (DB.enrollments.some(function (e) { return e.user_id === prof.id && e.course_id === body.course_id && e.cohort_id === coh.id; }))
                return res(fail(409, { error: prof.full_name + " is already on this course.", enrolled: true }));
              var refx = null;
              if (body.amount_naira > 0) { refx = "TSC-OFF-" + (DB.seq++); DB.payments.push({ reference: refx, user_id: prof.id, email: email, course_id: body.course_id, cohort_id: coh.id, amount_kobo: body.amount_naira * 100, currency: "NGN", status: "paid", channel: "offline", paid_at: new Date().toISOString(), note: "Paid outside the website.", created_at: new Date().toISOString() }); }
              DB.enrollments.push({ id: "e" + (DB.seq++), user_id: prof.id, course_id: body.course_id, cohort_id: coh.id, status: "active", payment_reference: refx, created_at: new Date().toISOString() });
              save(); return res({ data: { emailed: true, created: created, password: pw, email: email, full_name: prof.full_name, course: "Data Analysis", cohort: coh.name }, error: null });
            }
            res(fail(404, { error: "No such function" }));
          }, 30);
        });
      }
    }
  };
  window.supabase = { createClient: function (url, key) { window.__mockClientArgs = [url, key]; return client; } };
})();
