# Zapier integration

Native Zapier Developer Platform app for [Lusor](https://lusor.ai). It lets a Zap start a phone task on a phone in your Lusor workspace and read the task result, using a workspace API key.

## Authentication

Connect with a Lusor workspace API key. Create one in the Lusor app under **Settings > API Keys**. The key is stored only in Zapier's Authentication configuration and sent as `X-Api-Key` to `https://api.lusor.ai`.

On connect, the app validates the key with `GET /v1/me` and reads the workspace name for the connection label from `GET /v1/workspaces/{workspaceId}`. A key is bound to one workspace, so every call sees only that workspace.

## Operations

| Action | Endpoint | Inputs | Output |
| --- | --- | --- | --- |
| Run Phone Task | `POST /v1/agent` | Task, Phone (optional), Request Key (optional), Maximum Credits (optional) | Task ID |
| Get Phone Task Result | `GET /v1/agent/{id}` | Task ID | Task ID, Status, Result, Error |

- **Run Phone Task** starts an AI agent task on a phone and returns its Task ID immediately. The Phone dropdown lists phones from `GET /v1/devices`. Leave Phone empty when the workspace has one phone; with several phones, choose the phone the task should use. Set **Maximum Credits** to cap how many credits the task may spend (sent as `maxCredits`; Lusor stops the run at the cap, credits back anything charged above it at settlement, and defaults to 10,000 when empty).
- **Get Phone Task Result** reads the task's `status` (`processing`, `awaiting_human`, `completed`, `failed`, `cancelled`), its `data` as the Result text, and its `error` when one exists. It does not return recording URLs or live view links.
- Tasks run asynchronously on the phone. Pair Run Phone Task with Delay by Zapier (or a later step) before reading a long task's result.

## Idempotency and retries

`POST /v1/agent` accepts an `Idempotency-Key` header (1 to 255 visible ASCII characters, scoped to the workspace and route). The API derives the task ID from that key:

- A replay with the same key and the same request returns the same task ID instead of starting another task.
- Two identical requests with different keys create two separate tasks.

Zapier does not expose a per-run identifier to action code. To make retries safe while keeping identical runs distinct:

- Map a stable per-workflow and per-step prefix plus the trigger event ID (for example `<workflow>-<step>-<event-id>`) to the optional **Request Key** input instead of a bare row ID. Because reusing the same key on the same phone returns the earlier task instead of starting a new one, prefixing by workflow and step keeps separate Zaps or steps from colliding while a Zapier retry or replay of the same step still returns the same task.
- Leave Request Key empty and the app generates a fresh key for every run, so two intentionally identical tasks each start their own task.
- Inside one run, the app retries a network failure, dropped response body, or server error once with the same key. If Lusor still has not confirmed the start, or returns HTTP 429 on that retry with a generated key, the app stops the step instead of letting Zapier automatically replay it, so a slow or ambiguous request cannot silently start a second task. When that happens with a generated key, check Lusor run history before running the task again, and map a Request Key for future runs so retries reuse the same key.

## Development

Requires Node.js 22 or newer.

```bash
npm install
npm test
npm run validate
```

- `npm test` runs the contract tests with a mocked HTTP layer. They cover request shapes, workspace API key headers, device dropdown choices, error messages, request key validation, and retry behavior.
- `npm run validate` runs the Zapier Platform schema and integration checks locally.
- `zapier-platform push` publishes a version to the Zapier Developer Platform account that owns the app. That needs a logged-in developer account and is separate from this repository. Never commit deploy keys or `.env` files.

The app source uses `zapier-platform-core` 19.4.0 and `zapier-platform-cli` 19.4.0.

## Test matrix before public review

1. Connect a workspace API key and confirm the workspace name appears as the connection label.
2. Build a Classic Zap with **Run Phone Task** on a test phone, turn it on, and confirm one successful run in Zap history that shows a Task ID.
3. Build a Classic Zap with **Get Phone Task Result** using that Task ID, turn it on, and confirm one successful run in Zap history that shows Status and Result.
4. Keep both Zaps enabled with their successful runs in history. Zapier review checks that every visible action has a live Zap with a successful run and that three users each have a live Zap.
5. Keep evidence minimal. Do not paste API keys, signed recording URLs, live view links, or full device and workspace identifiers into test notes or review replies.

## Scope

This first version exposes two actions and no triggers. It does not expose billing, credit purchase, account deletion, messaging, or site-specific data actions.
