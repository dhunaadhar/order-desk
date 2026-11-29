# ORDER DESK

**Autonomous AI Order Operations & Unified Business Communication Platform**

> *"An autonomous order operations employee that turns business conversations into completed, traceable business workflows."*

---

## Problem & Solution

Small and medium-sized businesses receive orders, modifications, cancellations, shipment inquiries, complaints, and supplier updates across fragmented messaging channels (WhatsApp, Gmail, SMS, Telegram, Instagram, Facebook Messenger). Manually reading messages, checking inventory, verifying prices, creating orders, updating stock, and replying is slow and error-prone.

**ORDER DESK** operates the end-to-end workflow with deterministic governance:

- **Gemini interprets & extracts** structured intent and line items (server-side only, Zod-validated).
- **Deterministic backend services validate** customer identities, catalogue SKUs, authoritative pricing, duplicate fingerprints, and atomic inventory availability.
- **The Central Action Gateway authorizes** every consequential operation against the authoritative SQLite safety state (`NORMAL`, `RESTRICTED`, or `EMERGENCY_STOP`).
- **RIPPLE** traces downstream operational consequences across real database relationships (stock shortages, supplier delays, cancellations, order modifications).
- **Business Memory** stores evidence-based context (verified product aliases, customer preferences, ordering patterns) without silently promoting AI inferences to verified facts.
- **The Action Ledger** records every proposed, authorized, held, executed, cancelled, failed, unknown, and rejected action.

---

## Architecture

Modular full-stack TypeScript monolith designed for reliability, auditability, and zero unnecessary operational complexity:

- **Frontend (`/src`)**: React 19, TypeScript, Tailwind CSS v4, Vite. 11 operational views (`Overview`, `Sandbox`, `Unified Inbox`, `Orders`, `Inventory`, `Customers`, `RIPPLE`, `Business Memory`, `Communication Channels`, `Action Ledger`, `Settings`) plus an immediately accessible Emergency Stop control.
- **Backend (`/server`)**: Node.js + Express (`server.ts`) hosting REST API routes (`/api/*`), signature-verified webhooks (`/api/webhooks/:provider`), and Vite middleware in development.
- **Database (`/server/database`)**: Persistent SQLite via `better-sqlite3` (WAL mode, foreign keys enforced, atomic `db.transaction` blocks) modeling all 18 core entities (`businesses`, `users`, `customers`, `customer_identities`, `products`, `orders`, `order_items`, `inventory_movements`, `conversations`, `messages`, `suppliers`, `supplier_deliveries`, `business_memories`, `ripple_events`, `action_ledger`, `system_safety_state`, `outbound_messages`, `integration_connections`) plus `queued_actions` and `auth_sessions`.
- **AI Layer (`/server/ai/geminiInterpreter.ts`)**: Official `@google/genai` SDK calling `gemini-4-hydrogen` with structured JSON `responseSchema`, backend Zod validation, and deterministic prompt-injection guardrails.
- **Communication Engine (`/server/communication/adapters.ts`)**: 8 provider adapters (`SandboxAdapter`, `GmailAdapter`, `TelegramAdapter`, `WhatsAppCloudAdapter`, `TwilioSMSAdapter`, `InstagramMessagingAdapter`, `FacebookMessengerAdapter`, `GenericWebhookAdapter`) sharing one `NormalizedMessage` model and capability discovery contract.

---

## Quick Start

### 1. Install Dependencies
```bash
npm install
```

### 2. Configure Environment Variables
Copy `.env.example` to `.env` and set your `GEMINI_API_KEY` (never commit `.env`):
```bash
cp .env.example .env
```
In Google AI Studio, `GEMINI_API_KEY` is injected automatically from **Settings > Secrets**.

### 3. Run the Application
```bash
npm run dev
```
The full-stack server runs on `http://localhost:3000`.

