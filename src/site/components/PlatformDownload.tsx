import Link from "next/link";
import type { TargetStatus } from "@/site/release";

const sizeOf = (bytes: number) => `${Math.round(bytes / 1048576)} MB`;

/**
 * The RESTORA Desktop download card (Windows). Availability is decided on the
 * server (release manifest `verified` / `unverifiedTestBuild` + where the file is
 * hosted) and passed in: an unhosted build, or an unverified one not offered as a
 * test build, is shown as not available, never linked.
 */
export function PlatformDownload({
  version,
  verified,
  testBuild = false,
  windows,
  portable,
  compact = false,
}: {
  version: string;
  verified: boolean;
  /** An unverified build the owner offers for testing: always labelled as such, with a link to its known limits. */
  testBuild?: boolean;
  windows: TargetStatus;
  portable: TargetStatus;
  compact?: boolean;
}) {
  return (
    <div className="mx-auto max-w-2xl rounded-[var(--s-radius-lg)] bg-[color:var(--s-surface)] p-7 shadow-[0_0_0_2px_var(--s-accent),0_24px_48px_-32px_rgb(36_24_15/0.5)] sm:p-8">
      <p className="s-eyebrow">Windows</p>
      <h3 className="s-h3 mt-4">RESTORA Desktop</h3>
      <p className="mt-2 text-[1.0625rem] text-[color:var(--s-ink)]">The complete restaurant system on the Windows computer at your counter.</p>
      <div className="mt-6">
        <Facts
          rows={[
            ["Version", verified ? version : testBuild ? `${version} (unverified test build)` : `${version} (not yet released)`],
            ["File", windows.artifact ? `Installer (.exe), ${sizeOf(windows.artifact.bytes)}` : "Not built"],
            ["Requires", "Windows 10 or 11, 64-bit"],
          ]}
        />
        <div className="mt-6 flex flex-wrap items-center gap-3">
          <DownloadButton status={windows} label="Download for Windows" primary />
          {!compact && portable.artifact && <DownloadButton status={portable} label={`Portable .exe, ${sizeOf(portable.artifact.bytes)}`} />}
        </div>
        {testBuild && windows.available && (
          <p role="note" className="s-draft mt-4">
            Unverified test build: {version} has not passed release verification. Check the installer&apos;s SHA-256 and read its{" "}
            <Link href="/download#release-title" className="s-link">known limits</Link> before installing.
          </p>
        )}
        {!windows.available && (
          <p className="s-small mt-4">
            {verified
              ? `The Windows installer for ${version} has passed its release checks but is not yet hosted for public download.`
              : testBuild
                ? `The unverified test build of ${version} is not hosted for download yet.`
                : "The next RESTORA Desktop release is being verified. It will be offered here once it passes clean installation and upgrade testing."}
          </p>
        )}
      </div>
    </div>
  );
}

function Facts({ rows }: { rows: [string, string][] }) {
  return (
    <dl className="grid gap-2 text-[0.9375rem]">
      {rows.map(([k, v]) => (
        <div key={k} className="grid grid-cols-[6.5rem_1fr] gap-3 border-t border-[color:var(--s-rule)] pt-2">
          <dt className="text-[color:var(--s-muted)]">{k}</dt>
          <dd className="s-num text-[color:var(--s-ink-2)]">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

function DownloadButton({ status, label, primary = false }: { status: TargetStatus; label: string; primary?: boolean }) {
  const cls = `s-btn ${primary ? "s-btn-primary" : "s-btn-ghost"}`;
  if (!status.available) {
    return (
      <span className={cls} aria-disabled="true" title="Not available for download yet">
        {label}
        <span className="sr-only"> (not available yet)</span>
      </span>
    );
  }
  return (
    <a href={status.href} className={cls}>
      {label}
    </a>
  );
}
