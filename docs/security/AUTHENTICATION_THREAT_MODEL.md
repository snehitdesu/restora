# Authentication threat model (RC.6)

Companion to `AUTHENTICATION_SECURITY_AUDIT.md` (findings AUTH-01 … AUTH-08). Describes the trust boundaries of the
hybrid desktop + cloud deployment, the assets they protect, who attacks them, and which control answers each threat.

## 1. Assets

| Asset | Why it matters |
|---|---|
| Owner and Admin accounts | Control of the restaurant, staff, money settings and recovery |
| Session tokens, device credentials, reset links, recovery codes | Each is a bearer credential: holding it is being the user |
| Money operations (refunds, voids, discounts, drawer, purchase payments) | Direct financial loss |
| Customer and staff personal data | Privacy, legal exposure |
| Tenant boundary (organization, outlet) | One restaurant must never see another's data |
| Audit log | Evidence after an incident; must not be alterable or leak secrets |

## 2. Trust boundaries

```
 [Browser / desktop renderer]  --IPC (contextBridge)-->  [Desktop main process]
            |  HTTP + session cookie                               |  spawns, per-launch secrets
            v                                                      v
 [Local server 127.0.0.1:<port>] --Prisma--> [SQLite]     [Print agent] --Bearer agent token--> local server
            |  Cloud Sync (when enabled): Bearer device credential
            v
 [Hosted API (Next.js behind proxy)] --Prisma--> [PostgreSQL]
```

| # | Boundary | Who crosses it | Authentication | Authorization |
|---|---|---|---|---|
| B1 | Renderer → main (IPC) | App window, setup and mode windows | Sender webContents + frame URL checked per handler | Fixed handler set; no generic eval / fs bridge |
| B2 | Renderer → local server | Staff in the app window | Session cookie (httpOnly) | Route permission + service checks |
| B3 | Other local processes / web pages → local server | Anything on the machine; any web page via the browser | Same as B2; public routes need no session | **AUTH-05** (no Host allowlist) |
| B4 | Print agent → local server | Desktop main process | Per-launch token, constant-time compare | Print-queue actions only |
| B5 | Local server → SQLite | Server process | File permissions of the Windows user | n/a |
| B6 | Desktop → hosted API | Cloud Sync runner | Device credential (Bearer, 90 days) | **AUTH-01** (accepted beyond sync), **AUTH-02** (survives reset) |
| B7 | Browser → hosted API | Staff, owners, guests | Session cookie; guest QR uses table tokens + order keys | Route permission, outlet guard, services |
| B8 | Hosted API → PostgreSQL | Server | Database credentials in environment | Application-layer tenant scoping (no RLS) |

## 3. Attackers

| Attacker | Capability | Main threats |
|---|---|---|
| Remote anonymous | Sends any HTTP request to the hosted API | Credential stuffing, enumeration, recovery abuse, cross-tenant probing |
| Malicious web page | Runs JavaScript in the staff member's browser | CSRF against hosted or local server; DNS rebinding to 127.0.0.1 (AUTH-05) |
| Local process / malware | Runs as the Windows user on the desktop | Reads the keystore-protected device credential (AUTH-01/02); calls the local server |
| Thief of a desktop or phone | Holds a device with stored credentials | Replays the device credential (AUTH-01/02); unattended open session |
| Rogue staff member | Valid low-privilege account | Role escalation, money operations above their role, other outlets' data |
| Other restaurant's user | Valid account in another organization | IDOR / cross-tenant access |
| Database snapshot thief | Copy of SQLite or PostgreSQL | Session or reset-token replay, password cracking |

## 4. Threats and controls

| Threat | Existing control | Gap / finding |
|---|---|---|
| Brute force / credential stuffing on sign-in | Per-IP and per-e-mail limits; dummy hash for unknown users | Hosted store in memory by default (**AUTH-03**); failures not audited (**AUTH-04**) |
| Account enumeration | Generic sign-in and reset responses; constant-time compare | Disabled account distinguishable after a correct password (**AUTH-08**) |
| Session theft by XSS | httpOnly cookie; CSP and security headers | none found |
| Session fixation | New token at every sign-in; pre-set cookie revoked | none |
| Stale session after compromise | Revocation on reset, change, recovery, deactivation; idle + absolute expiry | Device credentials not revoked (**AUTH-02**) |
| Database snapshot | Session, reset, recovery tokens stored as SHA-256; passwords bcrypt | bcrypt cost 10 (**AUTH-06**) |
| Reset / recovery abuse | Hashed single-use expiring tokens; verified address only; rate limits; signed assisted recovery | E-mail delivery depends on the provider (external) |
| CSRF | Origin check on every non-GET API request; SameSite=lax | Requests without Origin pass (**AUTH-07**) |
| DNS rebinding to the desktop | Loopback binding; cookies scoped to 127.0.0.1 | No Host allowlist (**AUTH-05**) |
| Privilege escalation | Role ranks in `assertCanGrant`; context rebuilt from DB per request; step-up for sensitive actions | none found |
| Cross-tenant / cross-outlet access | Router outlet guard; service checks; static and runtime tenant tests | Application-layer only (no RLS): every new query must keep scoping |
| Over-broad machine credential | Device credential narrowed to one outlet; refused for step-up routes | Accepted on all other routes (**AUTH-01**) |
| IPC abuse from injected content | Sender and frame URL checks; preload exposes a fixed API | none found |
| Secrets in logs | Sign-in failure logs carry no e-mail or password; tokens never logged | To be verified by a log scan test when AUTH-04 adds rows |

## 5. Offline

The desktop authenticates entirely against its local SQLite: password, PIN, step-up and recovery codes work without a
network. There is no fallback that skips checks offline. A role change or deactivation made in the cloud reaches a
linked desktop only with the next sync; a cloud-side password reset does not touch local desktop accounts (they are
separate identities unless Cloud Mode is used).

## 6. External dependencies

- **E-mail provider (Resend)** for reset links and security notices; without it, owners rely on recovery codes or
  support-assisted recovery.
- **OS keystore (Electron safeStorage)** for the device credential; protection equals the Windows user account's.
- **Proxy configuration** (`TRUSTED_PROXY_HOPS`) for correct client IPs behind the hosted proxy.
- **`AUTH_SECRET`** and provider keys: secret management is outside the application.
