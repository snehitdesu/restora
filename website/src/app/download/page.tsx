import type { Metadata } from "next";
import Link from "next/link";
import { PlatformDownload } from "@/site/components/PlatformDownload";
import { TARGETS, downloadState, formatSize, offered, release, type TargetKey } from "@/site/release";
import { ScrollRegion } from "@/components/ui/ScrollRegion";

export const metadata: Metadata = {
  title: "Download",
  description: "Download RESTORA Desktop for Windows: release version, installation steps, file sizes, checksums and system requirements.",
  alternates: { canonical: "/download" },
};

// Availability depends on where the release is hosted, read at request time (see src/site/release.ts).
export const dynamic = "force-dynamic";

const INSTALL = [
  ["Download", "Download the installer on the Windows computer that will run the counter. Check its SHA-256 checksum against the table below."],
  ["Install", "Run the installer and choose the folder. The installer is not code-signed yet, so Windows SmartScreen may ask you to confirm (More info, then Run anyway)."],
  ["First launch", "RESTORA creates its database in your Windows user profile and asks you to set up the owner account. Nothing is sent to the internet."],
  ["Set up", "Add your menu, tables, staff and printers, then take a test order through to the kitchen and the bill before opening."],
  ["Back up", "RESTORA backs up the database automatically and before every upgrade. Make a first backup from the app menu and copy the backups folder to a second drive or a USB disk regularly."],
] as const;

