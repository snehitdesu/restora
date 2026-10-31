# RESTORA — Windows install, upgrade and recovery report (Phase 3)

Status (2026-10-31): **DEFERRED by owner decision.** Preflight and isolation assessment are complete. Checkpoint A
(VM) and all installer, upgrade, restore and uninstall checks are deferred, **not passed** (see §4).
Prepared 2026-10-28 on Prashanth's laptop. Nothing in this file was installed, upgraded, restored or interrupted unless a
result is written next to it.

Nothing was pushed, merged, deployed, published or re-versioned. No installer was run. `%APPDATA%\Aharos` and
`C:\Program Files\Aharos` were read only (listing and SHA-256), never opened by the app and never written.

---

## 1. Preflight (3.1)

### 1.1 Source

| Item | Observed | Source of evidence |
|---|---|---|
| Branch | `fix/windows-release-gates` | `git rev-parse --abbrev-ref HEAD` |
| HEAD | `743f0a23c02163b984649e970c38e4e1c86595bc` | `git rev-parse HEAD` |
| Working tree | clean (no staged, unstaged or untracked files) | `git status --porcelain=v1 -b` |
| Baseline `4ca4ef9…74d5b` | ancestor of HEAD | `git merge-base --is-ancestor` exit 0 |
| Expected local commits | `fd9beab`, `cfc3f3c`, `743f0a2` present, in that order on top of `4ca4ef9` | `git log --oneline` |
| Remote | `origin` = `github.com/snehitdesu/restora`; `fix/windows-release-gates` is **not** on the remote (local only) | `git branch -a` |
| Version | `1.0.0-rc.4` (`package.json`), unchanged | — |
| RC.4 source commit `c2180b0` | present locally; ancestor of `feat/production-hardening` and of this branch | `git branch -a --contains c2180b0` |

### 1.2 Machine

