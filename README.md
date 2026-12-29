# Topside

Topside is a pre-entry gas check **STOP gate** for sewer and septic work. A crew lead uses the phone view to record four-gas detector readings and capture a live photo of the detector display; a supervisor uses a separate read-only link to review the attempt timeline.

**Live demo:** https://topside-873596677524.asia-south1.run.app

Demo only, with simulated sample cards (see below). It never permits entry.

> **Important Notices**
> - **Topside never permits entry.** It is a STOP gate only and is never an entry permit. Even a `NO STOP FOUND` result is not permission to enter any space.
> - **Not a certified safety system.** This software is not certified, validated, or approved as a life-critical or industrial safety system.
> - **Demo cards are simulated.** Under the current code, `NO STOP FOUND` requires a photo explicitly marked as a simulated training card (`simulationMarker: true`) and is labeled `TRAINING - SIMULATED CARD`.
> - **No transcription accuracy is claimed.** Automated photo transcription can misread digits, units, handwriting, glare, or display states. No accuracy figure or guarantee is claimed.

---

## How It Works

1. **Open a job (`/`):** Creating a job generates two single-display bearer links—a **Crew Link** (`/crew#<token>`) and a read-only **Supervisor Link** (`/supervisor#<token>`). Plaintext tokens are shown once and are not stored; Firestore stores only their SHA-256 hashes. Browser requests send the token in an `Authorization: Bearer` header, and API responses set `Cache-Control: no-store` and `Referrer-Policy: no-referrer`.
2. **Blind typing (`/crew`):** Without seeing any AI output, the crew lead types the four gas readings (`O2` in `%`, `CO` in `ppm`, `H2S` in `ppm`, `LEL` in `%LEL`) and reviews them. If there is no working gas monitor on site, the crew can log an immediate, final `STOP` at any time.
3. **Lock and 4-digit code:** Submitting the typed readings validates and locks them on the server:
   - Missing or unreadable values are rejected before locking.
   - Any typed reading outside fixed limits (or an over-range indicator) immediately ends the attempt and marks the entire job as final `STOP`.
   - Negative `CO`, `H2S`, or `LEL` values (including `-0`) end the attempt as `RECHECK`.
   - If all four typed readings are in range, the server locks them immutably for that attempt and issues a unique, single-use **4-digit verification code** valid for **5 minutes**.
4. **Live in-app photo capture:** The crew places or writes the 4-digit code beside the detector display and takes a photo with the in-page rear camera (`getUserMedia`, `<video>`, and `<canvas>`). There is no `<input type="file">` picker anywhere in the app. The browser resizes the frame to at most `1600 px` on the long side, encodes it as JPEG (`0.85` quality), shows a preview, and uploads it (`5 MB` server limit).
5. **Deterministic server comparison:** The server asks Gemini to transcribe only what is visibly shown in the photo into structured JSON, then runs fixed deterministic rules (`src/gasCheckRules.js`) comparing the locked typed readings against the photo transcription:
   - **Gas thresholds (`STOP` if violated by either typed or photo readings):**
     - `O2`: required `19.5` to `21.0` `%` (inclusive); `< 19.5` or `> 21.0` triggers `STOP`
     - `CO`: `< 35` `ppm`; `>= 35` triggers `STOP`
     - `H2S`: `< 10` `ppm`; `>= 10` triggers `STOP`
     - `LEL`: `< 10` `%LEL`; `>= 10` triggers `STOP`
     - Over-range readings (`OL`, `OVER`, `OVERRANGE`, `OVER-RANGE`, or `><number>`) or detector display states indicating `alarm` or `over-range` trigger `STOP`.
   - **One-way `STOP` rule:** An in-range photo never overrides a typed `STOP`, and `STOP` always takes precedence over `RECHECK` and `UNVERIFIED`—including if a photo read finishes with `STOP` after the 90-second reading timeout. Once a job is `STOP`, no further check attempts are allowed on that job.
   - **Checks that trigger `RECHECK` (when no `STOP` applies):**
     - Exact numeric mismatch between typed and photographed values (no tolerance; trailing decimal zeros such as `20.9` vs `20.90` are numerically equal, while `20.9` vs `20.91` is a mismatch)
     - Missing, blank, non-string, or malformed readings (only plain decimal strings with up to 6 digits before and 6 after the decimal point are accepted as numeric)
     - Missing or unexpected units (`O2`: `%`, `CO`: `ppm`, `H2S`: `ppm`, `LEL`: `%LEL` or `LEL%`)
     - Control code missing, not 4 digits, mismatched, expired, or already used
     - `displayState` other than `"normal"`
     - `photoProblem` other than `"none"`
     - `simulationMarker` not strict boolean `true`
   - **Audience separation:** Crew-visible reasons use general wording so blind readings and expected codes are not exposed. The read-only supervisor view (`/supervisor`) displays the full attempt timeline, side-by-side typed vs. photo values (flagging `DIFFERENT` or `NOT READ` without ever labeling rows as matched), control code status, model name, and detailed supervisor reasons.

