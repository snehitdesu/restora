/**
 * Restaurant setup onboarding with menu import and staff creation
 * Owner-only, redirects to dashboard after completion
 */
"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/Button";
import { toast } from "@/components/ui/Toast";

interface RoleOption {
  role: string;
  rank: number;
  grantable: boolean;
}

interface RoleMatrix {
  roles: RoleOption[];
}

interface StaffMember {
  email: string;
  name: string;
  role: string;
  phone?: string;
  outletId?: string;
}

interface Recipe {
  id: string;
  name: string;
  menuItemId?: string;
  menuItemName?: string;
  latestStatus: string;
  latestVersion: number;
}

interface RecipeIngredient {
  ingredientName: string;
  qty: number;
  unit: string;
}

interface StockItem {
  ingredientName: string;
  quantity: number;
  unit: string;
  costPerUnit?: number;
  batchNo?: string;
}

export default function SetupPage() {
  const router = useRouter();
  const [tab, setTab] = useState<"menu" | "recipes" | "stock" | "staff" | "review">("menu");
  const [loading, setLoading] = useState(false);
  const [setupDone, setSetupDone] = useState(false);

  // Menu state
  const [csvContent, setCsvContent] = useState("");
  const [validation, setValidation] = useState<any>(null);
  const [outletId, setOutletId] = useState("");
  const [menuImported, setMenuImported] = useState(false);

  // Recipe state
  const [recipes, setRecipes] = useState<Recipe[]>([]);
  const [recipesLoaded, setRecipesLoaded] = useState(false);
  const [recipesApproved, setRecipesApproved] = useState(false);
  const [selectedRecipe, setSelectedRecipe] = useState<Recipe | null>(null);

  // Opening stock state
  const [stockItems, setStockItems] = useState<StockItem[]>([]);
  const [newStockItem, setNewStockItem] = useState<StockItem>({
    ingredientName: "",
    quantity: 0,
    unit: "kg",
  });
  const [stockValidation, setStockValidation] = useState<any>(null);
  const [stockImported, setStockImported] = useState(false);

  // Staff state
  const [roles, setRoles] = useState<RoleMatrix | null>(null);
  const [staffList, setStaffList] = useState<StaffMember[]>([]);
  const [newStaff, setNewStaff] = useState({ email: "", name: "", role: "", phone: "" });
  const [staffCreated, setStaffCreated] = useState(false);

  // Load available roles
  useEffect(() => {
    const loadRoles = async () => {
      try {
        const res = await fetch("/api/setup/roles");
        const data = await res.json();
        setRoles(data);
        // Default to MANAGER role
        if (data.roles.length > 0) {
          const managerRole = data.roles.find((r: RoleOption) => r.role === "MANAGER" && r.grantable);
          if (managerRole) {
            setNewStaff(prev => ({ ...prev, role: "MANAGER" }));
          }
        }
      } catch (err) {
        console.error("Failed to load roles:", err);
      }
    };
    loadRoles();
  }, []);

  // Load recipes when recipes tab is accessed
  const loadRecipes = async () => {
    if (recipesLoaded) return;
    setLoading(true);
    try {
      const res = await fetch("/api/setup/recipes");
      if (!res.ok) throw new Error("Failed to load recipes");
      const data = await res.json();
      setRecipes(data.recipes || []);
      setRecipesLoaded(true);
    } catch (err) {
      toast.error(`Failed to load recipes: ${err}`);
    } finally {
      setLoading(false);
    }
  };

  const handleRecipeApprove = async (recipeId: string) => {
    setLoading(true);
    try {
      const res = await fetch(`/api/setup/recipes/${recipeId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "APPROVED" }),
      });
      if (!res.ok) throw new Error(await res.text());
      toast.success("Recipe approved!");
      loadRecipes();
    } catch (err) {
      toast.error(String(err));
    } finally {
      setLoading(false);
    }
  };

  const handleSkipRecipes = () => {
    setRecipesApproved(true);
    setTab("stock");
  };

  const handleValidateStock = async () => {
    if (stockItems.length === 0) {
      toast.error("Add at least one stock item");
      return;
    }
    setLoading(true);
    try {
      const res = await fetch("/api/setup/opening-stock/validate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ items: stockItems }),
      });
      const data = await res.json();
      setStockValidation(data);
      if (data.summary.invalid === 0) {
        toast.success(`${data.summary.valid} items ready to import`);
      }
    } catch (err) {
      toast.error(String(err));
    } finally {
      setLoading(false);
    }
  };

  const handleImportStock = async () => {
    if (!stockValidation || stockValidation.summary.invalid > 0) {
      toast.error("Fix validation errors first");
      return;
    }
    setLoading(true);
    try {
      const res = await fetch("/api/setup/opening-stock", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ items: stockValidation.valid, outletId }),
      });
      if (!res.ok) throw new Error(await res.text());
      const { importedCount, totalValue } = await res.json();
      setStockImported(true);
      toast.success(`Imported ${importedCount} items, total value: ₹${totalValue}`);
      setTab("staff");
    } catch (err) {
      toast.error(String(err));
    } finally {
      setLoading(false);
    }
  };

  const handleAddStockItem = () => {
    if (!newStockItem.ingredientName || newStockItem.quantity <= 0) {
      toast.error("Fill in ingredient name and quantity");
      return;
    }
    setStockItems([...stockItems, newStockItem]);
    setNewStockItem({ ingredientName: "", quantity: 0, unit: "kg" });
    toast.success("Item added");
  };

  const handleRemoveStockItem = (idx: number) => {
    setStockItems(stockItems.filter((_, i) => i !== idx));
  };

  const handleAddStaff = () => {
    if (!newStaff.email || !newStaff.name || !newStaff.role) {
      toast.error("Fill in email, name, and role");
      return;
    }
    if (staffList.some(s => s.email === newStaff.email)) {
      toast.error("Staff member already added");
      return;
    }
    setStaffList([...staffList, { ...newStaff, outletId }]);
    setNewStaff({ email: "", name: "", role: roles?.roles[0]?.role || "", phone: "" });
    toast.success("Staff added to list");
  };

  const handleRemoveStaff = (email: string) => {
    setStaffList(staffList.filter(s => s.email !== email));
  };

  const handleValidateMenu = async () => {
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

  const handleImportMenu = async () => {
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
      setMenuImported(true);
      toast.success(`Imported ${itemsCreated} items in ${categoriesCreated} categories!`);
      setTab("staff");
    } catch (err) {
      toast.error(String(err));
    } finally {
      setLoading(false);
    }
  };

  const handleCreateStaff = async () => {
    if (staffList.length === 0) {
      toast.error("Add at least one staff member");
      return;
    }

    setLoading(true);
    try {
      const res = await fetch("/api/setup/staff", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ staff: staffList }),
      });
      if (!res.ok) throw new Error(await res.text());
      const result = await res.json();
      setStaffCreated(true);
      toast.success(`Created ${result.staffCreated} staff member(s)`);
      setTab("review");
    } catch (err) {
      toast.error(String(err));
    } finally {
      setLoading(false);
    }
  };

  const handleSkipStaff = () => {
    setStaffCreated(true);
    setTab("review");
  };

  const handleFinishSetup = async () => {
    setLoading(true);
    try {
      await fetch("/api/setup/complete", { method: "POST" });
      setSetupDone(true);
      toast.success("Setup complete!");
      setTimeout(() => router.push("/dashboard"), 1000);
    } catch (err) {
      toast.error(String(err));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="max-w-4xl mx-auto p-6">
      <h1 className="text-3xl font-bold mb-6">Restaurant Setup</h1>

      {/* Tab Navigation */}
      <div className="mb-8 flex gap-2 border-b overflow-x-auto">
        <button
          onClick={() => setTab("menu")}
          className={`px-4 py-2 font-medium whitespace-nowrap ${
            tab === "menu"
              ? "border-b-2 border-blue-600 text-blue-600"
              : "text-gray-600 hover:text-gray-900"
          }`}
        >
          Menu
        </button>
        <button
          onClick={() => {
            setTab("recipes");
            loadRecipes();
          }}
          disabled={!menuImported}
          className={`px-4 py-2 font-medium whitespace-nowrap ${
            !menuImported
              ? "text-gray-400 cursor-not-allowed"
              : tab === "recipes"
              ? "border-b-2 border-blue-600 text-blue-600"
              : "text-gray-600 hover:text-gray-900"
          }`}
        >
          Recipes
        </button>
        <button
          onClick={() => setTab("stock")}
          disabled={!menuImported || !recipesApproved}
          className={`px-4 py-2 font-medium whitespace-nowrap ${
            !menuImported || !recipesApproved
              ? "text-gray-400 cursor-not-allowed"
              : tab === "stock"
              ? "border-b-2 border-blue-600 text-blue-600"
              : "text-gray-600 hover:text-gray-900"
          }`}
        >
          Opening Stock
        </button>
        <button
          onClick={() => setTab("staff")}
          disabled={!menuImported || !stockImported}
          className={`px-4 py-2 font-medium whitespace-nowrap ${
            !menuImported || !stockImported
              ? "text-gray-400 cursor-not-allowed"
              : tab === "staff"
              ? "border-b-2 border-blue-600 text-blue-600"
              : "text-gray-600 hover:text-gray-900"
          }`}
        >
          Staff
        </button>
        <button
          onClick={() => setTab("review")}
          disabled={!menuImported || !staffCreated || !stockImported}
          className={`px-4 py-2 font-medium whitespace-nowrap ${
            !menuImported || !staffCreated || !stockImported
              ? "text-gray-400 cursor-not-allowed"
              : tab === "review"
              ? "border-b-2 border-blue-600 text-blue-600"
              : "text-gray-600 hover:text-gray-900"
          }`}
        >
          Review
        </button>
      </div>

      {/* Menu Tab */}
      {tab === "menu" && (
        <div className="space-y-6">
          <div>
            <label className="block font-semibold mb-2">Outlet ID</label>
            <input
              type="text"
              value={outletId}
              onChange={(e) => setOutletId(e.target.value)}
              placeholder="Paste outlet ID here"
              className="w-full p-2 border rounded"
              disabled={menuImported}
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
              disabled={menuImported}
            />
          </div>

          <Button onClick={handleValidateMenu} disabled={loading || menuImported}>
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

          <Button
            onClick={handleImportMenu}
            disabled={loading || !validation || menuImported}
            className="bg-blue-600 text-white px-6 py-2 rounded hover:bg-blue-700"
          >
            {loading ? "Importing..." : menuImported ? "Menu Imported" : "Import Menu"}
          </Button>
        </div>
      )}

      {/* Recipes Tab */}
      {tab === "recipes" && (
        <div className="space-y-6">
          <div className="bg-blue-50 p-4 rounded">
            <p className="text-sm text-blue-800">Review and approve recipes for menu items. Recipes must have ingredients and valid yield before approval.</p>
          </div>

          {recipes.length === 0 ? (
            <div className="bg-gray-50 p-8 rounded text-center">
              <p className="text-gray-600">No recipes found. You can add recipes through the recipes management page later.</p>
            </div>
          ) : (
            <div className="space-y-3">
              {recipes.map(recipe => (
                <div key={recipe.id} className="border rounded p-4 flex justify-between items-center">
                  <div className="flex-1">
                    <p className="font-medium">{recipe.menuItemName || recipe.name}</p>
                    <p className="text-sm text-gray-600">Status: {recipe.latestStatus}</p>
                  </div>
                  {recipe.latestStatus === "DRAFT" && (
                    <button
                      onClick={() => handleRecipeApprove(recipe.id)}
                      disabled={loading}
                      className="ml-4 bg-green-600 text-white px-4 py-2 rounded hover:bg-green-700 disabled:bg-gray-400"
                    >
                      {loading ? "Approving..." : "Approve"}
                    </button>
                  )}
                  {recipe.latestStatus === "APPROVED" && (
                    <span className="ml-4 text-green-600 font-medium">✓ Approved</span>
                  )}
                </div>
              ))}
            </div>
          )}

          <div className="flex gap-3">
            <button
              onClick={handleSkipRecipes}
              disabled={loading}
              className="flex-1 px-6 py-2 rounded border border-gray-300 hover:bg-gray-50"
            >
              {recipes.length === 0 ? "Skip & Continue" : "Continue"}
            </button>
          </div>
        </div>
      )}

      {/* Opening Stock Tab */}
      {tab === "stock" && (
        <div className="space-y-6">
          <div className="bg-blue-50 p-4 rounded">
            <p className="text-sm text-blue-800">Enter opening stock for your inventory. This initializes inventory levels without creating supplier liabilities.</p>
          </div>

          <div className="grid grid-cols-3 gap-4">
            <div>
              <label className="block font-semibold mb-2">Item Name</label>
              <input
                type="text"
                value={newStockItem.ingredientName}
                onChange={(e) => setNewStockItem({ ...newStockItem, ingredientName: e.target.value })}
                placeholder="e.g., Flour"
                className="w-full p-2 border rounded"
              />
            </div>
            <div>
              <label className="block font-semibold mb-2">Quantity</label>
              <input
                type="number"
                value={newStockItem.quantity}
                onChange={(e) => setNewStockItem({ ...newStockItem, quantity: parseFloat(e.target.value) })}
                placeholder="0"
                className="w-full p-2 border rounded"
                min="0"
                step="0.01"
              />
            </div>
            <div>
              <label className="block font-semibold mb-2">Unit</label>
              <select
                value={newStockItem.unit}
                onChange={(e) => setNewStockItem({ ...newStockItem, unit: e.target.value })}
                className="w-full p-2 border rounded"
              >
                <option>kg</option>
                <option>g</option>
                <option>liters</option>
                <option>ml</option>
                <option>units</option>
                <option>portions</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block font-semibold mb-2">Cost per Unit (optional)</label>
              <input
                type="number"
                value={newStockItem.costPerUnit || ""}
                onChange={(e) => setNewStockItem({ ...newStockItem, costPerUnit: e.target.value ? parseFloat(e.target.value) : undefined })}
                placeholder="0"
                className="w-full p-2 border rounded"
                min="0"
                step="0.01"
              />
            </div>
            <div>
              <label className="block font-semibold mb-2">Batch Number (optional)</label>
              <input
                type="text"
                value={newStockItem.batchNo || ""}
                onChange={(e) => setNewStockItem({ ...newStockItem, batchNo: e.target.value })}
                placeholder="e.g., BATCH-001"
                className="w-full p-2 border rounded"
              />
            </div>
          </div>

          <button
            onClick={handleAddStockItem}
            className="bg-green-600 text-white px-6 py-2 rounded hover:bg-green-700"
          >
            Add Item
          </button>

          {stockItems.length > 0 && (
            <div className="border rounded p-4">
              <h3 className="font-semibold mb-4">Opening Stock Items ({stockItems.length})</h3>
              <div className="space-y-2 text-sm max-h-64 overflow-y-auto">
                {stockItems.map((item, idx) => (
                  <div key={idx} className="flex justify-between items-center bg-gray-50 p-2 rounded">
                    <span>{item.ingredientName} - {item.quantity} {item.unit}</span>
                    <button
                      onClick={() => handleRemoveStockItem(idx)}
                      className="text-red-600 hover:text-red-800 ml-4"
                    >
                      Remove
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {stockValidation && (
            <div className="bg-gray-50 p-4 rounded">
              <p className="font-semibold">Validation Result</p>
              <p>Valid: {stockValidation.summary.valid}</p>
              <p>Invalid: {stockValidation.summary.invalid}</p>
              {stockValidation.invalid?.length > 0 && (
                <div className="mt-2 text-red-600 text-sm">
                  {stockValidation.invalid.map((err: any, i: number) => (
                    <div key={i}>{err.error}</div>
                  ))}
                </div>
              )}
            </div>
          )}

          <div className="flex gap-3">
            <button
              onClick={handleValidateStock}
              disabled={loading || stockItems.length === 0}
              className="flex-1 bg-blue-600 text-white px-6 py-2 rounded hover:bg-blue-700 disabled:bg-gray-400"
            >
              {loading ? "Validating..." : "Validate"}
            </button>
            <button
              onClick={handleImportStock}
              disabled={loading || !stockValidation || stockValidation.summary.invalid > 0 || stockImported}
              className="flex-1 bg-green-600 text-white px-6 py-2 rounded hover:bg-green-700 disabled:bg-gray-400"
            >
              {loading ? "Importing..." : stockImported ? "Imported" : "Import"}
            </button>
          </div>
        </div>
      )}

      {/* Staff Tab */}
      {tab === "staff" && (
        <div className="space-y-6">
          <div className="bg-blue-50 p-4 rounded">
            <p className="text-sm text-blue-800">Add staff members to your organization. You can add more later.</p>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block font-semibold mb-2">Email</label>
              <input
                type="email"
                value={newStaff.email}
                onChange={(e) => setNewStaff({ ...newStaff, email: e.target.value })}
                placeholder="staff@restaurant.local"
                className="w-full p-2 border rounded"
              />
            </div>
            <div>
              <label className="block font-semibold mb-2">Name</label>
              <input
                type="text"
                value={newStaff.name}
                onChange={(e) => setNewStaff({ ...newStaff, name: e.target.value })}
                placeholder="Full name"
                className="w-full p-2 border rounded"
              />
            </div>
            <div>
              <label className="block font-semibold mb-2">Role</label>
              <select
                value={newStaff.role}
                onChange={(e) => setNewStaff({ ...newStaff, role: e.target.value })}
                className="w-full p-2 border rounded"
              >
                <option value="">Select role...</option>
                {roles?.roles
                  .filter(r => r.grantable)
                  .sort((a, b) => b.rank - a.rank)
                  .map(r => (
                    <option key={r.role} value={r.role}>{r.role}</option>
                  ))}
              </select>
            </div>
            <div>
              <label className="block font-semibold mb-2">Phone (optional)</label>
              <input
                type="tel"
                value={newStaff.phone}
                onChange={(e) => setNewStaff({ ...newStaff, phone: e.target.value })}
                placeholder="+1 234 567 8900"
                className="w-full p-2 border rounded"
              />
            </div>
          </div>

          <Button onClick={handleAddStaff} className="bg-green-600 text-white px-6 py-2 rounded">
            Add Staff Member
          </Button>

          {staffList.length > 0 && (
            <div className="border rounded p-4">
              <h3 className="font-semibold mb-4">Staff to Create ({staffList.length})</h3>
              <div className="space-y-3">
                {staffList.map((staff, idx) => (
                  <div key={idx} className="flex justify-between items-center bg-gray-50 p-3 rounded">
                    <div>
                      <p className="font-medium">{staff.name}</p>
                      <p className="text-sm text-gray-600">{staff.email} • {staff.role}</p>
                    </div>
                    <button
                      onClick={() => handleRemoveStaff(staff.email)}
                      className="text-red-600 hover:text-red-800"
                    >
                      Remove
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="flex gap-3">
            <Button
              onClick={handleCreateStaff}
              disabled={loading || staffList.length === 0}
              className="bg-blue-600 text-white px-6 py-2 rounded hover:bg-blue-700 flex-1"
            >
              {loading ? "Creating..." : `Create ${staffList.length} Staff Member(s)`}
            </Button>
            <Button
              onClick={handleSkipStaff}
              disabled={loading}
              className="px-6 py-2 rounded border border-gray-300 hover:bg-gray-50"
            >
              Skip for Now
            </Button>
          </div>
        </div>
      )}

      {/* Review Tab */}
      {tab === "review" && (
        <div className="space-y-6">
          <div className="bg-green-50 p-4 rounded">
            <p className="text-sm text-green-800">Your restaurant is ready to go! Review the setup below.</p>
          </div>

          <div className="border rounded p-4">
            <h3 className="font-semibold mb-2">Menu</h3>
            <p className="text-gray-600">
              {menuImported ? "✓ Menu imported" : "Menu not imported"}
            </p>
          </div>

          <div className="border rounded p-4">
            <h3 className="font-semibold mb-2">Recipes</h3>
            <p className="text-gray-600">
              {recipesApproved ? "✓ Recipes reviewed" : "Recipes pending"}
            </p>
          </div>

          <div className="border rounded p-4">
            <h3 className="font-semibold mb-2">Opening Stock</h3>
            <p className="text-gray-600">
              {stockImported ? `✓ Opening stock imported (${stockItems.length} items)` : "Stock not configured"}
            </p>
          </div>

          <div className="border rounded p-4">
            <h3 className="font-semibold mb-2">Staff</h3>
            <p className="text-gray-600">
              {staffCreated ? `✓ ${staffList.length} staff member(s) created or skipped` : "Not configured"}
            </p>
          </div>

          <Button
            onClick={handleFinishSetup}
            disabled={loading || setupDone}
            className="w-full bg-blue-600 text-white px-6 py-2 rounded hover:bg-blue-700"
          >
            {loading ? "Finalizing..." : setupDone ? "Setup Complete" : "Complete Setup"}
          </Button>
        </div>
      )}
    </div>
  );
}
