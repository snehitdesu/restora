/**
 * Phase 5B — production environment validation.
 *
 * validateProductionEnv fails fast when required production configuration is
 * missing or unsafe, is a no-op for development/test, and NEVER echoes a secret
 * value in its error.
 */
import { describe, it, expect } from "vitest";
import { validateProductionEnv, EnvValidationError, DEV_AUTH_SECRET_PLACEHOLDER } from "@/server/config/env";

const GOOD_SECRET = "a-sufficiently-long-production-secret-value-0123456789";
const prod = (over: Record<string, string | undefined> = {}): NodeJS.ProcessEnv => ({
  NODE_ENV: "production",
  DATABASE_URL: "file:./prod.db",
  AUTH_SECRET: GOOD_SECRET,
  ...over,
});

describe("production environment validation", () => {
  it("passes for a valid production configuration", () => {
    expect(() => validateProductionEnv(prod())).not.toThrow();
  });

  it("fails when DATABASE_URL is missing", () => {
    expect(() => validateProductionEnv(prod({ DATABASE_URL: undefined }))).toThrow(EnvValidationError);
    expect(() => validateProductionEnv(prod({ DATABASE_URL: "" }))).toThrow(/DATABASE_URL/);
  });

  it("fails when AUTH_SECRET is missing", () => {
    expect(() => validateProductionEnv(prod({ AUTH_SECRET: undefined }))).toThrow(/AUTH_SECRET is required/);
  });

  it("fails when AUTH_SECRET uses the insecure dev placeholder", () => {
    expect(() => validateProductionEnv(prod({ AUTH_SECRET: DEV_AUTH_SECRET_PLACEHOLDER }))).toThrow(/AUTH_SECRET must not use the development placeholder/);
  });

  it("fails when AUTH_SECRET is too short", () => {
    expect(() => validateProductionEnv(prod({ AUTH_SECRET: "tooshort" }))).toThrow(/at least 32 characters/);
  });

  it("fails when rate limiting is disabled in production", () => {
    expect(() => validateProductionEnv(prod({ RATE_LIMIT_DISABLED: "true" }))).toThrow(/RATE_LIMIT_DISABLED/);
  });

  it("fails when SESSION_TTL_SECONDS is not a positive integer", () => {
    expect(() => validateProductionEnv(prod({ SESSION_TTL_SECONDS: "0" }))).toThrow(/SESSION_TTL_SECONDS/);
    expect(() => validateProductionEnv(prod({ SESSION_TTL_SECONDS: "-1" }))).toThrow(/SESSION_TTL_SECONDS/);
    expect(() => validateProductionEnv(prod({ SESSION_TTL_SECONDS: "abc" }))).toThrow(/SESSION_TTL_SECONDS/);
  });

  it("fails when a shutdown timing is not a whole number of milliseconds in range", () => {
    for (const name of ["SHUTDOWN_DELAY_MS", "SHUTDOWN_REFUSE_GRACE_MS"]) {
      expect(() => validateProductionEnv(prod({ [name]: "-1" }))).toThrow(new RegExp(name));
      expect(() => validateProductionEnv(prod({ [name]: "soon" }))).toThrow(new RegExp(name));
      expect(() => validateProductionEnv(prod({ [name]: "0" }))).not.toThrow();
    }
    expect(() => validateProductionEnv(prod({ SHUTDOWN_REFUSE_GRACE_MS: "600000" }))).toThrow(/SHUTDOWN_REFUSE_GRACE_MS/);
  });

  it("is a no-op in development and test, even with unsafe values", () => {
    expect(() => validateProductionEnv({ NODE_ENV: "development", AUTH_SECRET: DEV_AUTH_SECRET_PLACEHOLDER })).not.toThrow();
    expect(() => validateProductionEnv({ NODE_ENV: "test" })).not.toThrow();
    expect(() => validateProductionEnv({} as NodeJS.ProcessEnv)).not.toThrow();
  });

  it("never leaks the secret value in the error", () => {
    let message = "";
    try {
      validateProductionEnv(prod({ AUTH_SECRET: DEV_AUTH_SECRET_PLACEHOLDER }));
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).not.toContain(DEV_AUTH_SECRET_PLACEHOLDER);
  });

  it("reports every problem at once", () => {
    try {
      validateProductionEnv(prod({ DATABASE_URL: "", AUTH_SECRET: "", RATE_LIMIT_DISABLED: "true" }));
      throw new Error("expected validation to fail");
    } catch (e) {
      const message = (e as Error).message;
      expect(message).toContain("DATABASE_URL");
      expect(message).toContain("AUTH_SECRET");
      expect(message).toContain("RATE_LIMIT_DISABLED");
    }
  });
});

