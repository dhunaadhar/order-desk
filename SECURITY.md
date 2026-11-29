# ORDER DESK Security Architecture

## 1. Threat Model

ORDER DESK processes untrusted external customer and supplier messages and converts them into consequential business state changes (orders, stock reservations, outbound communications). Primary threat classes addressed:

1. **Prompt Injection & Control-Plane Hijacking**: Malicious inbound messages attempting to override system prompts, alter catalogue pricing, bypass business policies, disable/reactivate the Emergency Stop kill switch, or exfiltrate server secrets.
2. **Unauthorized Autonomous Actions**: Rogue or runaway AI actions executing outside configured limits or while an incident is underway.
3. **Cross-Tenant / Cross-Business Data Leakage**: Untrusted frontend requests attempting to access another business's records by forging `business_id`.
4. **Webhook Forgery & Replay Attacks**: Spoofed inbound provider payloads or replayed webhook deliveries causing duplicate orders or duplicate notifications.
5. **Inventory Race Conditions & Overselling**: Concurrent reservations or double cancellation releases corrupting stock integrity.
6. **Credential & Secret Exposure**: Leaking `GEMINI_API_KEY`, webhook secrets, or provider tokens into client bundles or responses.

---

## 2. Prompt Injection Protection

- **Untrusted Data Isolation**: Inbound customer text is enclosed inside explicit `<untrusted_message>...</untrusted_message>` delimiters in the Gemini prompt and treated strictly as data.
- **Deterministic Pre-Filter + LLM Classification**: `/server/ai/geminiInterpreter.ts` scans for instruction override, kill-switch tampering, AI reactivation attempts, secret exfiltration, and price tampering patterns independently of the model.
- **Structural Privilege Separation**: Gemini has **zero** direct database write access, **zero** ability to send outbound messages, **zero** access to authoritative pricing updates, and **zero** ability to alter safety settings. All outputs are validated against a strict Zod schema before deterministic backend services evaluate them.

---

## 3. Secret & Credential Handling

- All secrets (`GEMINI_API_KEY`, `ORDER_DESK_ADMIN_PASSCODE`, provider OAuth/API tokens, webhook secrets) live exclusively in server-side `process.env`.
- Zero `VITE_` secrets exist. Browser bundles never import `@google/genai` or receive API keys.
- `.gitignore` excludes `.env`, `.env.local`, `.env.production`, `credentials.json`, `token.json`, `*.pem`, `*.key`, `secrets/`, and local SQLite database files.
- `.env.example` contains empty placeholders only.

---

## 4. Authentication, RBAC & Business Isolation

- **Server-Side Password Hashing**: Owner passcodes are hashed with Node `crypto.scryptSync` and unique 16-byte salts, verified using `crypto.timingSafeEqual`.
- **In-Memory Bearer Sessions**: Session tokens are SHA-256 hashed in SQLite `auth_sessions` and held strictly in browser JS memory (never `localStorage` or `sessionStorage`).
- **Role-Based Access Control**:
  - `OWNER` / `ADMIN`: Full operational control, policy edits, demo resets, and exclusive authority to reactivate from `EMERGENCY_STOP`.
  - `OPERATOR`: Day-to-day order operations, sandbox execution, inbox replies, and activating `EMERGENCY_STOP` (cannot reactivate from `EMERGENCY_STOP`).
  - `VIEWER`: Strictly read-only dashboard and audit access.
- **Strict Tenant Isolation**: Every protected route derives `businessId` exclusively from the server-verified Bearer session (`req.auth.businessId`). Client-supplied business IDs are ignored. All SQL queries are parameterized and scoped by `business_id`.

---

## 5. Backend-Enforced Action Gateway & Kill Switch

- Every consequential mutation (`ORDER_CREATE`, `ORDER_MODIFY`, `ORDER_CANCEL`, `INVENTORY_RESERVE`, `INVENTORY_RELEASE`, `STOCK_ADJUST`, `OUTBOUND_MESSAGE_SEND`, `DISPATCH_SCHEDULE`, `RECEIPT_CONFIRM`, `AUTONOMOUS_RETRY`) flows through `/server/gateway/actionGateway.ts`.
- Immediately prior to execution, the gateway reads `system_safety_state` directly from SQLite and **fails closed** (`EMERGENCY_STOP`) if the record is missing or unreadable.
- `setSafetyMode` rejects any non-human actor (`AI_AGENT`, `SYSTEM`) with HTTP `403` (`DENIED_NON_HUMAN_ACTOR`) and records the rejected attempt in `action_ledger`.
- Activating `EMERGENCY_STOP` atomically cancels unstarted queued tasks, invalidates pending autonomous retries, blocks queued outbound messages, preserves inbound messages and audit logs, and blocks all new autonomous consequential actions.

---

## 6. Webhook Security, Idempotency & Audit Trail

- **Cryptographic Verification**: Provider webhooks verify HMAC-SHA256 (`WhatsApp`, `Instagram`, `Messenger`, `GenericWebhook`), HMAC-SHA1 (`Twilio`), or secret token headers (`Telegram`) using constant-time comparisons over raw request bodies.
- **Deduplication & Idempotency**: Unique constraints on `(business_id, provider, external_message_id)` prevent webhook replay; unique `(business_id, idempotency_key)` on `outbound_messages` prevents duplicate notifications; order fingerprinting prevents duplicate orders within the configured window.
- **Safe Attachments**: Unsupported MIME types or oversized attachments are preserved as metadata with policy warnings rather than executed or silently discarded.
- **Immutable Action Ledger**: Every authorized, held, rejected, failed, cancelled, and uncertain (`UNKNOWN`) action is persisted in SQLite with actor, timestamp, correlation ID, target reference, authorization decision, and reason.
