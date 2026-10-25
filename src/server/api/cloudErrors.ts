/**
 * Errors a call to the RESTORA cloud can end in, mapped to HTTP answers by server/api/respond.ts.
 *
 * They live here, not in server/sync/cloudClient.ts, so every API (respond.ts is on each request path)
 * classifies them without loading the Cloud Sync client, which RESTORA Desktop does not serve
 * (lib/edition.ts). cloudClient.ts re-exports them: the sync code throws these very classes.
 */
export class CloudOfflineError extends Error {
  status = 503;
  constructor(message = "The cloud could not be reached") {
    super(message);
    this.name = "CloudOfflineError";
  }
}
export class CloudAuthError extends Error {
  status = 401;
  constructor(message = "The cloud session is no longer valid") {
    super(message);
    this.name = "CloudAuthError";
  }
}
/** The cloud answered, but is overloaded / restarting — retry later; this is not a healthy link. */
export class CloudUnavailableError extends Error {
  status = 503;
  retryAfterSeconds = 2;
  constructor(message = "The cloud is temporarily unavailable. Try again in a moment.") {
    super(message);
    this.name = "CloudUnavailableError";
  }
}