describe("staging / production database isolation on hosted deployments", () => {
  const vercel = (vercelEnv: string, over: Record<string, string | undefined> = {}) =>
    prod({ VERCEL: "1", VERCEL_ENV: vercelEnv, CRON_SECRET: "a-strong-cron-secret-0123456789abcdef", ...over });
  const errorOf = (env: NodeJS.ProcessEnv) => {
    try {
      validateProductionEnv(env);
      return "";
    } catch (e) {
      return (e as Error).message;
    }
  };
  const PROD_URL = "postgresql://app@ep-prod-123.ap-southeast-1.aws.neon.tech/restora";
  const STAGING_URL = "postgresql://app@ep-staging-456.ap-southeast-1.aws.neon.tech/restora";

  it("a hosted deployment must declare its database environment", () => {
    expect(errorOf(vercel("preview", { DATABASE_URL: STAGING_URL }))).toMatch(/RESTORA_DATABASE_ENVIRONMENT is required/);
    expect(errorOf(vercel("production", { DATABASE_URL: PROD_URL }))).toMatch(/RESTORA_DATABASE_ENVIRONMENT is required/);
  });

  it("the declaration must match the deployment (records assigned to the wrong environment)", () => {
    expect(errorOf(vercel("preview", { DATABASE_URL: STAGING_URL, RESTORA_DATABASE_ENVIRONMENT: "production" }))).toMatch(/expected "staging"/);
    expect(errorOf(vercel("production", { DATABASE_URL: PROD_URL, RESTORA_DATABASE_ENVIRONMENT: "staging" }))).toMatch(/expected "production"/);
  });

  it("a wrong declaration is reported without echoing its value (a connection string pasted there never reaches the logs)", () => {
    const msg = errorOf(vercel("preview", { DATABASE_URL: STAGING_URL, RESTORA_DATABASE_ENVIRONMENT: "postgresql://app:s3cret-pw@ep-prod-123.ap-southeast-1.aws.neon.tech/restora" }));
    expect(msg).toMatch(/RESTORA_DATABASE_ENVIRONMENT .*expected "staging"/);
    expect(msg).not.toContain("s3cret-pw");
  });

  it("staging refuses to start on the production database host, whatever it declares", () => {
    const msg = errorOf(vercel("preview", { DATABASE_URL: PROD_URL, RESTORA_DATABASE_ENVIRONMENT: "staging", PRODUCTION_DATABASE_HOST: "ep-prod-123.ap-southeast-1.aws.neon.tech" }));
    expect(msg).toMatch(/Preview \(staging\) deployment: staging must use its own database/);
    expect(msg).not.toContain("ep-prod-123"); // names variables, never values
  });

  it("production must be on the production host when the label is set", () => {
    expect(errorOf(vercel("production", { DATABASE_URL: STAGING_URL, RESTORA_DATABASE_ENVIRONMENT: "production", PRODUCTION_DATABASE_HOST: "ep-prod-123.ap-southeast-1.aws.neon.tech" }))).toMatch(/does not point at PRODUCTION_DATABASE_HOST/);
  });

  it("correct assignments start; the desktop app (no VERCEL) is unaffected", () => {
    expect(errorOf(vercel("preview", { DATABASE_URL: STAGING_URL, RESTORA_DATABASE_ENVIRONMENT: "staging", PRODUCTION_DATABASE_HOST: "ep-prod-123.ap-southeast-1.aws.neon.tech" }))).not.toMatch(/DATABASE/);
    expect(errorOf(vercel("production", { DATABASE_URL: PROD_URL, RESTORA_DATABASE_ENVIRONMENT: "production", PRODUCTION_DATABASE_HOST: "ep-prod-123.ap-southeast-1.aws.neon.tech" }))).not.toMatch(/DATABASE/);
    expect(errorOf(prod({ DATABASE_URL: "file:./aharos.db" }))).not.toMatch(/RESTORA_DATABASE_ENVIRONMENT|PRODUCTION_DATABASE_HOST/);
  });
});

