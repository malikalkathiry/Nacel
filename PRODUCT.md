# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Stack

SvelteKit + TypeScript on Vercel, Tailwind CSS, shadcn-svelte, SikandarJODD/ai-elements for the agent chat. Postgres on Neon with row level security, Drizzle, custom sessions (Lucia pattern), pg-boss workers and Hermes on an instabox VPS, Python workers later (OR-Tools). Licensed AGPL-3.0, following frappe/crm. Details in `docs/spesifikasi-teknis.md`. One responsive web app, desktop-first, with mobile flows tuned for Login, Home, Persetujuan and the agent chat. The shell (tab bar versus sidebar) switches at 768px; page content is checked at 360, 390, 768, 1024 and desktop widths.

## Users

One operator runs the whole business from Nacel: an Indonesian small online-business owner or their operations lead, selling on marketplaces and social media, with 5–20 staff. Staff are data records (shifts, availability), not login users. Competition judges do not sign up or log in: they open pre-made demo accounts by QR code, each a separate workspace, and use the hosted product as a real operator would.

## Product Purpose

Nacel is an open-source, self-hostable Business Operating System: ERP + CRM that an AI agent operates (structural customization by the agent is planned after the MVP). The agent is the engine, Nacel is the housing that holds it safely (data, rules, approvals, audit), and the owner is the pilot. Success means the operator runs stock, orders, purchasing, staff shifts, social posting, posters and bookkeeping from one place, and every critical agent action waits for the operator's approval.

## Positioning

The agent does the work inside a real ERP/CRM instead of beside it: it changes modules, fields and workflows, drafts purchase orders, schedules shifts with OR-Tools, makes posters with a real design tool (FigCraft, not AI image generation) and posts to social channels, while human-in-the-loop approval and an append-only audit stand between the agent and anything critical. Open source (AGPL-3.0-only) and also offered hosted, ready to use.

## Operating Context

- Sales channels: Shopee, TikTok Shop, Tokopedia (sandbox or simulator for the competition).
- Social: Facebook Page, Instagram, Threads, TikTok (developer mode for the competition; a few connected as samples is enough).
- Agent: Hermes, model provider swappable (GPT, Claude, Gemini, gateways).
- Language: Indonesian UI.

## Capabilities and Constraints

- Modules: ERP customization core, products/variants/inventory, purchasing & suppliers, sales & marketplace sync, CRM, warehouse, HR & shifts, social schedule & publishing, poster & media studio, light bookkeeping & reports (Bigcapital as reference), engagement analytics (competitor monitoring: Instagram only in v1).
- HITL approval before critical actions; the agent never moves money (no transfers, refunds, payouts).
- Posters: canvas presets 1080×1350 and 1080×1920, custom 512–2160 px. The agent follows the user's design orders; prices/SKUs must match the database. Catalog photos never enter a poster automatically.
- Chat attachments via a "+" button; the role of an attached photo follows the user's words.
- Every feature must adapt an open-source reference repository; nothing built from zero.

## Brand Commitments

- Name: Nacel (from KBBI na·sel, spelled with c: the frame that houses an aircraft engine). Story: engine (agent) – housing (Nacel) – pilot (owner).
- No visual inheritance from the earlier HECTIC project (user, 18 Dec 2026).

## Evidence on Hand

No real customers, metrics or testimonials. The built UI never contains fabricated numbers or data: screens read from the database and show empty states. Demo and test data exist only in demo workspaces, filled by the seed step through the same action gateway as real data and labeled as demo.

## Product Principles

1. The owner stays the pilot: the agent proposes, the owner approves anything critical.
2. Every agent action is visible and traceable in the audit.
3. One operator should see the whole business at a glance, then act in one step.
4. Honest about environments: sandbox and dev-mode connections are labeled as such.

## MVP scope (decided 19 Dec 2026, deadline 6 Jan 2027)

Principle: every module has its menu entry and a basic working page in the first release; detailed features follow once the MVP is complete. The golden path (the agent proposes, the operator approves, the server executes, the audit records it) is tested hard before any detail is added.

- Agent changes to the ERP's structure (custom fields, modules, schema) are deferred until the project is complete; they are not part of the MVP.
- Studio poster stays a main module. First release: a structured template rendered headlessly with FigCraft's CLI (storytold/figcraft, Apache-2.0 or MIT), filled from a form and the agent chat. The full visual editor follows the MVP.
- Kas & pembukuan: cash and bank balance, money in and out, CSV import, one summary of profit and loss plus cash flow. No double-entry journal or balance sheet yet.
- Medsos: List and Week views, one or two channels.
- Staf & shift: weekly roster with hard rules solved by OR-Tools; the solver worker can follow the MVP.
- Agent chat: one right-hand overlay panel, no corner-snapping floating button.
- Marketplace: Seller Center report import plus manual entry; the official APIs stay an empty interface.
- CRM: Lead, Deal, Kontak and Organisasi first, following frappe/crm. Tugas, Kanban, CSV import, bulk actions and agent suggestions follow the MVP.
- Profil: Akun, a minimal Keamanan (password, active sessions with revoke), Tampilan, and a read-only Agen & persetujuan with a pause switch. 2FA, multiple emails, API tokens and Notifikasi follow the MVP.