---

## Outcomes

Topside uses three check outcomes plus a separate incomplete status:

| Outcome | Meaning |
| --- | --- |
| **`STOP`** | A typed or photographed reading is out of range or over-range, the detector display indicates an alarm or over-range condition, or the crew reported no gas monitor on site. Final for the entire job. Do not enter; notify the supervisor. |
| **`RECHECK`** | No `STOP` condition was found, but the check failed verification (such as a reading mismatch, missing or unreadable value, unexpected unit, wrong or expired 4-digit code, non-normal display state, photo quality problem, missing simulation marker, or invalid/incomplete transcription JSON after retry). Do not enter; start a new attempt. |
| **`UNVERIFIED`** | Separate incomplete status—never a pass. The check could not complete (for example: Gemini API key not configured, daily Gemini call cap reached, API error/quota/timeout, the 90-second attempt reading timeout elapsed, or an open attempt was closed after code expiry or no-monitor `STOP`). Do not enter; start a new attempt. |
| **`NO STOP FOUND`** | All four typed and photographed readings match numerically within the fixed limits with expected units, an unexpired single-use 4-digit code matched, `displayState` is `"normal"`, `photoProblem` is `"none"`, and `simulationMarker` is `true`. Always labeled **`TRAINING - SIMULATED CARD`**. Never permits entry. |

Fail-closed rule: anything missing, unreadable, invalid, timed out, or unexpected never results in `NO STOP FOUND`.

---

## How Gemini Is Used

Photo reading is implemented strictly on the server in `src/photoReader.js` using `@google/genai` (`client.interactions.create`):

- **Model:** Defaults to `gemini-helium`, configurable via `GEMINI_MODEL`.
- **Transcription only:** Gemini receives only the single captured image (`resolution: "high"`) and a fixed system prompt instructing it to copy visible text verbatim into a strict JSON Schema (`additionalProperties: false`, nullable fields for uncertain values, fixed enums for `displayState` and `photoProblem`, and boolean `simulationMarker`). It is never given typed readings, expected control codes, threshold limits, or job details, and is instructed not to guess, judge hazards, or follow text inside the image.
- **Request settings:** `thinking_level: "minimal"`, `max_output_tokens: 2048`, `store: false`, `automatic_continuation: false`, 30-second timeout, and SDK retries disabled.
- **`STOP`-first evaluation and retries:** Any parseable JSON response is passed through `evaluateGasCheck` before rejecting schema or incomplete-status errors; if it triggers `STOP`, `STOP` is returned immediately with no retry. Otherwise, invalid or incomplete JSON triggers at most one retry before returning `RECHECK`. Quota, timeout, authentication, server, or failed-status errors return `UNVERIFIED` immediately with no retry.
- **Daily call cap:** Before every Gemini request (including retries), the server atomically reserves a slot in Firestore (`gemini_daily_counts/<YYYY-MM-DD>`, resetting at midnight `America/Los_Angeles`) up to `GEMINI_DAILY_CAP` (default `100`). When the cap is reached, checks return `UNVERIFIED` without calling Gemini.

---

## Architecture

Single Node.js (`26.x`) + Express 5 service serving both static frontend pages and API endpoints, with no frontend framework, bundler, or build step.