describe("staging / production database isolation on Railway", () => {
  const railway = (name: string, over: Record<string, string | undefined> = {}) => prod({ RAILWAY_ENVIRONMENT_NAME: name, ...over });
  const errorOf = (env: NodeJS.ProcessEnv) => {
    try {
      validateProductionEnv(env);
      return "";
    } catch (e) {
      return (e as Error).message;
    }
  };
  const STAGING_URL = "postgresql://app@restora-staging-db.railway.internal:5432/railway";
  const PROD_HOST = "ep-prod-123.ap-southeast-1.aws.neon.tech";

  it("every Railway environment must declare its database environment; only \"production\" is production", () => {
    expect(errorOf(railway("staging", { DATABASE_URL: STAGING_URL }))).toMatch(/RESTORA_DATABASE_ENVIRONMENT is required on a hosted deployment \(expected "staging" for Railway staging\)/);
    expect(errorOf(railway("pr-42", { DATABASE_URL: STAGING_URL }))).toMatch(/expected "staging"/);
    expect(errorOf(railway("production", { DATABASE_URL: `postgresql://app@${PROD_HOST}/restora` }))).toMatch(/expected "production" for Railway production/);
  });

  it("a staging environment that declares production (or the reverse) refuses to start", () => {
    expect(errorOf(railway("staging", { DATABASE_URL: STAGING_URL, RESTORA_DATABASE_ENVIRONMENT: "production" }))).toMatch(/does not match this Railway staging deployment \(expected "staging"\)/);
    expect(errorOf(railway("production", { DATABASE_URL: STAGING_URL, RESTORA_DATABASE_ENVIRONMENT: "staging" }))).toMatch(/does not match this Railway production deployment/);
  });

  it("Railway staging refuses the production database host without naming it", () => {
    const msg = errorOf(railway("staging", { DATABASE_URL: `postgresql://app@${PROD_HOST}/restora`, RESTORA_DATABASE_ENVIRONMENT: "staging", PRODUCTION_DATABASE_HOST: PROD_HOST }));
    expect(msg).toMatch(/PRODUCTION_DATABASE_HOST on a Railway non-production \(staging\) deployment/);
    expect(msg).not.toContain("ep-prod-123");
  });

  it("mock and test-bank adapters are refused on Railway production, allowed (opt-in) on Railway staging", () => {
    const prodEnv = { DATABASE_URL: `postgresql://app@${PROD_HOST}/restora`, RESTORA_DATABASE_ENVIRONMENT: "production", ALLOW_MOCK_PROVIDERS: "true", PAYMENT_PROVIDER: "mock" };
    const msg = errorOf(railway("production", prodEnv));
    expect(msg).toMatch(/ALLOW_MOCK_PROVIDERS must not be true on a Railway production deployment/);
    expect(msg).toMatch(/PAYMENT_PROVIDER=mock is a test adapter and is refused on a Railway production deployment/);
    expect(errorOf(railway("staging", { ...prodEnv, DATABASE_URL: STAGING_URL, RESTORA_DATABASE_ENVIRONMENT: "staging", RATE_LIMIT_STORE: "memory" }))).toBe("");
  });

  it("a correctly assigned Railway staging deployment starts", () => {
    expect(errorOf(railway("staging", { DATABASE_URL: STAGING_URL, RESTORA_DATABASE_ENVIRONMENT: "staging", PRODUCTION_DATABASE_HOST: PROD_HOST, RATE_LIMIT_STORE: "database" }))).toBe("");
  });
});

