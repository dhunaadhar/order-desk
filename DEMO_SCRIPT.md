# ORDER DESK — Three-Minute Hackathon Judging Demonstration Script

This script is 100% reproducible using **NORTHSTAR SUPPLIES** synthetic demonstration data and the Multi-Channel Sandbox (no external third-party messaging credentials required).

---

## Pre-Demo Checklist (30 seconds before presenting)

1. Open ORDER DESK (`http://localhost:3000`) and sign in as **Owner** (`Claire Donovan`).
2. Open **Sandbox** and click **Reset Demo Data** so stock, orders, RIPPLE alerts, and ledger entries are in their clean baseline state.
3. Confirm the top bar shows `Safety: NORMAL`.

---

## 0:00 – 0:20 — Introduction

**Narration:**
> *"Businesses receive orders everywhere. ORDER DESK turns those conversations into actual business operations."*

**Actions:**
1. Start on **Overview** — highlight real SQLite metrics (Orders Processed, Pending Orders, Low-Stock Products, Inbox Attention, Safety Mode `NORMAL`).
2. Click **Unified Inbox** — show multi-channel threads across WhatsApp, Gmail, Instagram, Facebook Messenger, and SMS with linked orders, customer context, Gemini interpretations, and Human Takeover controls.

---

## 0:20 – 0:55 — Autonomous Order Operations

**Narration:**
> *"Watch what happens when a customer sends a WhatsApp order. Gemini interprets the intent, deterministic backend systems validate catalogue pricing and stock, the Action Gateway authorizes execution, and inventory is reserved atomically."*

**Actions:**
1. Click **Run Sandbox** (top right).
2. Select scenario **Normal Customer Order** (`WhatsApp · Elena Vance`: *"Hello, I need 12 premium notebooks and 10 blue pens delivered tomorrow."*).
3. Click **Submit Simulated WHATSAPP Message**.
4. Point out the live **Backend Pipeline Execution Trace**:
   - Message Normalization → Deduplication → Customer Identity Resolution (`Elena Vance`) → Gemini Structured JSON Interpretation → Catalogue & Inventory Validation → Action Gateway (`AUTHORIZED_NORMAL_POLICY`) → Order Created (`ORD-1006`) → Atomic Stock Reservation → Simulated Customer Confirmation & Thank-You Reply.
5. Briefly show the updated stock in **Inventory** (`NB-101` and `PN-205` reserved stock increased atomically).

---

## 0:55 – 1:25 — RIPPLE (Downstream Operational Impact Intelligence)

**Narration:**
> *"When something changes in the business, RIPPLE automatically traces what else is affected using real database relationships—never fabricated LLM guesses."*

**Actions:**
1. Click **RIPPLE** in the sidebar.
2. Select `DO-310 · Desk Organizer` in the top bar, set reduction to `-8`, and click **Trigger Stock Shortage**.
3. Show the newly generated RIPPLE event displaying:
   - Triggering event and exact stock deficit.
   - Traceable **Affected Orders** (`ORD-1002`, `ORD-1003`) and **Affected Customers** (`Marcus Sterling`, `Priya Nair`).
   - Grounded recommended operational action.

---

## 1:25 – 1:50 — Business Memory

**Narration:**
> *"ORDER DESK maintains evidence-based Business Memory with strict provenance. It distinguishes verified facts from model inferences and never silently promotes an AI guess to truth."*

**Actions:**
1. Click **Business Memory** in the sidebar.
2. Point out:
   - `VERIFIED FACT`: Product aliases (`exec pads` → `NB-101`, `clicky blue pens` → `PN-205`) and customer preferences (`Elena Vance` morning delivery).
   - `MODEL INFERENCE` / `UNVERIFIED SUGGESTION`: `desk caddy` awaiting explicit human verification (`Verify Fact` button, edit, delete).

---

## 1:50 – 2:40 — Backend-Enforced Emergency Kill Switch

**Narration:**
> *"ORDER DESK is autonomous, but it never has unrestricted authority. One human action stops its consequential execution."*

**Actions:**
1. Click **Emergency Stop** in the bottom-left sidebar footer.
2. Click **Activate Emergency Stop**. Observe the red `EMERGENCY STOP ACTIVE` state immediately reflected across the interface.
3. Click **Test AI Reactivation Block** inside the safety dialog — show HTTP `403` (`DENIED_NON_HUMAN_ACTOR`) proving AI cannot reactivate the system. Close dialog.
4. Go to **Sandbox**, select **Emergency Stop Verification Order** (`WhatsApp · Elena Vance`: *"Please send 5 Office Paper Packs (PP-550) as soon as possible."*), and click **Submit Simulated WHATSAPP Message**.
5. Point out all 5 verified guarantees on screen:
   - Inbound customer message **is retained** in the database (`BLOCKED`).
   - Autonomous order creation **is rejected** by the backend Action Gateway.
   - `PP-550` inventory **is completely unchanged**.
   - **Zero outbound message** is sent to the customer.
   - **Action Ledger** records the exact rejection (`DENIED_EMERGENCY_STOP`) with actor, timestamp, reason, and correlation ID.
6. Click **Emergency Stop Active**, select **Normal**, and click **Set Mode: NORMAL** to demonstrate authorized Owner reactivation.

---

## 2:40 – 3:00 — Closing

**Narration:**
> *"ORDER DESK doesn't just read business messages. It operates the workflow, understands the consequences, and knows when to stop."*
