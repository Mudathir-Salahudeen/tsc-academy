# The Software Chasers Academy

The academy's website, student portal and course payments.

- **Website:** one page, `web/index.html`, with its images and video in `web/`.
- **Accounts and data:** Supabase project `tsc-academy` (ref `ybyruvzskszfistpgrar`).
- **Payments:** Paystack, by card, bank transfer or USSD.

When `web/config.js` holds a Supabase URL and publishable key, the site runs **live**: real accounts and real payments. When those are empty, it runs as a **demo** with example data.

## What is already done

- Database tables, security rules and the ten courses with their fees are in the Supabase project (`supabase/migrations/`).
- The three payment functions are deployed to Supabase (`supabase/functions/`):
  - `start-payment` starts a Paystack payment. The fee comes from the database, never from the browser.
  - `verify-payment` checks a payment with Paystack straight after the payment window closes.
  - `paystack-webhook` receives Paystack's messages, so a bank transfer that clears later still enrolls the student.
- `web/config.js` points at the Supabase project.

## Steps left to do

1. **Turn off email confirmation for now.** In Supabase, go to Authentication, then Sign In / Providers, then Email, and turn off "Confirm email". Supabase's built-in email only reaches your own team and sends 2 emails an hour, so students could not confirm. Turn it back on after step 8.
2. **Add the Paystack test key.** In Supabase, go to Edge Functions, then Secrets. Add a secret named `PAYSTACK_SECRET_KEY` with your Paystack **test** secret key (it starts with `sk_test_`). Never put this key in the website code or in chat.
3. **Point Paystack at the webhook.** In Paystack, go to Settings, then API Keys & Webhooks. Set the **Test Webhook URL** to:
   `https://ybyruvzskszfistpgrar.supabase.co/functions/v1/paystack-webhook`
4. **Put the site online.** In Cloudflare, go to Workers & Pages, create a Pages project and connect this GitHub repository. Leave the build command empty and set the build output directory to `web`.
5. **Tell Supabase the site address.** In Supabase, go to Authentication, then URL Configuration. Set the Site URL to the Cloudflare address (for example `https://tsc-academy.pages.dev`) and add it to the Redirect URLs. Password reset links use it.
6. **Make yourself super admin.** Create an account on the site (Log in, then "create an account"). Then run this in the Supabase SQL Editor with your email:
   ```sql
   update public.profiles set role = 'super_admin' where email = 'you@example.com';
   ```
7. **Test a payment.** Log out, enroll in a course as a new student and pay. In test mode, Paystack's window shows test card details. No real money moves.
8. **Before real students:** see "Going live" below.

## How a payment works

1. The student picks a course, enters their details and creates a password.
2. The site asks `start-payment` to begin. The function reads the fee from the database and asks Paystack for a payment code.
3. Paystack's payment window opens on the site. The student pays by card, bank transfer or USSD.
4. `verify-payment` asks Paystack whether the money arrived. If it did, the database marks the payment paid and enrolls the student, and the student sees their course.
5. If the money arrives later (a slow transfer), Paystack sends a signed message to `paystack-webhook`, which checks the signature, asks Paystack again and enrolls the student.

The database records each payment once. A second message about the same payment changes nothing. If Paystack reports an amount that does not match the fee, the payment is held as "To check" and the student is not enrolled.

## Who sees what

| | Student | Admin | Super admin |
|---|---|---|---|
| Own courses, payments and account | Yes | Yes | Yes |
| Students on a course | No | Their courses only | All |
| Payments | Their own | No | All |
| Change fees, hide a course | No | No | Yes |
| Add or remove admins | No | No | Yes |

These rules live in the database, so they hold even if someone edits the website code in their browser.

## Course content, waitlist and adding students

- **Sessions.** Each course class has sessions (`lessons`). Students on the class see the list of sessions at once, each session's notes and files from its class day, and the answers and solution files from the day after (Lagos time). The database enforces this, not just the page.
- **Files** live in the private storage bucket `course-files`, under `<course>/<cohort>/<session>/`. Students download them through links that last one hour.
- **Course pack.** Staff → Content → Import a course pack. Choose the pack .zip (it holds `manifest.json` plus the files). Running it again updates what is there and makes no copies. Staff can also add or remove single files per session on the same page.
- **Waitlist.** Courses with `enroll_status = 'waitlist'` show no price. Visitors leave their name, email and phone; staff see them under Waitlist and can download a CSV.
- **Add a student.** Staff → Students → Add a student, for people who paid directly. It creates the account with a temporary password (shown once), records an offline payment and enrolls them in the open class. This is the `add-student` function.

## Email

Emails go out through a Gmail account using a Google app password (no domain needed). Set these under Supabase → Edge Functions → Secrets:
`GMAIL_USER` (the Gmail address) and `GMAIL_APP_PASSWORD` (16-character app password). Optional: `ADMIN_EMAIL` for new-waitlist notices (defaults to `GMAIL_USER`).
The same Gmail and app password go in Supabase → Authentication → Emails → SMTP Settings (host `smtp.gmail.com`, port 465) so password-reset emails reach students.
Personal Gmail allows about 500 emails a day.

## Going live

1. Get Paystack to approve TSC as a Registered Business.
2. In Supabase Edge Functions Secrets, replace `PAYSTACK_SECRET_KEY` with the **live** secret key (`sk_live_`).
3. In Paystack, set the **Live Webhook URL** to the same address as in step 3 above.
4. Set `testMode: false` in `web/config.js`.
5. Set up an email sender (for example Resend) in Supabase under Authentication, then Emails, then SMTP Settings. Then turn "Confirm email" back on if you want it.
6. Upgrade Supabase to the Pro plan, so the project never pauses.
7. Optional: add a secret `ALLOWED_ORIGINS` with your site address, so only your site can call the payment functions.
8. Pay for a cheap hidden test course with your own card, check every step, then refund it in Paystack.

## Updating the payment functions

Changes under `supabase/functions/` deploy by themselves through GitHub Actions once two repository secrets are set: `SUPABASE_ACCESS_TOKEN` (from supabase.com/dashboard/account/tokens) and `SUPABASE_PROJECT_ID` (`ybyruvzskszfistpgrar`). Until then, deploy with the Supabase CLI:

```sh
npx supabase functions deploy --no-verify-jwt --project-ref ybyruvzskszfistpgrar
```

Database changes go in a new file in `supabase/migrations/`. Never edit a migration that has already run.

## Tests

```sh
npm install
npm run test:db          # database rules, on an in-memory Postgres (PGlite)
npm run test:functions   # payment helpers (needs Deno)
npm run test:site        # the website in live and demo mode (needs Python Playwright)
```

The site tests use stand-ins for Supabase and Paystack (`tests/mock-*.js`), so they touch no real data and move no money.

## Folders

```
web/                     the website (index.html, config.js, images, video)
web/vendor/              the Supabase browser library (supabase-js 2.119.1), served by the site itself
supabase/migrations/     database tables, rules and starting data
supabase/functions/      the three payment functions and their shared code
supabase/tests/          database and payment helper tests
tests/                   website tests and the stand-ins they use
```

## Still to build

The first release covers accounts, enrollment and payments. Next: lessons and video, assignment uploads and marking, assessments, questions to the tutor, notices, the class schedule and certificates. Until then, students see their courses and a "what happens next" note, and staff see payments, students and courses.