// AUTH-03: hosted production shares its rate limits through the database; staging says which store it uses.
describe("rate-limit store on hosted deployments (AUTH-03)", () => {
  const errorOf = (env: NodeJS.ProcessEnv) => {
    try {
      validateProductionEnv(env);
      return "";
    } catch (e) {
      return (e as Error).message;
    }
  };
  const CRON = "a-strong-cron-secret-0123456789abcdef";
  const PG = "postgresql://app@db.example.internal:5432/restora";
  const vercelProd = (over: Record<string, string | undefined> = {}) => prod({ VERCEL: "1", VERCEL_ENV: "production", CRON_SECRET: CRON, DATABASE_URL: PG, RESTORA_DATABASE_ENVIRONMENT: "production", ...over });
  const vercelPreview = (over: Record<string, string | undefined> = {}) => prod({ VERCEL: "1", VERCEL_ENV: "preview", CRON_SECRET: CRON, DATABASE_URL: PG, RESTORA_DATABASE_ENVIRONMENT: "staging", ...over });
  const railway = (name: string, over: Record<string, string | undefined> = {}) => prod({ RAILWAY_ENVIRONMENT_NAME: name, DATABASE_URL: PG, RESTORA_DATABASE_ENVIRONMENT: name === "production" ? "production" : "staging", ...over });

  it("Vercel production and Railway production start with RATE_LIMIT_STORE=database (any case / spacing)", () => {
    expect(errorOf(vercelProd({ RATE_LIMIT_STORE: "database" }))).toBe("");
    expect(errorOf(railway("production", { RATE_LIMIT_STORE: " Database " }))).toBe("");
  });

  it("hosted production refuses to start without RATE_LIMIT_STORE", () => {
    for (const env of [vercelProd(), vercelProd({ RATE_LIMIT_STORE: "" }), vercelProd({ RATE_LIMIT_STORE: "   " })]) {
      expect(errorOf(env)).toMatch(/RATE_LIMIT_STORE must be "database" on a Vercel production deployment/);
    }
    expect(errorOf(railway("production"))).toMatch(/RATE_LIMIT_STORE must be "database" on a Railway production deployment/);
  });

  it("hosted production refuses RATE_LIMIT_STORE=memory", () => {
    expect(errorOf(vercelProd({ RATE_LIMIT_STORE: "memory" }))).toMatch(/RATE_LIMIT_STORE must be "database" on a Vercel production deployment/);
    expect(errorOf(railway("production", { RATE_LIMIT_STORE: "Memory" }))).toMatch(/RATE_LIMIT_STORE must be "database" on a Railway production deployment/);
  });

  it("unsupported store names stay refused everywhere", () => {
    for (const env of [vercelProd({ RATE_LIMIT_STORE: "redis" }), vercelPreview({ RATE_LIMIT_STORE: "redis" }), railway("staging", { RATE_LIMIT_STORE: "redis" }), prod({ RATE_LIMIT_STORE: "redis" })]) {
      expect(errorOf(env)).toMatch(/RATE_LIMIT_STORE must be "memory" \(one instance\) or "database"/);
    }
  });

  it("hosted staging (Vercel Preview, any non-production Railway environment) must choose a store explicitly; either is accepted", () => {
    expect(errorOf(vercelPreview())).toMatch(/RATE_LIMIT_STORE must be set explicitly on a Vercel preview deployment/);
    expect(errorOf(railway("staging"))).toMatch(/RATE_LIMIT_STORE must be set explicitly on a Railway staging deployment/);
    expect(errorOf(railway("pr-42"))).toMatch(/RATE_LIMIT_STORE must be set explicitly on a Railway staging deployment/);
    for (const store of ["database", "memory"]) {
      expect(errorOf(vercelPreview({ RATE_LIMIT_STORE: store }))).toBe("");
      expect(errorOf(railway("staging", { RATE_LIMIT_STORE: store }))).toBe("");
    }
  });

  // AUTH-03 (re-qualification 2026-11-16): Antideploy and self-hosted servers set no platform variable, so
  // hostedDeployment() is null there. A PostgreSQL production server is still a server that can run several
  // instances or restart under load: it must share its limits, whatever platform hosts it.
  it("a PostgreSQL production server without platform variables (Antideploy, self-hosted) must use the shared store", () => {
    for (const env of [prod({ DATABASE_URL: PG }), prod({ DATABASE_URL: PG, RATE_LIMIT_STORE: "memory" }), prod({ DATABASE_URL: "postgres://app@db.example.internal/restora", RATE_LIMIT_STORE: " " })]) {
      expect(errorOf(env)).toMatch(/RATE_LIMIT_STORE must be "database" on a PostgreSQL production server deployment/);
    }
    // Phase 2 WS-A3: such a server must also declare its environment (tests below); declared here so that only the
    // store is under test.
    const declared = { RESTORA_DEPLOYMENT_ENVIRONMENT: "production", RESTORA_DATABASE_ENVIRONMENT: "production", PRODUCTION_DATABASE_HOST: "db.example.internal" };
    expect(errorOf(prod({ DATABASE_URL: PG, RATE_LIMIT_STORE: "database", ...declared }))).toBe("");
    expect(errorOf(prod({ DATABASE_URL: ` ${PG.toUpperCase()}`, RATE_LIMIT_STORE: "Database", ...declared }))).toBe("");
  });

  it("local production-mode runs and the desktop app are not hosted: the store stays optional", () => {
    expect(errorOf(prod())).toBe(""); // SQLite, no platform variables
    expect(errorOf(prod({ RATE_LIMIT_STORE: "memory" }))).toBe(""); // SQLite: one process by construction
    expect(errorOf(prod({ AHAROS_DESKTOP: "1", RATE_LIMIT_STORE: "memory" }))).toBe("");
    expect(errorOf(prod({ AHAROS_DESKTOP: "1", DATABASE_URL: PG, RATE_LIMIT_STORE: "memory" }))).toBe(""); // the desktop app is never a shared server
    expect(errorOf(prod({ VERCEL: "1", VERCEL_ENV: "development", CRON_SECRET: CRON }))).toBe(""); // `vercel dev` is not hosted
    expect(() => validateProductionEnv({ NODE_ENV: "development", VERCEL: "1", VERCEL_ENV: "production" })).not.toThrow(); // dev / test stay permissive
  });

  it("database isolation is still reported alongside the store problem", () => {
    const msg = errorOf(vercelProd({ RESTORA_DATABASE_ENVIRONMENT: "staging", RATE_LIMIT_STORE: "memory" }));
    expect(msg).toMatch(/RESTORA_DATABASE_ENVIRONMENT does not match/);
    expect(msg).toMatch(/RATE_LIMIT_STORE must be "database"/);
  });
});