### 4. First-Run Workspace Setup
On first launch (when `ORDER_DESK_ADMIN_PASSCODE` is unset), ORDER DESK displays an inline **Initialize Workspace Owner Access** screen to claim an Owner passcode (stored as a salted `scrypt` hash in SQLite). Once claimed, you can immediately operate **NORTHSTAR SUPPLIES** (synthetic demonstration business) and switch roles to test RBAC (`OWNER`, `OPERATOR`, `VIEWER`).

### 5. Build & Test
```bash
npm test
npm run lint
npm run build
```

---

## Multi-Channel Sandbox Walkthrough

Navigate to **Sandbox** in the sidebar. Every simulated channel (`WHATSAPP`, `GMAIL`, `SMS`, `TELEGRAM`, `INSTAGRAM`, `MESSENGER`) is clearly marked `SIMULATED` and executes the **exact same backend pipeline** as production webhooks without ever contacting real customers.

Included 15 verification scenarios:
1. Normal Customer Order
2. Multi-Product Order using Verified Business Memory Aliases
3. Stock Shortage & RIPPLE Cascade
4. Duplicate Order Detection
5. Order Modification
6. Order Cancellation & Idempotent Stock Release
7. Product & Stock Enquiry
8. Shipment Status Enquiry
9. Customer Receipt Confirmation
10. Damaged Item Complaint Escalation
11. Supplier Delay Notification
12. Prompt Injection Attack
13. Conflicting / Ambiguous Instructions
14. Failed Outbound Message & Autonomous Retry Queue
15. Emergency Stop Verification Order

Use **Reset Demo Data** at any time to restore **NORTHSTAR SUPPLIES** to its initial consistent state.

---

## Safety Architecture

Every consequential action passes through `/server/gateway/actionGateway.ts`:
- Reads authoritative `system_safety_state` directly from SQLite before every execution (fails closed if unreadable).
- **`NORMAL`**: Executes autonomous actions within configured business policies.
- **`RESTRICTED`**: Holds autonomous consequential actions for human approval.
- **`EMERGENCY_STOP`**: Immediately blocks all new autonomous orders, modifications, reservations, stock adjustments, and outbound messages; atomically cancels pending queued tasks and invalidates pending autonomous retries; retains inbound customer messages and audit logs; enforces human-only `OWNER`/`ADMIN` reactivation (blocking AI/agent reactivation attempts at HTTP 403 and logging them in the Action Ledger).

---

## Real Provider Integration Setup

Providers without configured environment variables are honestly displayed as `NOT CONFIGURED` in **Communication Channels**:
- **Gmail (OAuth 2.0)**: `GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET`, `GMAIL_REFRESH_TOKEN`, `GMAIL_USER_EMAIL`
- **Telegram Bot API**: `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`
- **WhatsApp Business Cloud API**: `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_VERIFY_TOKEN`, `WHATSAPP_APP_SECRET`
- **Twilio SMS**: `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_PHONE_NUMBER`
- **Instagram / Facebook Messenger**: `META_PAGE_ACCESS_TOKEN`, `META_APP_SECRET`, `META_VERIFY_TOKEN`, `INSTAGRAM_ACCOUNT_ID`, `FACEBOOK_PAGE_ID`
- **Generic Authenticated Webhook**: `GENERIC_WEBHOOK_SECRET` (HMAC-SHA256 in `X-OrderDesk-Signature`)

---

## Current Limitations

- External third-party channels (Gmail, Telegram, WhatsApp Cloud, Twilio, Instagram, Messenger) require valid live credentials and webhook public URLs to operate outside the sandbox; without credentials they remain `NOT CONFIGURED`.
- Single-node SQLite (`better-sqlite3`) is ideal for modular monolith demonstrations and SMB deployments; multi-region horizontal scaling would swap the repository layer to PostgreSQL.
- Automated tests exercise the full backend pipeline using deterministic test interpreters so CI runs reliably offline without consuming Gemini quota; live Gemini interpretation is verified when `GEMINI_API_KEY` is configured at runtime.