| Item | Value |
|---|---|
| OS | Windows 11 Home Insider Preview Single Language 10.0.26220, 64-bit |
| CPU | Intel Core Ultra 5 125U (VT-x capable) |
| RAM | 15.4 GB total; **2.7 GB free** at the time of the check (Chrome, Cursor, Cloudflare WARP open) |
| Disk | C: 364.5 GB free |
| Node / npm | v24.22.1 / 11.19.1. **CI pins Node 22** (`.github/workflows/ci.yml`, every job). No nvm / fnm / volta installed; no Node 22 on the machine |
| Git | 2.56.0 (Git Bash only; `git` is not on the PowerShell PATH) |
| Leftover scratch PostgreSQL (port 55432) from the previous run | **Running** (PID 5128, started 2026-10-27 22:56, data dir in the previous session's scratchpad). *Correction:* the first preflight said "not running"; the check used (`Get-NetTCPConnection` without elevation) returns nothing for any port on this machine and was not valid evidence. Disposable. **Stopped 2026-10-28** with owner approval, after checking PID, binary, data directory and that it had no client backends (`pg_ctl -D … -m fast stop`, exit 0; `pg_ctl status`: no server running) |

### 1.3 Existing RESTORA installations and data (PROTECTED: read only)

| Item | Observed |
|---|---|
| Installed app | **RESTORA 1.0.0-rc.1**, registry `HKLM\…\Uninstall\dfc08f79-289d-584d-972f-ad2d01b33a1d`, **per-machine** in `C:\Program Files\Aharos` (uninstaller takes `/allusers`), `Aharos.exe` file version 1.0.0-rc.1, NotSigned |
| Data folder | `%APPDATA%\Aharos`: live `data\aharos.db` + WAL; the WAL was written **today, 2026-10-28 10:30 IST** (the installed app is in use) |
| Cached installer | `%LOCALAPPDATA%\aharos-updater\installer.exe` = `RESTORA-Setup-1.0.0-rc.1.exe` (SHA-256 `3728ec25…e741f1`) |
| Other RC.1 copies | `Downloads\restora-main\restora-main\dist-desktop\RESTORA-Setup-1.0.0-rc.1.exe` (same hash), `RESTORA-Portable-1.0.0-rc.1.exe` (`9d71a188…956a39`) |
| Correction to `windows-verification-report.md` §1 | That report says "No RESTORA installation under `%LOCALAPPDATA%\Programs`", which is true, but RC.1 **is** installed per-machine under `C:\Program Files\Aharos`. |

Baseline fingerprint of the protected data (read-only SHA-256 of `config.json`, `data\*` and `backups\*`, 10 files),
taken 2026-10-28T13:24:39+05:30, kept outside the repository (scratchpad `protected-appdata-baseline-*.csv`):

| File | Bytes | SHA-256 |
|---|---|---|
| `config.json` | 428 | `b3a8f07b…5bb688` |
| `data\aharos.db` | 2,064,384 | `727f66a7…79b6a0` |
| `data\aharos.db-wal` | 1,771,632 | `a1bec293…79b6fa` |
| `backups\aharos-20261028-102459-auto.db` | 2,064,384 | `d98bc747…633046` |

The database files change whenever the owner uses RC.1, so after each test step this is a **"not written by us"** check
(compare last-write times against our test windows), not a byte-for-byte invariant.

### 1.4 Build outputs and artifact identity

| Artifact | Present here? | Identity |
|---|---|---|
| `dist-desktop/win-unpacked/` (built 2026-10-28 03:19 from the Run 2 tree) | yes | `Aharos.exe` 1.0.0, NotSigned. Built by `electron-builder --dir`; **no NSIS installer** was built from `743f0a2` |
| **Authentic RC.4 installer** `RESTORA-Setup-1.0.0-rc.4.exe` (manifest SHA-256 `1d54e273…bd8a70`, `docs/desktop-release-rc4-manifest.json`) | **NO** | The manifest's `dist-desktop/rc4/` and `artifacts/rc4-verification/` do not exist on this machine. RC.4 was built on a different machine (Windows 11 Pro 10.0.26300, 7.7 GB) |
| RC.2 / RC.3 installers | no | — |
| RC.1 installer / portable | yes (see 1.3) | unsigned |

### 1.5 Desktop runtime facts relevant to isolation (from source)

- Data directory: `AHAROS_DATA_DIR` when set, else `%APPDATA%\Aharos` (`desktop/main/main.ts:46`). The single-instance
  lock follows the data directory, so an isolated run does not collide with RC.1.
- **Hazard:** the portable exe and an installed RC.5 use the **same** `%APPDATA%\Aharos` by default. Starting either on
  this laptop without `AHAROS_DATA_DIR` would migrate the live RC.1 database. Any host-side run must set the variable
  and verify it (the app reports `app.getPath("userData")`; logs go to `<data>\logs\main.log`).
- Installer: NSIS, `appId com.aharos.desktop`, `oneClick: false`, `perMachine: false` (the assisted installer offers
  per-user or all-users), `deleteAppDataOnUninstall: false`. Running **any** RESTORA installer on this laptop would find
  the RC.1 registration and upgrade or overwrite `C:\Program Files\Aharos`. **No installer may run on this host.**
- Upgrade mechanism: manual install over the existing copy (no auto-updater, `publish: null`). On first start the
  migrator takes a verified pre-migration backup, applies pending migrations, and rolls back a failed upgrade
  (`desktop/runtime/upgrade.ts`, `migrator.ts`).

---

## 2. Isolation assessment (3.1, 3.2)

| Mechanism | Available? | Evidence |
|---|---|---|
| Hyper-V (client) | **No**: Windows 11 **Home** does not include Hyper-V Manager. (`Get-WindowsOptionalFeature` needs elevation and was not run elevated.) | edition string |
| Windows Sandbox | **No**: Pro / Enterprise / Education only | edition string |
| VMware / VirtualBox / QEMU | **Not installed** | uninstall registry |
| WSL | Not installed (and not useful: the Windows installer cannot be tested in Linux) | `wsl --status` |
| Hypervisor | `HypervisorPresent = True` (VBS / memory integrity). Third-party hypervisors would run on the Windows Hypervisor Platform: slower but supported | `Win32_ComputerSystem` |
| Separate Windows user | Not sufficient. The RC.1 install is per-machine; an installer run from another account would still see and upgrade it | 1.3, 1.5 |

**Conclusion: no isolation mechanism exists on this laptop today.** The laptop could host a Windows 11 VM (VT-x, 364 GB
free disk) once a hypervisor is installed. During tests it would need about 4–6 GB of RAM, which means closing
Chrome and Cursor.

### Options (owner decision: Checkpoint A)

| Option | What it covers | What it cannot cover | Host changes / risk |
|---|---|---|---|
| **A. VM on this laptop** (recommended): VMware Workstation Pro (free for personal use) or VirtualBox 7.x, with a Microsoft Windows 11 Enterprise **evaluation** image (90 days), vTPM, no shared folders, NAT network that can be cut, snapshots | All of 3.3–3.6: real NSIS install, upgrade, uninstall/reinstall, offline, crash and interruption | Physical printer / drawer (Phase 4.1) | Installs a hypervisor product (admin, reboot possible); downloads about 6–25 GB; uses 4–6 GB RAM while running |
| B. A separate spare Windows PC that is wiped and has no restaurant data | All of 3.3–3.6; printer if attached | Snapshots (re-image instead) | None on this laptop |
| C. Cloud Windows VM (Azure / AWS) | All of 3.3–3.6 except hardware | Hardware | External account, cost, data leaves the laptop (synthetic only) |
| D. Host-only, **no installer**: the packaged `win-unpacked` / portable binary with `AHAROS_DATA_DIR` in a scratch folder, guarded by a wrapper that refuses to start unless the variable points inside the scratch folder | App-level first run, migrations, onboarding, POS / KDS / inventory / finance flows, restart, offline, backup, restore, corrupted-backup rejection, kill / crash recovery | **NSIS install, upgrade over an installed copy, uninstall / reinstall, Program Files, shortcuts, SmartScreen.** Not equivalent to 3.3 / 3.4 | No installer, no registry; residual risk of one mistyped launch against `%APPDATA%\Aharos`, mitigated by the wrapper and the baseline check in 1.3 |

D can run alongside A, B or C, but it does not replace the installer checks: with D alone, those checks stay
BLOCKED.

---

### 2.1 VM feasibility on this laptop (assessed 2026-10-28 15:40, read-only)

| Factor | Observed | Assessment |
|---|---|---|
| Physical RAM | 15.4 GB | Enough for one Windows 11 guest, but only with other workloads closed |
| Free RAM | 5.8 GB while the Node 22 E2E gates ran; 1.9 GB at the worst point earlier (Chrome, Cursor, Claude Code, two PostgreSQL servers, test runners) | **No VM while the gates run** (owner instruction, and the numbers agree) |
| Commit charge | 18.5 / 20.4 GB used (5 GB page file) | **Binding limit.** A 6 GB guest commits about 6.5–7 GB on the host. It does not fit unless about 7 GB is freed first (gates finished, both scratch PostgreSQL servers stopped, Chrome and Cursor closed) or the page file is enlarged |
| Disk | C: 369.9 GB free | Ample: about 64 GB dynamic VM disk + 20–30 GB snapshots + 7.7 GB ISO |
| CPU | Core Ultra 5 125U, 12 cores / 14 threads | Enough for a 2–4 vCPU guest |
| Virtualization | `HypervisorPresent=True`; VBS running; memory integrity (HVCI) running. VMX / SLAT read `False` from inside Windows because the Windows hypervisor owns VT-x (expected with VBS, not a missing feature) | VirtualBox cannot use VT-x directly. It runs on the **Windows Hypervisor Platform** (WHP) API, which Windows Home can enable (optional feature, admin, reboot) |
| VirtualBox on Windows 11 Home | Supported host OS. Under WHP it is noticeably slower, and some guests are less stable. The host is an **Insider Preview** build (26220), which VirtualBox does not formally test | Workable for functional install / upgrade / recovery tests; **not** a performance measurement. First-launch timings measured in the VM must be labelled "VM under WHP" |
| Guest RAM | RESTORA's whole process tree was about 600 MB after a restaurant day (`docs/install-upgrade-verification.md`); Windows 11 needs 4 GB minimum | **4 GB is enough** for the planned tests; 6 GB adds margin but only fits if the host frees about 7 GB. Recommended: 4–5 GB guest, 2 vCPU |
| Snapshots | VirtualBox snapshots (live or powered-off); stored on C: | Available; meets the rollback requirement |
| Windows 11 guest requirements | TPM 2.0 and Secure Boot | VirtualBox 7.2 provides a virtual TPM 2.0 and EFI Secure Boot |
| Host stability | No crash observed; one memory-pressure event (both background jobs reaped by Claude Code at about 14:15) | Run the VM only with the gates finished and memory freed; take a snapshot before every destructive step |

**Verdict: FEASIBLE WITH CONDITIONS.** Conditions: (1) gates finished; (2) both scratch PostgreSQL servers stopped;
(3) Chrome and Cursor closed during VM sessions; (4) 4–5 GB guest; (5) Windows Hypervisor Platform enabled (admin +
reboot); (6) ISO verified (2.2); (7) owner approval of the isolation plan (Checkpoint A) before VirtualBox is installed.

### 2.2 Windows 11 ISO

| Item | State |
|---|---|
| Source | Microsoft Evaluation Center page `microsoft.com/en-us/evalcenter/download-windows-11-enterprise` → `go.microsoft.com/fwlink/?linkid=2382600` (en-US, x64) → `software-static.download.prss.microsoft.com/dbazure/26300.9457.260913-1737.26h2_ge_release_svc_refresh_CLIENTENTERPRISEEVAL_OEMRET_x64FRE_en-us.iso` |
| Download | Paused during regression at 2,854,717,934 bytes; **resumed 2026-10-28 after the remediation reruns** (owner approval), to `C:\Users\cheta\RestoraTestVM\iso\Win11_Ent_Eval_26300_x64_en-us.iso` |
| Server headers (recorded) | `Content-Length: 8225329152`; `Last-Modified: Thu, 17 Sep 2026 19:32:20 GMT`; `ETag: "0x6AE65CFA8A1DA5B61DAF9D9BB0A719D0FCCC0373BDB46A98F5AE3C0C88E6AD40"` (64 hex digits, SHA-256-shaped; **not** treated as an official published hash, only as a cross-check) |
| Completed | 2026-10-28 18:48 IST after 8 resume attempts (7 ended in `curl: (56) Recv failure: Connection was reset`; each resumed with `-C -`) |
| (1) Size | **8,225,329,152 bytes = `Content-Length`: PASS** |
| (2) SHA-256 (computed, `sha256sum`) | `bc3f24086ebadc94489066b5ad78089e2cf5c3491e90e790bb81a2b199c10e38` |
| Microsoft-published SHA-256 | `BC3F24086EBADC94489066B5AD78089E2CF5C3491E90E790BB81A2B199C10E38`, "Enterprise Eval x64 Eval EN-US DVD9 (SHA256)" under "Windows 11 Enterprise, version 26H2 Evaluation hash values", at `support.microsoft.com/servicing/os/windows/docs/2026/09/verify-the-authenticity-of-a-windows-11-enterprise-evaluation-iso-file` (published 2026-09-29; reached from the Evaluation Center page via `go.microsoft.com/fwlink/?LinkId=2382606` → `aka.ms/VerifyWindowsISO`). **Match (case-insensitive): PASS.** A third-party listing (rg-adguard) gives the same value for this exact file name and size; it is corroboration only |
| ETag cross-check | The ETag is **not** the content SHA-256 (it differs). It is an opaque Azure storage tag, so it proves nothing either way; recorded for completeness |
| (3) Authenticode | Not needed: (2) passed against Microsoft's own published hash |
| Status | **VERIFIED. Usable for the VM once Checkpoint A is approved.** Not mounted or opened yet |
| Must not be used | until Checkpoint A is approved |
| Verification plan | (1) byte size equals the server's `Content-Length`; (2) SHA-256 equals a hash **published by Microsoft** for this file, if one exists; if Microsoft publishes none, say so, record our SHA-256, and (3) mount the ISO read-only and check that `setup.exe` and `sources\setup*.exe` carry a valid Microsoft Authenticode signature. Without (2) or (3) passing, the ISO is not used |

The owner accepted the ISO verification on 2026-10-28.

### 2.3 Checkpoint A execution (approved 2026-10-28)

| Step | Status | Evidence |
|---|---|---|
| VirtualBox 7.2.22 | **INSTALLED** | `winget install --id Oracle.VirtualBox --exact --version 7.2.22 --source winget`, exit 0, "Successfully verified installer hash" (manifest SHA-256 `afd0ff1656cbe04ed88ce619594ae021419d97cce89fa9bdc443e9a963f1713f`, URL `download.virtualbox.org/virtualbox/7.2.22/VirtualBox-7.2.22-175245-Win.exe`). winget also pulled its declared dependency `Microsoft.VCRedist.2015+.x64`. `VBoxManage --version` = `7.2.22r175245`; Authenticode **Valid**, `CN="Oracle America, Inc."`; service `vboxsup` running. The installer added a **host-only adapter** ("Ethernet 2"); the test VM does not use it (NAT only) |
| Windows Hypervisor Platform | **ENABLED, REBOOT PENDING** | `Enable-WindowsOptionalFeature -Online -FeatureName HypervisorPlatform -All -NoRestart` (elevated via UAC), exit 0, `RestartNeeded: True`; `Win32_OptionalFeature` InstallState 1. Needed because VBS/HVCI keep Hyper-V running: VirtualBox runs on it through the Windows Hypervisor Platform API |
| Reboot | **NOT DONE: VM work stopped** | On 2026-10-29 00:00 the reboot was reported as completed, but the host had not restarted. Evidence: `LastBootUpTime` 2026-10-24 11:52 (uptime 4 d 12 h); CBS `RebootPending` and `PendingFileRenameOperations` still set; no shutdown or boot events since; Cursor, Word, Settings and other windows still running from 27–28 Oct; this session continued without a break. Fast Startup is on (`HiberbootEnabled=1`), so **Shut down does not reset the kernel: Start → Power → Restart is needed**. No VM was created. RC.1 data rechecked: 10/10 identical |
| Reboot (retry) | **DONE** | Start → Power → Restart. `LastBootUpTime` 2026-10-29 00:04:51; CBS `RebootPending`, WU `RebootRequired` and `PendingFileRenameOperations` clear; HypervisorPlatform InstallState 1; `vboxsup` running; RC.1 data 10/10 identical |
| RAM gate | **PASS on second check** | First check 4.48 GB free (FAIL, stopped); after the owner closed apps, 10.97 GB free |
| VM creation | **DONE** 2026-10-29 00:38 | `create-vm.ps1`: UUID `b07ce19d-d33e-48a3-a2e9-c2bdc97d6497`; settings as below; ISO hash check passed. The create log printed the synthetic guest password, so the log is restricted to the owner account and SYSTEM, and a redacted copy is `evidence\checkpointA-create-vm-20261029.redacted.log` |
| 2 vCPUs: EFI hang (2 runs) | **FAIL** | Both boots stopped in firmware at `EFI: debug point DXE_AP` right after `PciHostBridgeDxe.efi`, with both vCPUs inside `CpuDxe.efi` (rip `0xde109522` / `0xde1092e1`). No display (0x0), disk stayed at 2 MB, one host core busy. Run 1 ran for 90 min; run 2 was a single approved restart, watched for 10 min. VirtualBox runs on Windows Hypervisor Platform (NEM; "VT-x is not available" because VBS/HVCI are on). This matches open VirtualBox issue gh-799 (2 vCPUs hang under WHPX; no fix in 7.2.22, the latest release). Evidence: `evidence\checkpointA-hang1-20261029\`, `evidence\checkpointA-hang2-20261029\` (SHA256SUMS) |
| 1 vCPU diagnostic (approved) | **FAIL (Windows 11 requirement)** | Firmware and display OK, booted the DVD, but Setup stopped: "The processor needs to have two or more cores." Not bypassed. Evidence: `evidence\checkpointA-1cpu-20261029\` |
| **4 vCPUs (approved 2026-10-29)** | **Windows installed; NOT accepted as baseline** | Only `cpus` changed (2 → 4); EFI, Secure Boot, TPM 2.0, 4,096 MB, disk, NAT and isolation unchanged (config diffs in `evidence\checkpointA-4cpu-20261029\`). Boot 13:46: firmware passed the stall point, Setup passed the requirements check and wrote to the disk within 2 min; 3 guest resets during setup; desktop as `RESTORA Test` by 14:39 (screenshot). **Blockers:** (1) the desktop watermark reads "Windows 11 Enterprise Evaluation, **Windows License is expired**, Build 26100.ge_release.240331-1435", unexpected for a freshly installed 26300.9457 evaluation; not yet explained; (2) **Guest Additions never reported** (no `/VirtualBox/GuestAdd/Version`, guestcontrol unavailable), so `baseline-snapshot.ps1` and the guest-side isolation checks cannot run; (3) the install monitor was killed by host memory pressure at 15:16; the host then slept (VM auto-paused `HostSuspend`, resumed 2026-10-30 08:58). VM left running, untouched |
| Re-audit 2026-10-30 14:20 IST (read-only: `VBox.log`, `showvminfo`, unattended files) | **Corrects the row above** | (a) **Guest Additions did install.** `VBox.log`, 14:36 IST on 29 Oct: `VBoxGuest: 7.2.22 r175245 Windows version 10.0, build 26300`; `Guest Additions information report: Version 7.2.22`; the WDDM driver loaded. The missing piece is the `/VirtualBox/GuestAdd/Version` property, which VBoxService sets, so VBoxService or guestcontrol is unconfirmed, not the Additions themselves. (b) **The guest powered itself off.** 2026-10-30 09:00:15 IST, 90 s after the host resumed: `Guest requests the VM to be turned off` (no host-side power-off). An expired Windows evaluation shuts down about once an hour, so "License is expired" is a real defect of this guest, not just a watermark: such a guest cannot hold a multi-hour install / upgrade session. (c) The kernel reports **build 26300**; `26100.ge_release.240331-1435` is probably the base BuildLab string kept under the 26H2 enablement package (to confirm in the guest with `winver` / `slmgr /dlv`). (d) No product key in `autounattend.xml` (empty `<Key>`), image index 1 (Enterprise Evaluation), so the answer file did not convert the edition; cause of the expiry still **unexplained** (next step: `slmgr /dlv`, `slmgr /xpr`, guest date / time). (e) Current state: **powered off**, 4 vCPU / 4,096 MB, NAT only, clipboard / drag-and-drop disabled, USB / audio / VRDE off, no snapshots. (f) Host free RAM 4.01 GB at 14:26, below the 6 GB start gate, so the VM was **not** started. (g) **Credential hygiene:** the VirtualBox-generated `Unattended-…-autounattend.xml` holds the synthetic guest password in plain text, and a diagnostic `grep` during this audit printed it to the session transcript. It is a disposable test-VM account only, but it must be **rotated inside the guest before `clean-baseline` is taken**, and the file restricted like the create log |
| Windows install + clean snapshot + restore drill | **NOT RUN** (blocked, see the row above) | Script `C:\Users\cheta\RestoraTestVM\tools\baseline-snapshot.ps1` (guest password passed by file, not on the command line) |
| Isolation verification | **NOT RUN** (blocked) | Read-only script `C:\Users\cheta\RestoraTestVM\tools\verify-vm-isolation.ps1`. Its CPU check was changed from `cpus 2` to `cpus 4 (approved)` (original kept as `evidence\checkpointA-4cpu-20261029\verify-vm-isolation.ps1.orig`); no other assertion changed. Host side: memory, CPUs, NAT only, no port forwards, no shared folders, clipboard / drag-and-drop disabled, no USB controller or filter, audio and VRDE off, files and snapshots inside `RestoraTestVM\vms`, only the VM disk and verified ISO attached. Guest side: no `\\VBOXSVR` shares, no mapped drives, no app or provider credential variables, no RESTORA install or data. Steps: `C:\Users\cheta\RestoraTestVM\POST-REBOOT.md` |
| Fallback | PREPARED, NOT APPROVED | `C:\Users\cheta\RestoraTestVM\VMWARE-ALTERNATIVE-PLAN.md` (VMware Workstation Pro 26H1u1 on WHP, free licence, Broadcom portal download) |

VM definition (`create-vm.ps1`). The script refuses to run if any of these fail: WHP enabled, VM name unused, 6 GB or
more RAM free, ISO hash equal to Microsoft's.

| Setting | Value |
|---|---|
| Name / type | `RESTORA-Test-Win11` / `Windows11_64` |
| Folder (disk, config, snapshots) | `C:\Users\cheta\RestoraTestVM\vms\RESTORA-Test-Win11\` |
| RAM / CPUs / video | 4,096 MB / **4** (changed from 2 with owner approval on 2026-10-29: 2 hang in EFI (gh-799), 1 fails Windows 11 Setup) / 128 MB VBoxSVGA |
| Firmware | EFI, Secure Boot (Microsoft keys enrolled), TPM 2.0 (Windows 11 requirements) |
| Disk | 64 GB dynamic VDI on SATA; ISO on the SATA DVD drive |
| Network | NIC 1 NAT (cable can be disconnected with `controlvm … setlinkstate1 off`); NICs 2–4 none; no host-only or bridged adapter |
| Isolation | shared folders: none; clipboard `disabled`, clipboard file transfer `disabled`; drag-and-drop `disabled`; USB controllers off; audio off; remote display off |
| Guest OS | Unattended install: image 1, local account `restoratest` (random 20-character password in `RestoraTestVM\secrets\`, never committed), en-US, country IN, India Standard Time, Guest Additions installed for host-to-guest automation (`guestcontrol`). With the settings above, the additions give the guest no access to host files or the clipboard |
| Clean baseline | Guest checked for no `%APPDATA%\Aharos` and no Aharos install; clean shutdown; snapshot `clean-baseline` |
| Restore drill | Boot, write `C:\Users\Public\restore-drill-marker.txt`, power off, restore `clean-baseline`, boot, require the marker to be **gone**, then restore `clean-baseline` again so the VM is left at the baseline |
| Host memory plan | The VM runs only when no test suite is running; 6 GB free required at start |

## 3. RC.4 upgrade rehearsal (3.4): BLOCKED (artifact)

### 3.0 Transfer checklist for the authentic RC.4 artifacts (read-only on both machines)

On the **build machine** (Windows 11 Pro 26300), nothing is modified:
1. Confirm the folder `dist-desktop\rc4\` holds `RESTORA-Setup-1.0.0-rc.4.exe`, `RESTORA-Portable-1.0.0-rc.4.exe`,
   `RESTORA-Setup-1.0.0-rc.4.exe.blockmap`, `SHA256SUMS.txt`; and `artifacts\rc4-verification\` exists.
2. `Get-FileHash -Algorithm SHA256` each file there and compare with `SHA256SUMS.txt` **before** copying.
3. Copy (not move) both folders to a USB drive or another offline medium. No cloud sync, no email, no chat upload.

On **this laptop**:
4. Copy into the prepared, empty folder `C:\Users\cheta\RestoraTestVM\rc4-incoming\`. It is outside the repository;
   never copy into `%APPDATA%\Aharos`, `C:\Program Files\Aharos` or `%LOCALAPPDATA%\aharos-updater`. Do **not**
   double-click the installer.
5. Verify the full SHA-256 values against `docs/desktop-release-rc4-manifest.json`. That manifest is committed in this
   repository (`ec655bc`, git blob `2bc46c6b…` = HEAD, unmodified) and is independent of the copied `SHA256SUMS.txt`.
   Run `powershell -File C:\Users\cheta\RestoraTestVM\tools\verify-rc4.ps1`. It reads the manifest from git `HEAD`, not
   the working tree, and checks size and SHA-256 of all three files. It is read-only and prints PASS / REJECT / MISSING,
   exiting 0 only if all three pass. Dry runs: empty folder → 3 × MISSING, `RESULT: REJECTED`; a dummy 22-byte
   "installer" → `REJECT` (size and hash). The dummy was deleted and the folder is empty.

   | File | Bytes | Expected SHA-256 |
   |---|---|---|
   | `RESTORA-Setup-1.0.0-rc.4.exe` | 138,196,598 | `1d54e2731c2fd171231a48233f8568a9801945959117f5e7f0ef949206bd8a70` |
   | `RESTORA-Portable-1.0.0-rc.4.exe` | 137,983,998 | `f0ea9067e488da55d502217dbd6c31ded1dc77511bd190d64e2a4e756535fc2f` |
   | `RESTORA-Setup-1.0.0-rc.4.exe.blockmap` | 145,316 | `c47ffdd37c05e5ca7fc0375399b6a878150a58b7bffaf78adb54afde226e8dde` |

   Reject (and do not use) any file whose size or hash differs, **including** the superseded
   `ecc251b7…` / `254a42bc…` builds from `invalid-rc4-prefix-2026-10-26-1007`.
6. Record `(Get-Item …).VersionInfo.ProductVersion` (expected `1.0.0-rc.4`) and `Get-AuthenticodeSignature` (expected
   `NotSigned`, per the manifest).
7. Only then copy the verified installer **into the VM** (a read-only transfer, for example an ISO or a one-time copy,
   not a persistent shared folder).

**Search 2026-10-30 (read-only):** all of `C:\` (the only fixed drive; 213,367 `.exe` / `.blockmap` / `SHA256SUMS*`
files outside `node_modules` and `.git`) has **no file with an RC.4 name and no file whose size equals any of the three
manifest sizes**. `verify-rc4.ps1` on `rc4-incoming\`: 3 × MISSING, `RESULT: REJECTED`. The only RESTORA installers on
the machine are RC.1 (`Downloads\restora-main\restora-main\dist-desktop\`).

The authentic RC.4 installer (SHA-256 `1d54e2731c2fd171231a48233f8568a9801945959117f5e7f0ef949206bd8a70`) is not on this
machine. Options, in order of preference:
1. Copy `dist-desktop/rc4/` (installer, portable, blockmap, `SHA256SUMS.txt`) and `artifacts/rc4-verification/` from the
   machine that built it; verify the hash against the manifest before use.
2. Rebuild from `c2180b0`. The manifest says a bit-for-bit rebuild is **not verified**, so the result is "RC.4 source
   rebuild", not authentic RC.4, and the report must say so.
3. RC.1 → candidate. The authentic RC.1 installer is on this machine, and RC.1 is what the restaurant actually runs.
   This exercises the real production upgrade path, but it is not the RC.4 rehearsal.

A real upgrade also needs a candidate whose version differs from the installed one. Building a distinct test-only
version (for example `1.0.0-rc.5-test.1`, never published) is a **Checkpoint B** action.

### 3.1 Test-only version plan (Checkpoint B): PREPARED, NOT EXECUTED

Nothing below has been run. It needs the owner's approval of this exact versioning and procedure, after the VM and the
RC.4 artifacts are verified.

**What the version affects (from source).** `app.getVersion()` appears only in:
- the About box;
- log lines (`main.log`, `startup.jsonl`);
- `AHAROS_APP_VERSION`;
- `appVersion` written into backup manifests (`desktop/runtime/backup.ts`, `upgrade.ts`).

Database compatibility is decided by **migration names** (`dbtool.ts:98` refuses a backup or database with unknown
migrations), not by the app version. A test version therefore changes no data behaviour.

| Item | Plan |
|---|---|
| Test version | `1.0.0-rc.5.upgradetest.1`. SemVer orders it after `1.0.0-rc.4` (prerelease `rc.5.upgradetest.1` > `rc.4`) and before any real `1.0.0` release. The word `upgradetest` is in every artifact name, so it cannot be mistaken for the official RC.5 |
| Official version | **Unchanged.** `package.json` stays `1.0.0-rc.4` (until the owner names the official RC.5), and no file in the repository is edited |
| How | (1) Commit the RC.5 candidate locally. (2) `git worktree add <scratch>\rc5-upgradetest <commit>` (disposable, outside the repository folder). (3) In that worktree: `npm ci`, `npm run desktop:build`, `npx electron-builder --win nsis --publish never -c.extraMetadata.version=1.0.0-rc.5.upgradetest.1 -c.directories.output=<scratch>\rc5-upgradetest-dist`. The override changes only the version baked into the packaged `package.json`. (4) Record the size and SHA-256 of `RESTORA-Setup-1.0.0-rc.5.upgradetest.1.exe` and of every file in its unpacked payload. (5) Remove the worktree after the rehearsal |
| Identity kept | Same `appId` (`com.aharos.desktop`), product name, executable and data folder as RC.4, so NSIS treats it as an upgrade of RC.4 (the point of the rehearsal) |
| Where it runs | Only inside `RESTORA-Test-Win11`, from snapshot `rc4-installed-with-data` (taken after RC.4 is installed and seeded with synthetic data). Never on the host |
| Rehearsal steps | Install verified RC.4 → seed synthetic restaurant data → snapshot → run the test installer over it → check: a pre-migration backup exists and verifies; the migration count is unchanged (33, with no new migrations since RC.4: the upgrade must be a no-op on the schema); data intact (counts and checksums of synthetic orders, payments, ledger); scheduled backup runs; About shows the test version → uninstall keeps `%APPDATA%\Aharos` (`deleteAppDataOnUninstall: false`) → rollback drill: restore the snapshot, then separately restore RC.4 binaries with the pre-upgrade backup |
| Disposal | Test installer and worktree deleted after the report; hashes kept in the report; never published, uploaded or copied to the restaurant machine |
| Interrupted-migration drill | Not part of this plan: it needs its own Checkpoint B approval and RC.4 has no pending migrations to interrupt (33/33). It would need a synthetic older database inside the VM |

---

## 4. Execution status

**Owner decision 2026-10-31: VM troubleshooting and installed-app qualification are DEFERRED.** They move to a
later session or a separate disposable Windows laptop, which can replace the VM.

None of the checks below has passed. Each one is **DEFERRED**:
- Checkpoint A: VM baseline, snapshot / restore drill and isolation verification.
- Clean Windows installation.
- Authentic RC.4 → RC.5 upgrade.
- Backup / restore on an installed copy.
- Uninstall, and crash / interruption testing.
- SmartScreen / publisher observation.
- Physical printer and cash-drawer acceptance.

What has been done:
- No new VM, installer, build or test work has been started since the deferral.
- The VM `RESTORA-Test-Win11` was left powered off and unchanged. It has no snapshot.
- Its known defects are unresolved: the evaluation licence shows as expired and the guest shuts itself down.
- The synthetic guest password must be rotated before the VM is used again (see §2.3).

| Check | Status |
|---|---|
| 3.1 Preflight | **PASS** (sections 1, 2) |
| 3.2 Isolated environment | **BLOCKED** (Checkpoint A): VM created; 2 vCPUs hang in EFI (VirtualBox gh-799), 1 vCPU fails Windows 11 Setup; with 4 vCPUs Windows installed, but the evaluation shows "License is expired" and Guest Additions are missing, so there is no snapshot and no isolation verification yet (section 2.3) |
| 3.3 Clean install (steps 1–20) | NOT RUN (Checkpoint A) |
| 3.4 RC.4 upgrade | BLOCKED (RC.4 artifact missing; Checkpoint A; Checkpoint B for a distinct test version) |
| 3.5 Backup and restore on an installed copy | NOT RUN (Checkpoint A). Earlier automated evidence: desktop E2E "restore from backup", `desktop:verify` 42/42 on `743f0a2`'s unpacked build |
| 3.6 Crash and interruption | NOT RUN (Checkpoint A; interrupted-migration drill also needs Checkpoint B) |
| Candidate NSIS installer built from verified source | NOT RUN (built only after Checkpoint A, so the artifact identity matches what is installed) |
