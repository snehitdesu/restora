/**
 * Restaurant setup onboarding
 * Owner-only, redirects to dashboard after completion
 */
"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/Button";
import { toast } from "@/components/ui/Toast";

export default function SetupPage() {
  const router = useRouter();
  const [csvContent, setCsvContent] = useState("");
  const [loading, setLoading] = useState(false);
  const [validation, setValidation] = useState<any>(null);
  const [outletId, setOutletId] = useState("");

  const handleValidate = async () => {
    if (!csvContent.trim()) {
      toast.error("Please paste menu CSV data");
      return;
    }
    setLoading(true);
    try {
      const res = await fetch("/api/setup/menu/validate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ csv: csvContent }),
      });
      const data = await res.json();
      setValidation(data);
      if (data.summary.invalid === 0 && data.duplicates.length === 0) {
        toast.success(`${data.summary.valid} items ready to import`);
      }
    } catch (err) {
      toast.error(String(err));
    } finally {
      setLoading(false);
    }
  };

  const handleImport = async () => {
    if (!outletId) {
      toast.error("Select an outlet");
      return;
    }
    if (!validation || validation.summary.invalid > 0) {
      toast.error("Fix validation errors first");
      return;
    }

    setLoading(true);
    try {
      const res = await fetch("/api/setup/menu/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ csv: csvContent, outletId }),
      });
      if (!res.ok) throw new Error(await res.text());
      const { categoriesCreated, itemsCreated } = await res.json();

      // Mark setup complete
      await fetch("/api/setup/complete", { method: "POST" });

      toast.success(`Imported ${itemsCreated} items in ${categoriesCreated} categories!`);
      router.push("/dashboard");
    } catch (err) {
      toast.error(String(err));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="max-w-2xl mx-auto p-6">
      <h1 className="text-3xl font-bold mb-6">Restaurant Setup</h1>

      <div className="space-y-6">
        <div>
          <label className="block font-semibold mb-2">Outlet ID</label>
          <input
            type="text"
            value={outletId}
            onChange={(e) => setOutletId(e.target.value)}
            placeholder="Paste outlet ID here"
            className="w-full p-2 border rounded"
          />
        </div>

        <div>
          <label className="block font-semibold mb-2">Menu CSV (category, item, price, isVeg)</label>
          <textarea
            value={csvContent}
            onChange={(e) => setCsvContent(e.target.value)}
            placeholder="Appetizers,Crisp Cajun Onion Rings,99,true"
            rows={10}
            className="w-full p-2 border rounded font-mono text-sm"
          />
        </div>

        <Button onClick={handleValidate} disabled={loading}>
          {loading ? "Validating..." : "Validate Menu"}
        </Button>

        {validation && (
          <div className="bg-gray-50 p-4 rounded">
            <p className="font-semibold">Validation Result</p>
            <p>Valid: {validation.summary.valid}</p>
            <p>Invalid: {validation.summary.invalid}</p>
            {validation.invalid.length > 0 && (
              <div className="mt-2 text-red-600 text-sm">
                {validation.invalid.map((err: any, i: number) => (
                  <div key={i}>
                    Row {err.row}: {err.error}
                  </div>
                ))}
              </div>
            )}
            {validation.duplicates.length > 0 && (
              <div className="mt-2 text-yellow-600 text-sm">
                Duplicates: {validation.duplicates.map((d: any) => d.itemName).join(", ")}
              </div>
            )}
          </div>
        )}

        <Button onClick={handleImport} disabled={loading || !validation} variant="primary">
          {loading ? "Importing..." : "Import Menu"}
        </Button>
      </div>
    </div>
  );
}