// Phase 2 WS-A3: a PostgreSQL production server with no hosting-platform variable (Antideploy, self-hosted) is
// classified only by explicit declaration. Unknown is refused, never treated as development.
describe("PostgreSQL production server without a platform variable: explicit, fail-closed environment (WS-A3)", () => {
  const errorOf = (env: NodeJS.ProcessEnv) => {
    try {
      validateProductionEnv(env);
      return "";
    } catch (e) {
      return (e as Error).message;
    }
  };
  const PROD_HOST = "ep-prod-123.ap-southeast-1.aws.neon.tech";
  const PROD_URL = `postgresql://app:s3cret-pw@${PROD_HOST}/restora`;
  const PROD_POOLED_URL = "postgresql://app:s3cret-pw@ep-prod-123-pooler.ap-southeast-1.aws.neon.tech/restora";
  const STAGING_URL = "postgresql://app:s3cret-pw@ep-staging-456.ap-southeast-1.aws.neon.tech/restora";
  const server = (over: Record<string, string | undefined> = {}) =>
    prod({ DATABASE_URL: PROD_URL, RATE_LIMIT_STORE: "database", RESTORA_DEPLOYMENT_ENVIRONMENT: "production", RESTORA_DATABASE_ENVIRONMENT: "production", PRODUCTION_DATABASE_HOST: PROD_HOST, ...over });
  const staging = (over: Record<string, string | undefined> = {}) =>
    server({ DATABASE_URL: STAGING_URL, RESTORA_DEPLOYMENT_ENVIRONMENT: "staging", RESTORA_DATABASE_ENVIRONMENT: "staging", ...over });

  it("starts when production is declared consistently, and when staging is declared consistently", () => {
    expect(errorOf(server())).toBe("");
    expect(errorOf(server({ DATABASE_URL: PROD_POOLED_URL }))).toBe(""); // Neon pooled endpoint of the same database
    expect(errorOf(staging())).toBe("");
    expect(errorOf(server({ RESTORA_DEPLOYMENT_ENVIRONMENT: " Production ", RESTORA_DATABASE_ENVIRONMENT: "PRODUCTION" }))).toBe("");
  });

  it("refuses to start when the server's environment is not declared (unknown is never development)", () => {
    for (const v of [undefined, "", "   "]) {
      expect(errorOf(server({ RESTORA_DEPLOYMENT_ENVIRONMENT: v }))).toMatch(/RESTORA_DEPLOYMENT_ENVIRONMENT is required on a PostgreSQL production server with no hosting-platform variable/);
    }
  });

  it("refuses any value other than production / staging, without echoing it", () => {
    for (const v of ["development", "dev", "test", "prod", "local", PROD_URL]) {
      const msg = errorOf(server({ RESTORA_DEPLOYMENT_ENVIRONMENT: v }));
      expect(msg).toMatch(/RESTORA_DEPLOYMENT_ENVIRONMENT must be "production" or "staging"/);
      expect(msg).not.toContain("s3cret-pw");
      if (v !== "prod" && v !== "test") expect(msg).not.toContain(v); // "prod"/"test" occur inside fixed words of other messages
    }
  });

  it("refuses when the database is not declared, or is declared for the other environment", () => {
    expect(errorOf(server({ RESTORA_DATABASE_ENVIRONMENT: undefined }))).toMatch(/RESTORA_DATABASE_ENVIRONMENT is required on a PostgreSQL production server \(expected "production"/);
    expect(errorOf(server({ RESTORA_DATABASE_ENVIRONMENT: "staging" }))).toMatch(/RESTORA_DATABASE_ENVIRONMENT does not match this declared production server deployment \(expected "production"\)/);
    expect(errorOf(staging({ RESTORA_DATABASE_ENVIRONMENT: "production" }))).toMatch(/RESTORA_DATABASE_ENVIRONMENT does not match this declared staging server deployment \(expected "staging"\)/);
  });

  it("requires PRODUCTION_DATABASE_HOST, the only check against the URL itself", () => {
    expect(errorOf(server({ PRODUCTION_DATABASE_HOST: undefined }))).toMatch(/PRODUCTION_DATABASE_HOST is required on a PostgreSQL production server/);
    expect(errorOf(staging({ PRODUCTION_DATABASE_HOST: " " }))).toMatch(/PRODUCTION_DATABASE_HOST is required/);
  });

  it("a declared staging server refuses the production database, also through its pooled endpoint or DIRECT_DATABASE_URL", () => {
    expect(errorOf(staging({ DATABASE_URL: PROD_URL }))).toMatch(/DATABASE_URL points at PRODUCTION_DATABASE_HOST on a declared staging server deployment/);
    expect(errorOf(staging({ DATABASE_URL: PROD_POOLED_URL }))).toMatch(/DATABASE_URL points at PRODUCTION_DATABASE_HOST/);
    expect(errorOf(staging({ DIRECT_DATABASE_URL: PROD_URL }))).toMatch(/DIRECT_DATABASE_URL points at PRODUCTION_DATABASE_HOST .*must never migrate the production database/);
  });

  it("a declared production server refuses a database that is not the production host", () => {
    expect(errorOf(server({ DATABASE_URL: STAGING_URL }))).toMatch(/DATABASE_URL does not point at PRODUCTION_DATABASE_HOST/);
    expect(errorOf(server({ DIRECT_DATABASE_URL: STAGING_URL }))).toMatch(/DIRECT_DATABASE_URL does not point at PRODUCTION_DATABASE_HOST/);
  });

  it("an explicit declaration that contradicts the platform is refused", () => {
    const railwayStaging = prod({ RAILWAY_ENVIRONMENT_NAME: "staging", DATABASE_URL: STAGING_URL, RESTORA_DATABASE_ENVIRONMENT: "staging", RATE_LIMIT_STORE: "database" });
    expect(errorOf(railwayStaging)).toBe(""); // unchanged: the platform states the environment
    expect(errorOf({ ...railwayStaging, RESTORA_DEPLOYMENT_ENVIRONMENT: "staging" })).toBe("");
    expect(errorOf({ ...railwayStaging, RESTORA_DEPLOYMENT_ENVIRONMENT: "production" })).toMatch(/RESTORA_DEPLOYMENT_ENVIRONMENT does not match this Railway staging deployment \(expected "staging"\)/);
  });

  it("every problem is reported at once, and no message contains a URL or password", () => {
    const msg = errorOf(server({ RESTORA_DEPLOYMENT_ENVIRONMENT: undefined, PRODUCTION_DATABASE_HOST: undefined, RATE_LIMIT_STORE: "memory" }));
    expect(msg).toMatch(/RESTORA_DEPLOYMENT_ENVIRONMENT is required/);
    expect(msg).toMatch(/RATE_LIMIT_STORE must be "database"/);
    expect(msg).not.toMatch(/postgres(ql)?:\/\/|s3cret-pw/);
  });

  it("the desktop app, development / test runs and SQLite production-mode runs are unaffected", () => {
    expect(errorOf(prod())).toBe("");
    expect(errorOf(prod({ AHAROS_DESKTOP: "1", DATABASE_URL: PROD_URL, RATE_LIMIT_STORE: "memory" }))).toBe("");
    expect(() => validateProductionEnv({ NODE_ENV: "development", DATABASE_URL: PROD_URL })).not.toThrow();
    expect(() => validateProductionEnv({ NODE_ENV: "test", DATABASE_URL: PROD_URL })).not.toThrow();
  });
});
