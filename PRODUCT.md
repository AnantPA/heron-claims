# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Staff at home insurers, in three roles, each seeing only their own organisation's data:

- **Handlers** upload claim-form PDFs, check and correct the values the app read from each form, link the policy, and acknowledge the claim within the organisation's business-day deadline.
- **Adjusters** assess acknowledged claims: set the settlement amount, approve, deny, or ask the Handler for more information.
- **Admins** record payments (often in instalments), write the approval rules, and manage users, API keys, webhooks, organisation settings, reports, audit history and forms the app could not read.

They work at desks most of the day. Phones and tablets are a secondary context (checking or approving a claim away from the desk) and must still work fully.

## Product Purpose

Heron Claims takes a home-insurance claim from an uploaded form to a settled payment. It reads the claim form, tracks the acknowledgement deadline, applies each organisation's approval rules to decide who signs off, records decisions and instalment payments, and keeps partner systems in step through a public API and webhooks. Success is a claim that is acknowledged on time, decided by the right people, and paid correctly, with a full history of who did what.

## Operating Context

- Multi-tenant: two seeded organisations (Harbour Mutual, Europe/London, GBP; Lakeside Insurance, America/New_York, USD). Every date and time shows in the user's own timezone; amounts show in the organisation's currency.
- Claim lifecycle: Reported → In assessment (or Information requested) → Approved → Partly paid → Settled, or Denied.
- Several people can have the same claim open: presence ("also viewing") and live updates over websockets; a stale save is refused and the user is offered a reload.
- Data-dense screens: a claims list that may hold 200,000 claims, filters held in the URL, CSV exports built in the background.
- Built as an interview practical; everything runs in Docker Compose.

## Capabilities and Constraints

- Frontend: React 19, TypeScript, Mantine 8, TanStack Query, React Router 7, Vite. Fonts are self-hosted through Fontsource (no external font CDNs).
- Policyholder date of birth is regulated: Handlers can set it but never read it back; Adjusters and Admins can see it.
- Copy voice is plain, specific British English ("organisation", "Couldn't read form", "Acknowledge by").
- No OCR, SSO, MFA, password-reset email or currency conversion.

## Brand Commitments

- The name **Heron Claims** and the small heron mark are binding. Colours, typography and the rest of the visual language are free to replace.

## Evidence on Hand

- Seeded demo data (47 claims across every state, users per role, policies, approval rules) and an optional 200,000-claim load.
- No customer logos, testimonials or metrics exist; none may be invented.

## Product Principles

1. The claim's state and its next deadline are always the first thing a user can read.
2. Every number that drives a decision (amount, settlement, paid, confidence of a value read from the form) is legible at a glance and lines up in columns.
3. Nobody overwrites anyone else: concurrent edits are surfaced, never silently lost.
4. Desk-first density, but nothing on a phone is missing or broken.

## Accessibility & Inclusion

WCAG 2.2 AA: text and state colours meet contrast, every control is keyboard reachable with a visible focus ring, touch targets are at least 24px (44px on coarse pointers), and reduced motion is respected.