export default async function DownloadPage({ searchParams }: { searchParams: Promise<{ unavailable?: string }> }) {
  const dl = downloadState();
  const { unavailable } = await searchParams;
  const missing = unavailable && Object.hasOwn(TARGETS, unavailable) ? TARGETS[unavailable as TargetKey].label : null;
  // Files listed with their checksums: every built file of a verified release, only the offered ones of a test build.
  const built = (Object.keys(TARGETS) as TargetKey[]).filter((k) => TARGETS[k].artifact && (release.verified || offered(k)));

  return (
    <>
      <section aria-labelledby="download-title" className="pb-16 pt-14 sm:pt-20">
        <div className="s-wrap">
          <p className="s-eyebrow">Download</p>
          <h1 id="download-title" className="s-display mt-5">
            Get RESTORA<span className="s-accent">.</span>
          </h1>
          <p className="s-lead mt-8 max-w-2xl">RESTORA Desktop runs the whole restaurant on one Windows computer: the app, its server and its database, all local.</p>
          {missing && (
            <p role="status" className="s-draft mt-8 max-w-3xl">
              The {missing} download is not published yet.
            </p>
          )}
          <div className="mt-12">
            <PlatformDownload {...dl} />
          </div>
        </div>
      </section>

      <section id="install" aria-labelledby="install-title" className="s-section s-band scroll-mt-16">
        <div className="s-wrap grid gap-12 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] lg:gap-20">
          <div>
            <h2 id="install-title" className="s-h2">
              Installation
            </h2>
            <p className="s-lead mt-6">From download to the first order, on the counter computer.</p>
          </div>
          <ol className="s-numbered">
            {INSTALL.map(([t, d], i) => (
              <li key={t} className="items-start">
                <span className="s-num" aria-hidden>
                  {String(i + 1).padStart(2, "0")}
                </span>
                <span>
                  <span className="block font-semibold text-[color:var(--s-ink)]">{t}</span>
                  <span className="s-body mt-1 block">{d}</span>
                </span>
              </li>
            ))}
          </ol>
        </div>
      </section>

      <section id="requirements" aria-labelledby="req-title" className="s-section scroll-mt-16">
        <div className="s-wrap">
          <h2 id="req-title" className="s-h2">
            System requirements
          </h2>
          <div className="mt-12 grid gap-12 lg:grid-cols-2">
            <div>
              <h3 className="s-h4 text-xl">Windows</h3>
              <ul className="s-ticks mt-4">
                <li>Windows 10 or 11, 64-bit (x64). Tested on Windows 11.</li>
                <li>About 130 MB download; the installer lets you choose the folder.</li>
                <li>Restaurant data is kept in your Windows user profile, separate from the program folder.</li>
              </ul>
            </div>
            <div>
              <h3 className="s-h4 text-xl">Hardware</h3>
              <ul className="s-ticks mt-4">
                <li>Network ESC/POS receipt and kitchen printers on the same network, optional.</li>
                <li>A cash drawer connected to the receipt printer, optional.</li>
                <li>A second screen for the kitchen display, optional.</li>
              </ul>
            </div>
          </div>
          <p className="s-small mt-10 max-w-3xl">RESTORA Desktop is a Windows application. There is no macOS build in this release.</p>
        </div>
      </section>

      <section aria-labelledby="release-title" className="s-section s-band">
        <div className="s-wrap">
          <div className="flex flex-wrap items-end justify-between gap-6">
            <div>
              <p className="s-eyebrow">{release.verified ? "Current release" : release.testBuild ? "Unverified test build" : "Next release"}</p>
              <h2 id="release-title" className="s-h2 mt-4 s-num">
                {release.version}
              </h2>
            </div>
            <Link href="/resources/release-notes" className="s-link text-lg">
              Release notes <span className="s-arrow" aria-hidden>→</span>
            </Link>
          </div>
          {release.verified || release.testBuild ? (
            <>
              {release.testBuild ? (
                <div role="note" className="s-draft mt-6 max-w-3xl">
                  <p className="font-semibold">This is an unverified test build, offered for testing only.</p>
                  <ul className="mt-3 list-disc space-y-1 pl-5">
                    {release.knownLimits.map((l) => (
                      <li key={l}>{l}</li>
                    ))}
                  </ul>
                  <p className="mt-3">
                    Before running it, check the file on the computer you downloaded it to: open Command Prompt in the download folder, run{" "}
                    <code className="font-mono">certutil -hashfile {TARGETS.windows.artifact?.file} SHA256</code> and compare the result with the SHA-256 below. Do not run a file whose checksum differs.
                  </p>
                </div>
              ) : (
                <p className="s-body mt-6 max-w-3xl">The Windows installer is not code-signed yet, so Windows SmartScreen may warn before it runs. Check the file against its SHA-256 checksum below.</p>
              )}
              {built.length > 0 ? (
                <ScrollRegion label="Release files and checksums (scrolls sideways)" className="mt-10">
                  <table className="w-full min-w-[40rem] text-left text-[0.9375rem]">
                    <caption className="sr-only">Release files and checksums</caption>
                    <thead className="text-sm text-[color:var(--s-muted)]">
                      <tr className="border-b border-[color:var(--s-rule-strong)]">
                        <th scope="col" className="py-3 pr-6 font-medium">File</th>
                        <th scope="col" className="py-3 pr-6 font-medium">Platform</th>
                        <th scope="col" className="py-3 pr-6 font-medium">Size</th>
                        <th scope="col" className="py-3 font-medium">SHA-256</th>
                      </tr>
                    </thead>
                    <tbody>
                      {built.map((k) => {
                        const a = TARGETS[k].artifact!;
                        return (
                          <tr key={k} className="border-b border-[color:var(--s-rule)] align-top">
                            <td className="py-4 pr-6 font-medium text-[color:var(--s-ink)]">{a.file}</td>
                            <td className="py-4 pr-6">{TARGETS[k].label}</td>
                            <td className="s-num py-4 pr-6">{formatSize(a.bytes)}</td>
                            <td className="py-4 font-mono text-[0.8125rem] [overflow-wrap:anywhere]">{a.sha256}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </ScrollRegion>
              ) : (
                <p className="s-body mt-8">No desktop build has been recorded for this release yet.</p>
              )}
            </>
          ) : (
            <p className="s-body mt-6 max-w-3xl">This release is being verified: clean installation, upgrade from the previous version and data preservation. File sizes and SHA-256 checksums are published here with the installer once it passes.</p>
          )}
        </div>
      </section>
    </>
  );
}