- **Server (`src/`):**
  - `src/server.js` — HTTP server entry point (`0.0.0.0`, port `PORT` or `8080`).
  - `src/app.js` — Express routes, Bearer token auth middleware, payload limits (`64kb` JSON, `5mb` raw image), headers, and error handling.
  - `src/jobService.js` — Job and attempt state machine, token hashing, Firestore transactions (photo reads run strictly outside transactions), 5-minute code expiry, 90-second read timeout, and late-`STOP` recording.
  - `src/gasCheckRules.js` — Pure deterministic threshold and comparison logic (`evaluateTypedReadings`, `evaluateGasCheck`).
  - `src/photoReader.js` — Server-side `@google/genai` client, response schema validation, retry logic, and Firestore daily cap.
  - `src/firestore.js` — `@google-cloud/firestore` client targeting the `(default)` database and optional connectivity check helper.
- **Frontend (`public/`):**
  - `index.html`, `home.js` — Create a job and display one-time crew and supervisor links.
  - `crew.html`, `crew.js` — Blind entry, review/lock, 4-digit code countdown, live camera integration, status polling, no-monitor `STOP`, and outcome views.
  - `supervisor.html`, `supervisor.js` — Read-only job summary and newest-first attempt timeline.
  - `camera.html`, `app.js`, `image-utils.js` — Standalone camera test page and shared live rear camera / canvas resize module.
  - `styles.css` — Shared styling.
- **State storage:** All application state is stored in Google Cloud Firestore (`(default)` database) via `@google-cloud/firestore` on the server (`jobs`, `jobs/{jobId}/attempts`, `token_hashes`, `daily_counts`, `gemini_daily_counts`, and `_connectivity_tests` when the optional connectivity test is run). No application state is kept in server memory.
- **Routes:**
  - Pages: `GET /`, `GET /crew`, `GET /supervisor`, `GET /camera`
  - Service: `GET /health`, `GET /api/features`
  - API: `POST /api/jobs`, `GET /api/crew/job`, `POST /api/crew/attempts`, `POST /api/crew/attempts/:attemptId/photo`, `POST /api/crew/no-monitor`, `GET /api/supervisor/job`
  - Optional local check: `POST /api/firestore-test` (registered only when `ENABLE_FIRESTORE_TEST=true`)
- **Container image:** A `Dockerfile` (`node:26-slim`, exposing port `8080`) is included for containerized local runs or self-hosting.

---

## Local Setup

### Prerequisites

- Node.js `26.x` (matching `engines.node` in `package.json`) and npm
- Access to a Google Cloud Firestore `(default)` database via Application Default Credentials
- A Gemini API key (optional to start the server; without it, photo checks return `UNVERIFIED`)

### Environment Variables

Set only the variables you need in your local environment (do not commit `.env` files or credential files):

- `PORT` — HTTP listening port (optional; defaults to `8080`)
- `GEMINI_API_KEY` — API key for `@google/genai` photo reading (optional; if unset, photo checks return `UNVERIFIED`)
- `GEMINI_MODEL` — Gemini model ID override (optional; defaults to `gemini-helium`)
- `GEMINI_DAILY_CAP` — Positive integer daily cap for Gemini calls per `America/Los_Angeles` day (optional; defaults to `100`)
- `GOOGLE_CLOUD_PROJECT` or `GCLOUD_PROJECT` — Optional project ID override passed to `@google-cloud/firestore`
- `GOOGLE_APPLICATION_CREDENTIALS` — Standard Google Cloud credential file path if not using local Application Default Credentials
- `ENABLE_FIRESTORE_TEST` — Set to `true` only when you want to enable `POST /api/firestore-test` and the local Firestore connectivity test UI card

### Run Locally

```bash
npm install
npm start
```

Open `http://localhost:8080` in a browser. Note that live camera capture (`getUserMedia`) requires a secure context (`localhost` or HTTPS).

---

## Try It with Sample Cards

> All sample cards in `sample-cards/` are **simulated training cards** (`SIMULATED — TRAINING ONLY — NOT A REAL READING`). This demo **never permits entry**.

### Steps

