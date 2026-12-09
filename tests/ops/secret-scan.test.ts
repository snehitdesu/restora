import { describe, expect, it } from "vitest";
import { scanText, ALLOW } from "../../scripts/ops/secret-scan.mjs";

describe("secret scan", () => {
  it("flags a live payment key in an ordinary file and never prints it in full", () => {
    const hits = scanText("src/config.ts", 'const key = "rzp_live_AbCdEfGhIjKlMn";');
    expect(hits).toHaveLength(1);
    expect(hits[0].name).toBe("Razorpay live key");
    expect(hits[0].sample).not.toContain("AbCdEfGhIjKlMn");
  });

  it("flags every match in a file, not only the first", () => {
    const text = 'a = "rzp_live_AAAAAAAAAAAA"; b = "rzp_live_BBBBBBBBBBBB";';
    expect(scanText("src/x.ts", text)).toHaveLength(2);
  });

  it("flags a private key block with content, but not a bare header in a doc", () => {
    expect(scanText("deploy/k.pem", `-----BEGIN PRIVATE KEY-----\n${"A".repeat(64)}\n-----END PRIVATE KEY-----`)).toHaveLength(1);
    expect(scanText("docs/x.md", "paste your -----BEGIN PRIVATE KEY----- here")).toHaveLength(0);
  });

  it("allows a named fake fixture only in the file it is listed for", () => {
    const [entry] = [...ALLOW];
    const [file, text] = [entry.slice(0, entry.indexOf(":")), entry.slice(entry.indexOf(":") + 1)];
    expect(scanText(file, `x = "${text}"`)).toHaveLength(0);
    expect(scanText("src/other.ts", `x = "${text}"`).length).toBeGreaterThan(0);
  });
});
