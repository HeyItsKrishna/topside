\# AGENTS.md — Topside Project Rules



Save this file as `AGENTS.md` at the repository root. These rules apply to every task in this repository.



\## 1. Product Purpose \& Safety Invariants (Non-Negotiable)



Topside is a STOP gate for pre-entry gas checks before sewer or septic work.

\- A crew lead uses Topside on a phone; a supervisor uses it on a laptop.

\- Blind-entry workflow: the crew lead types their gas readings without seeing the AI's reading, then photographs the gas detector. Gemini reads the photo, and fixed deterministic rules in server code compare the two.

\- \*\*Never permit entry.\*\* Topside is a STOP gate only, never an entry permit.

\- \*\*Never use the word "safe"\*\* anywhere in the UI, API responses, error messages, headings, labels, or user-facing documentation.

\- \*\*Allowed check outcomes:\*\* `STOP`, `RECHECK`, `NO STOP FOUND`.

\- \*\*Separate incomplete status:\*\* `UNVERIFIED` means the check could not finish. It is never a pass.

\- \*\*Fail-closed rule:\*\* Anything missing, unreadable, invalid, timed out, or unexpected must \*\*never\*\* result in `NO STOP FOUND`.

\- \*\*Demo/training data:\*\* Demo materials use printed cards marked `"SIMULATED - TRAINING ONLY"`.



\## 2. Fixed Technical Architecture



\- \*\*Language \& runtime:\*\* Plain JavaScript on Node.js. Use a current Node LTS version and pin it in `package.json` (`engines.node`) and the container image.

\- \*\*Single service:\*\* One Node.js + Express service serves both HTML/CSS/JS pages and API endpoints.

\- \*\*Frontend:\*\* Plain HTML, CSS, and vanilla JavaScript. No frontend framework, no bundler, and no frontend build step.

\- \*\*Testing:\*\* Use Node's built-in test runner (`node --test`).

\- \*\*Camera capture rule:\*\* Strictly live in-page camera using `getUserMedia` (rear camera), `<video>`, and `<canvas>`. Never include `<input type="file">` anywhere in the app. If camera permission is denied or no camera is found, show a clear message and a retry button—never a file picker.

\- \*\*Hosting:\*\* Google Cloud Run in `asia-south1`, public access (unauthenticated), maximum `2` instances, `120`-second request timeout.

\- \*\*Database:\*\* Google Cloud Firestore, `(default)` database, Standard edition, Native mode, region `asia-south1`.

&#x20; - Access Firestore \*\*only\*\* from the server using `@google-cloud/firestore`.

&#x20; - All application state lives in Firestore; keep no application state in server memory.

&#x20; - Never use the Firebase SDK.

&#x20; - Never create, delete, or change a Firestore database without explicit user approval (database region cannot be changed later). If a `(default)` database already exists in a region other than `asia-south1`, stop immediately and inform the user.

\- \*\*Gemini (Task 4 and later only):\*\*

&#x20; - Call Gemini \*\*only\*\* from the server using `@google/genai` and an API key.

&#x20; - Lock the default model ID to `gemini-helium`, read from the server environment variable `GEMINI\_MODEL` (defaulting to `gemini-helium`). `gemini-helium` is a real, current model ID—do not replace it with another model.

&#x20; - Verify exact `@google/genai` call parameters against current official Google documentation when implementing Gemini.

&#x20; - Never use Vertex AI and never use the Firebase SDK.

\- \*\*Secrets \& security:\*\*

&#x20; - API keys and secrets must \*\*never\*\* appear in browser code, HTML/JS responses, the Git repository (including `.env` or history), or application/build logs.

&#x20; - Keep `.gitignore` strict so `.env`, `node\_modules`, and credential files are never committed.



\## 3. Required Antigravity Workflow



1\. \*\*Plan first and wait:\*\* Before creating/editing files or running commands, present a concise plan and the exact list of files to create or modify, then stop and wait for user approval.

2\. \*\*One task at a time:\*\* Build only what the current task requests. Add no extra features, no speculative abstractions, and no future-task scaffolding.

3\. \*\*Ask if unclear:\*\* If anything is ambiguous, missing, or unexpected, stop and ask the user instead of guessing.

4\. \*\*Approve every command:\*\* Ask for explicit user approval before running any terminal command, Git command, GCP command, or deployment command.

5\. \*\*Check current Google docs:\*\* Before proposing `gcloud`, Cloud Run, Firestore, `@google-cloud/firestore`, or `@google/genai` commands or parameters, verify them against current official Google documentation.

6\. \*\*Honest verification \& handoff:\*\* At the end of every task:

&#x20;  - Summarize what was built and list changed files.

&#x20;  - Show the real, unedited terminal output from tests that were actually executed. Never report, infer, or fabricate a test that was not run.

&#x20;  - Give clear step-by-step instructions for how the user should manually test the result.

&#x20;  - Stop and wait for the user's go-ahead before starting anything else.

