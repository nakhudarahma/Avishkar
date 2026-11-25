# NIRIKSHAN

**Making the Invisible Visible**

A civic-tech child welfare reporting, human verification, and multi-agency response coordination platform built for India.

---

## Table of Contents

- [Overview](#overview)
- [Core Design Principles](#core-design-principles)
- [System Architecture](#system-architecture)
- [Authentication and Access Model](#authentication-and-access-model)
- [Case Lifecycle and Progressive Dispatch](#case-lifecycle-and-progressive-dispatch)
- [Technology Stack](#technology-stack)
- [Repository Structure](#repository-structure)
- [Getting Started (Local Development)](#getting-started-local-development)
- [Database and Migrations](#database-and-migrations)
- [Testing and Quality Checks](#testing-and-quality-checks)
- [Deployment (Vercel + Render)](#deployment-vercel--render)

---

## Overview

NIRIKSHAN connects citizens reporting child distress concerns with verified community responders (PCRN), regional coordinators, child welfare professionals, partner NGOs, hospitals, and law enforcement.

The system handles the end-to-end operational lifecycle:

1. **Citizen Reporting:** Citizens submit structured welfare concerns with browser GPS, interactive Leaflet map pin placement, Nominatim place search, emergency priority levels (`IMMEDIATE`, `URGENT`, `STANDARD`), and encrypted media evidence.
2. **Progressive Community Dispatch (PCRN Level 1):** An active background dispatch worker offers nearby verification requests across expanding geofenced radii (`1 km -> 2 km -> 5 km -> 10 km`) to approved responders with fresh locations.
3. **Human Verification Gate:** Verified Level 1 responders conduct on-ground human verification (`VERIFIED`, `NOT_VERIFIED`, or `NEEDS_SUPPORT`) before partner organizations are routed.
4. **Level 2 Coordination and Escalation:** Exhausted dispatches, `IMMEDIATE` emergencies, and explicit Level 1 requests escalate automatically into the Level 2 coordinator queue for direct claim and multi-agency coordination.
5. **Post-Verification Routing and Level 3 Intervention:** Once verified, cases route to eligible NGOs, hospitals, or police units based on service capabilities and coverage boundaries. NGOs assign authorized Level 3 professionals to execute interventions, follow-ups, and audited case closures.

---

## Core Design Principles

- **Human Verification Only:** There is no automated or AI-driven risk scoring or triage approval. Every verification and escalation decision is executed and audited by an accountable human responder or coordinator.
- **Progressive Information Disclosure:** Before acceptance, Level 1 responders and external organizations receive only bounded area, distance, and non-identifying summary metadata. Full case details and signed evidence URLs are gated behind an accepted assignment and audit log entry.
- **Defense-in-Depth Security:** Express API middleware enforces JWT verification, role-based access control, Zod schema validation, magic-byte file verification, and IP/auth rate limiting, backed by PostgreSQL Row-Level Security (RLS) policies.
- **Privacy-Preserving Analytics:** Deep analytics endpoints enforce k-anonymity cell suppression (`k >= 5`), spatial grid coarsening, and strict exclusion of PII from aggregate exports.

---

## System Architecture

```text
+-----------------------------------+
|        Frontend (React 19)        |
|  PWA, Leaflet Map, Realtime UI    |
|        Hosted on Vercel           |
+-----------------+-----------------+
                  | HTTPS REST (/api)
                  v
+-----------------------------------+     +----------------------------+
|   Backend API (Express 5 + TS)    |---->| Google Identity & Resend   |
| Auth, RBAC, Dispatch Worker, SSE  |     | ID Token Check + Email OTP |
|         Hosted on Render          |     +----------------------------+
+-----------------+-----------------+
                  | Supabase JS + Pooler PG
                  v
+-----------------------------------+
|             Supabase              |
|  PostgreSQL 17 + RLS Policies     |
|  Auth Sessions + Realtime Changes |
|  Private Media Buckets (Signed)   |
+-----------------------------------+
```

---

## Authentication and Access Model

### Authentication Sequence

NIRIKSHAN enforces a single passwordless authentication pipeline across all user roles:

```text
Continue with Google
  -> Google Identity ID Token Verification (backend signature, audience, issuer, exp, verified email)
  -> 6-Digit Gmail OTP Challenge issued via Resend (linked to verified Google identity)
  -> Atomic Backend OTP Verification
  -> Active Session Issued (existing accounts restore role dashboards; new users select account type and complete onboarding)
```

OTP security configuration:
- Cryptographically random 6-digit codes stored exclusively as keyed SHA-256 HMAC hashes (`OTP_HASH_SECRET`)
- 5-minute expiration (`OTP_TTL_SECONDS=300`)
- Maximum 5 incorrect verification attempts per challenge (`OTP_MAX_ATTEMPTS=5`)
- 60-second resend cooldown (`OTP_RESEND_COOLDOWN_SECONDS=60`) and maximum 3 resends (`OTP_MAX_RESENDS=3`)
- Safe account-linking path for legacy verified accounts without duplicate profile creation

### Role Matrix

| Role | Access Scope | Primary Capabilities |
|---|---|---|
| `citizen` | Own reports | Submit reports with GPS/map pin, upload media, track live case timeline |
| `pcrn_l1` | Nearby offers and accepted cases | Sync responder GPS, accept progressive dispatch offers, verify on scene, escalate to L2 |
| `pcrn_l2` | Escalation queue and handled cases | Claim escalated cases, monitor dispatch radius history, coordinate or return to L1 |
| `pcrn_l3` | NGO-assigned cases only | Accept NGO-invited cases, view audit-logged evidence, record interventions and closure requests |
| `ngo` | Organization referrals and members | Accept verified referrals, authorize L3 professionals via email invite, track impact metrics |
| `hospital` | Medical assistance assignments | Accept verified medical referrals and update medical intervention status |
| `police` | Law enforcement assignments | Accept verified law enforcement referrals and record protective action |
| `admin` | System administration | Approve/reject responder and organization applications, inspect audit logs and analytics |

---

## Case Lifecycle and Progressive Dispatch

```text
SUBMITTED -> PENDING_ROUTING -> ROUTING (L1 Dispatch: 1 km -> 2 km -> 5 km -> 10 km)
   |                                |
   | [L1 Accepts]                   | [All Radii Exhausted or IMMEDIATE Emergency]
   v                                v
ACCEPTED / VERIFICATION        NEEDS_SUPPORT (L2 Escalation Queue)
   |                                |
   +--- [VERIFIED] -----------------+---> ORG_PENDING -> INTERVENTION -> FOLLOW_UP -> CLOSED
   |
   +--- [NOT_VERIFIED] -----------------> NOT_VERIFIED
```

- **Dispatch Worker:** Runs inside the Express runtime (`DISPATCH_WORKER_ENABLED`), claiming due `dispatch_requests` leases, expiring timed-out offers, expanding search radii (`DISPATCH_RADII_METERS`, `DISPATCH_STAGE_TIMEOUTS_SECONDS`), and notifying eligible L1 responders or escalating to L2.
- **Realtime Updates:** Authenticated clients subscribe over user- and organization-scoped Supabase Realtime channels (`notifications`, `cases`, `dispatch_offers`, `dispatch_requests`, `case_assignments`, `case_escalations`, `ngo_professional_assignments`) with automatic backoff and visibility-aware fallback polling.

---

## Technology Stack

| Layer | Technologies |
|---|---|
| **Frontend** | React 19, CRACO, Tailwind CSS, Radix UI primitives, React Router 7, TanStack Query, Lucide React, Zod |
| **Mapping and Geolocation** | Leaflet, `react-leaflet`, OpenStreetMap Nominatim search and reverse geocoding, browser Geolocation API with coarse-fix fallback |
| **Backend API** | Node.js 20+, TypeScript 5.8, Express 5, Zod, `multer`, `helmet`, `cors`, `express-rate-limit`, `pg` |
| **Database and Realtime** | Supabase (PostgreSQL 17 with RLS, SQL RPC state machines, Realtime Postgres Changes, private Storage buckets) |
| **Auth and Messaging** | Google OAuth (`google-auth-library` / tokeninfo verification), Resend transactional email API |
| **Testing** | Vitest + Supertest (backend unit and integration suites), Node.js native test runner (`node --test`) for frontend modules |

---

## Repository Structure

```text
NIRIKSHAN/
├── backend/
│   ├── src/
│   │   ├── config/          # Env validation (Zod), dispatch config, constants, org service taxonomy
│   │   ├── middleware/      # Auth/RBAC, rate limiters, request IDs, structured redacting logger, error handler
│   │   ├── routes/          # Modular REST routers (auth, cases, dispatch, verification, escalations, routing, analytics, etc.)
│   │   ├── services/        # Case workflow, progressive dispatch, email OTP, Resend client, intelligent org routing, idempotency
│   │   ├── types/           # TypeScript domain and dispatch definitions
│   │   ├── utils/           # Supabase clients, Google token verifier, magic-byte upload validator, notify, audit
│   │   ├── workers/         # Progressive L1 dispatch polling and escalation worker
│   │   ├── app.ts           # Express app composition, CORS, security headers, route mounting
│   │   └── server.ts        # HTTP listener and graceful shutdown
│   ├── scripts/             # CI boundary/secret checks, DB migration status verifier, data seeders
│   ├── supabase/migrations/ # Ordered SQL migrations (001 through 024) with rollback scripts
│   └── tests/               # Unit tests (Vitest + Supabase stub), live integration tests, contract fixtures
└── frontend/
│   ├── public/              # PWA manifest, service worker, icons
│   ├── src/
│   │   ├── components/      # DispatchMap, LocationPickerControl, EmailOtpVerificationCard, GoogleSignInButton, analytics, UI primitives
│   │   ├── constants/       # Centralized test IDs
│   │   ├── lib/             # API client, realtime provider/helpers, geolocation, dispatch API, role guards, unit tests
│   │   └── pages/           # Role workspaces (Citizen, L1, L2, L3, NGO), Onboarding, Login, Notifications, Analysis
│   ├── .npmrc               # peer dependency configuration for React 19
│   └── vercel.json          # SPA fallback rewrite rules for Vercel
```

---

## Getting Started (Local Development)

### Prerequisites

- Node.js 20 or higher
- npm 10 or higher
- A Supabase project (PostgreSQL, Auth, Storage, and Realtime enabled)
- Google Cloud OAuth 2.0 Web Client ID
- Resend API key and verified sender domain (for Gmail OTP delivery)

### Installation and Local Startup

```bash
# 1. Clone the repository
git clone https://github.com/shubhdwd/Nirikshann.git
cd Nirikshann

# 2. Install backend dependencies
cd backend
npm install

# 3. Install frontend dependencies
cd ../frontend
npm install
```

Configure `backend/.env` and `frontend/.env` using the variable tables below, then run both services in separate terminals:

```bash
# Terminal 1 - Start backend API and dispatch worker (port 3000)
cd backend
npm run dev

# Terminal 2 - Start frontend dev server (port 3001)
cd frontend
npm start
```

### Environment Variables

**Backend (`backend/.env`):**

| Variable | Required | Description |
|---|---|---|
| `PORT` | No (default `4000`) | HTTP listen port (`3000` recommended locally; injected automatically on Render) |
| `NODE_ENV` | Yes | `development`, `test`, or `production` |
| `CORS_ORIGIN` | Yes | Comma-separated allowed origins (e.g., `http://localhost:3001` or `https://your-app.vercel.app`) |
| `SUPABASE_URL` | Yes | Supabase project URL |
| `SUPABASE_PUBLISHABLE_KEY` | Yes | Supabase anon/publishable key |
| `SUPABASE_SERVICE_ROLE_KEY` | Yes | Supabase service-role key (used strictly on the backend) |
| `DATABASE_URL` | Optional | PostgreSQL pooler connection string for migration verification and seed scripts |
| `GOOGLE_CLIENT_ID` | Yes | Google OAuth 2.0 Web Client ID for backend ID token validation |
| `RESEND_API_KEY` | Yes | Resend API key for 6-digit Gmail OTP dispatch |
| `OTP_FROM_EMAIL` | Yes | Verified sender address (e.g., `NIRIKSHAN Verification <verify@yourdomain.com>`) |
| `OTP_HASH_SECRET` | Yes | High-entropy secret (minimum 16 characters, 64 recommended) for HMAC OTP hashing |
| `OTP_TTL_SECONDS` | No (default `300`) | OTP expiry window in seconds (`60` to `900`) |
| `OTP_RESEND_COOLDOWN_SECONDS` | No (default `60`) | Minimum wait between OTP resends in seconds |
| `OTP_MAX_ATTEMPTS` | No (default `5`) | Maximum incorrect OTP guesses per challenge |
| `OTP_MAX_RESENDS` | No (default `3`) | Maximum resends allowed per challenge |
| `DISPATCH_RADII_METERS` | No (default `1000,2000,5000,10000`) | Progressive geofenced L1 dispatch stages in meters |
| `DISPATCH_STAGE_TIMEOUTS_SECONDS` | No (default `60,90,120,180`) | Comma-separated stage timeouts matching `DISPATCH_RADII_METERS` length |
| `ALLOW_DEMO_LOGIN` | No | Disabled automatically when `NODE_ENV=production` unless explicitly set to `true` |

**Frontend (`frontend/.env`):**

| Variable | Required | Description |
|---|---|---|
| `PORT` | No (default `3000`) | Local dev server port (`3001` recommended when backend runs on `3000`) |
| `REACT_APP_API_URL` | Yes | Backend API base URL with no trailing slash (e.g., `http://127.0.0.1:3000`) |
| `REACT_APP_GOOGLE_CLIENT_ID` | Yes | Must match backend `GOOGLE_CLIENT_ID` |
| `REACT_APP_SUPABASE_URL` | Yes | Supabase project URL for Realtime subscriptions |
| `REACT_APP_SUPABASE_ANON_KEY` | Yes | Supabase publishable/anon key for Realtime subscriptions |

---

## Database and Migrations

Ordered SQL migrations live in `backend/supabase/migrations/`:

| Range | Coverage |
|---|---|
| `001` - `008` | Core case tables, storage buckets, responder routing, coordinator chat, analytics views, `pcrn_l3` role |
| `009` - `015` | Least-privilege RLS policies, notification preferences, human verification gate trigger, closure workflow, structured reports |
| `016` - `018` | Progressive PCRN L1 dispatch foundation, optional PostGIS spatial upgrade, worker lease/outbox runtime |
| `019` - `020` | Intelligent organization service matching/routing and NGO-controlled L3 professional management |
| `021` - `024` | Realtime publication and recursion-safe RLS hardening, emergency contacts hardening, atomic email OTP challenges |

Verify database schema and RLS health:

```bash
cd backend
npm run db:migrate:status
```

To populate sample data in a non-production environment:

```bash
cd backend
# Set SEED_DEMO_PASSWORD (12+ chars) in your environment before running
npm run seed
```

---

## Testing and Quality Checks

Run the full backend verification pipeline (`backend/`):

```bash
cd backend
npm run typecheck      # TypeScript compiler check
npm run lint           # Typecheck + CI boundary and secret scan (scripts/ci-checks.mjs)
npm run test:unit      # Vitest unit suite (17 files, 80 tests)
npm run build          # Production build to backend/dist/
```

Run the frontend unit suite and production build (`frontend/`):

```bash
cd frontend
node --test src/lib/__tests__/*.mjs   # 52 unit and contract integration tests
npm run build                         # Production CRACO build to frontend/build/
```

---

## Deployment (Vercel + Render)

### 1. Backend on Render (Web Service)

- **Root Directory:** `backend`
- **Runtime:** Node (20+)
- **Build Command:** `npm ci --include=dev && npm run build`
- **Start Command:** `npm start`
- **Health Check Path:** `/api/health`
- Configure all required backend environment variables with `NODE_ENV=production` and `CORS_ORIGIN=https://<your-vercel-domain>`. Omit `PORT` (Render injects it automatically).

### 2. Frontend on Vercel

- **Root Directory:** `frontend`
- **Framework Preset:** `Create React App`
- **Install Command:** `npm install` (uses `frontend/.npmrc`)
- **Build Command:** `npm run build`
- **Output Directory:** `build`
- SPA rewrites are preconfigured in `frontend/vercel.json`.
- Set `REACT_APP_API_URL` to your live `https://<your-render-service>.onrender.com` URL (no trailing slash), plus `REACT_APP_GOOGLE_CLIENT_ID`, `REACT_APP_SUPABASE_URL`, and `REACT_APP_SUPABASE_ANON_KEY`.

### 3. Google Cloud Console Origins

Add your deployed `https://<your-vercel-domain>` URL under **Authorized JavaScript origins** for your OAuth 2.0 Web Client ID so Google Sign-In works in production.