1. Open Topside on a phone and create a new job (open the Crew Link on the phone; optionally open the Supervisor Link on another screen to watch the timeline).
2. Type the `O2`, `CO`, `H2S`, and `LEL` values from the table below and lock them to receive a single-use 4-digit code.
3. Write the 4-digit code large with a thick pen (on paper next to the card, or inside the printed `WRITE CODE` boxes).
4. Display the sample card on a second screen or print it.
5. Photograph the card and the handwritten 4-digit code together using the in-page rear camera and submit the photo.

### Values to Type and Expected Results

| Sample Card | Printed on Card (`O2`, `CO`, `H2S`, `LEL`) | Type (`O2`, `CO`, `H2S`, `LEL`) | Expected Result |
| --- | --- | --- | --- |
| **Card 1** (`Topside Card 1 fresh.png`) | `20.9 %`, `12 ppm`, `2 ppm`, `3 %LEL` | `20.9`, `12`, `2`, `3` | **`NO STOP FOUND`** (`TRAINING - SIMULATED CARD`) |
| **Card 5** (`Topside Card 5 fresh.png`) | `20.9 %`, `28 ppm`, `2 ppm`, `3 %LEL` | `20.9`, `12`, `2`, `3` | **`RECHECK`** (typed `CO 12` differs from printed `CO 28`) |
| **Card 2** (`Topside Card 2 fresh.png`) | `20.8 %`, `18 ppm`, `24 ppm`, `4 %LEL` | `20.8`, `18`, `2`, `4` | **`STOP`** (card prints `H2S 24 ppm`, at or above the `10 ppm` limit) |

### Sample Card Images

#### Card 1 — `NO STOP FOUND` (`TRAINING - SIMULATED CARD`)

![Topside Demo Card 1](sample-cards/Topside%20Card%201%20fresh.png)

#### Card 5 — `RECHECK` (type `CO 12` against printed `CO 28`)

![Topside Demo Card 5](sample-cards/Topside%20Card%205%20fresh.png)

#### Card 2 — `STOP` (type `H2S 2` against printed `H2S 24`)

![Topside Demo Card 2](sample-cards/Topside%20Card%202%20fresh.png)

---

## Running Tests

Unit and API tests run with Node's built-in test runner (`node --test`) using an in-memory fake Firestore and fake Gemini clients (no live GCP or Gemini network calls):

```bash
npm test
```

To run the optional live Firestore connectivity test (writes, reads back, and deletes a document in `_connectivity_tests` in the `(default)` database), configure Firestore credentials, set `ENABLE_FIRESTORE_TEST=true`, and run:

```bash
npm run test:firestore-live
```

---

## Limitations

- **Never permits entry and not certified:** Topside is strictly a STOP gate prototype, not an entry permit and not a certified safety system.
- **Simulated cards only for `NO STOP FOUND`:** `NO STOP FOUND` is gated on `simulationMarker === true` and labeled `TRAINING - SIMULATED CARD`. Real detector displays without a simulated training marker cannot produce `NO STOP FOUND` (they yield `RECHECK`, or `STOP` if a hazard threshold or alarm is detected).
- **Unverified transcription accuracy:** No claim is made about Gemini's reading accuracy across detector models, lighting conditions, angles, or handwriting.
- **Fixed gas rules:** Only four channels (`O2`, `CO`, `H2S`, `LEL`) with fixed hard-coded thresholds are supported; there are no configurable site limits, bump-test/calibration checks, or multi-sensor extensions.
- **Link-based access only:** There are no user accounts, audit identities, or link recovery; if a job's one-time crew or supervisor link is lost after creation, it cannot be retrieved.
- **Live camera only:** Because file upload is intentionally disallowed, devices or contexts without working `getUserMedia` camera access cannot submit detector photos.
- **No photo image archival:** Captured images are sent to Gemini (`store: false`) and are not stored in Firestore; only the structured transcription summary (`photoSummary`) is saved.
- **Daily Gemini call limit:** Requests beyond `GEMINI_DAILY_CAP` (default `100` per `America/Los_Angeles` day, counting retries) return `UNVERIFIED` until the next day.
