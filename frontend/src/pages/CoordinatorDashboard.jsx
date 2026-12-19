
import { useCallback, useEffect, useState } from "react";
import {
  Package,
  Lock,
  Truck,
  CheckCircle,
  Plus,
} from "lucide-react";

import DashboardLayout from "../components/DashboardLayout";
import StatCard from "../components/StatCard";
import StatusBadge from "../components/StatusBadge";
import { apiRequest } from "../services/api";

const initialForm = {
  collectionPointId: "",
  itemType: "BLANKET",
  sizeCategory: "GENERAL",
  condition: "GOOD",
  quantity: "",
};

const inputClass =
  "w-full border border-slate-300 rounded-lg px-3 py-2 bg-white focus:outline-none focus:ring-2 focus:ring-teal-500";

export default function CoordinatorDashboard({
  accessToken,
  onLogout,
}) {
  const [points, setPoints] = useState([]);
  const [inventory, setInventory] = useState([]);
  const [shelters, setShelters] = useState([]);
  const [requests, setRequests] = useState([]);

  const [form, setForm] = useState(initialForm);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  const loadData = useCallback(async () => {
    setLoading(true);
    setError("");

    try {
      const [pointData, inventoryData, shelterData, requestData] =
        await Promise.all([
          apiRequest("/collection-points", accessToken),
          apiRequest("/inventory", accessToken),
          apiRequest("/shelters", accessToken),
          apiRequest("/requests", accessToken),
        ]);

      setPoints(pointData);
      setInventory(inventoryData);
      setShelters(shelterData);
      setRequests(requestData);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [accessToken]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  function updateField(event) {
    const { name, value } = event.target;

    setForm((previous) => ({
      ...previous,
      [name]: value,
    }));
  }

  async function addInventory(event) {
    event.preventDefault();

    if (submitting) return;

    setError("");
    setMessage("");

    const quantity = Number(form.quantity);

    if (
      !form.collectionPointId ||
      !Number.isInteger(quantity) ||
      quantity < 1 ||
      quantity > 100000
    ) {
      setError("Select a collection point and enter a valid quantity.");
      return;
    }

    setSubmitting(true);

    try {
      await apiRequest("/inventory", accessToken, {
        method: "POST",
        body: JSON.stringify({
          ...form,
          quantity,
        }),
      });

      setMessage("Donated inventory added successfully.");

      setForm((previous) => ({
        ...previous,
        quantity: "",
      }));

      await loadData();
    } catch (err) {
      setError(
        `${err.message}. Refresh inventory before retrying if the request outcome is uncertain.`
      );
    } finally {
      setSubmitting(false);
    }
  }

  const totals = inventory.reduce(
    (sum, item) => ({
      available: sum.available + item.availableQuantity,
      reserved: sum.reserved + item.reservedQuantity,
      inTransit: sum.inTransit + item.inTransitQuantity,
      delivered: sum.delivered + item.deliveredQuantity,
    }),
    {
      available: 0,
      reserved: 0,
      inTransit: 0,
      delivered: 0,
    }
  );

  function pointName(id) {
    return (
      points.find((point) => point.collectionPointId === id)?.name ||
      id
    );
  }

  function shelterName(id) {
    return (
      shelters.find((shelter) => shelter.shelterId === id)?.name ||
      id
    );
  }

  return (
    <DashboardLayout
      role="COORDINATOR"
      title="Coordinator Dashboard"
      description="Manage winter donations and monitor shelter requirements."
      onLogout={onLogout}
      onRefresh={loadData}
      loading={loading || submitting}
    >
      {error && (
        <div role="alert" className="mb-5 rounded-xl bg-red-50 border border-red-200 p-4 text-red-700">
          {error}
        </div>
      )}

      {message && (
        <div role="status" className="mb-5 rounded-xl bg-green-50 border border-green-200 p-4 text-green-700">
          {message}
        </div>
      )}

      {loading && (
        <p className="mb-5 text-sm text-slate-500">
          Refreshing dashboard data...
        </p>
      )}

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <StatCard
          title="Available stock"
          value={totals.available}
          icon={Package}
          description="Ready for reservation"
        />

        <StatCard
          title="Reserved stock"
          value={totals.reserved}
          icon={Lock}
          description="Claimed by volunteers"
        />

        <StatCard
          title="In transit"
          value={totals.inTransit}
          icon={Truck}
          description="Collected for delivery"
        />

        <StatCard
          title="Delivered"
          value={totals.delivered}
          icon={CheckCircle}
          description="Delivery confirmed"
        />
      </div>

      <section className="mt-8 bg-white border border-slate-200 rounded-2xl p-6">
        <h3 className="text-xl font-bold flex items-center gap-2">
          <Plus className="text-teal-700" />
          Add donated inventory
        </h3>

        <form
          onSubmit={addInventory}
          className="mt-6 grid sm:grid-cols-2 lg:grid-cols-3 gap-5"
        >
          <label className="space-y-2">
            <span className="text-sm font-medium">
              Collection point
            </span>

            <select
              name="collectionPointId"
              value={form.collectionPointId}
              onChange={updateField}
              className={inputClass}
              required
            >
              <option value="">Select collection point</option>

              {points.map((point) => (
                <option
                  key={point.collectionPointId}
                  value={point.collectionPointId}
                >
                  {point.name}
                </option>
              ))}
            </select>
          </label>

          <label className="space-y-2">
            <span className="text-sm font-medium">Item type</span>

            <select
              name="itemType"
              value={form.itemType}
              onChange={updateField}
              className={inputClass}
            >
              <option value="BLANKET">Blanket</option>
              <option value="JACKET">Jacket</option>
            </select>
          </label>

          <label className="space-y-2">
            <span className="text-sm font-medium">Size category</span>

            <select
              name="sizeCategory"
              value={form.sizeCategory}
              onChange={updateField}
              className={inputClass}
            >
              <option value="GENERAL">General</option>
              <option value="CHILD">Child</option>
              <option value="ADULT">Adult</option>
            </select>
          </label>

          <label className="space-y-2">
            <span className="text-sm font-medium">Condition</span>

            <select
              name="condition"
              value={form.condition}
              onChange={updateField}
              className={inputClass}
            >
              <option value="GOOD">Good</option>
              <option value="NEW">New</option>
            </select>
          </label>

          <label className="space-y-2">
            <span className="text-sm font-medium">Quantity</span>

            <input
              type="number"
              name="quantity"
              min="1"
              max="100000"
              step="1"
              value={form.quantity}
              onChange={updateField}
              className={inputClass}
              placeholder="Enter number of items"
              required
            />
          </label>

          <div className="flex items-end">
            <button
              type="submit"
              disabled={submitting || loading || !points.length}
              className="w-full bg-teal-700 hover:bg-teal-800 text-white rounded-lg px-5 py-3 font-semibold disabled:opacity-50"
            >
              {submitting ? "Adding..." : "Add inventory"}
            </button>
          </div>
        </form>
      </section>

      <section className="mt-8 bg-white border border-slate-200 rounded-2xl p-6">
        <h3 className="text-xl font-bold">
          Inventory overview
        </h3>

        <p className="mt-2 text-sm text-slate-500">
          Total stock = Available + Reserved + In transit + Delivered
        </p>

        <div className="overflow-x-auto mt-5">
          <table className="w-full text-sm text-left whitespace-nowrap">
            <thead className="bg-slate-100 text-slate-600">
              <tr>
                {[
                  "Collection point",
                  "Item",
                  "Size",
                  "Condition",
                  "Total",
                  "Available",
                  "Reserved",
                  "In transit",
                  "Delivered",
                  "Consistency",
                ].map((heading) => (
                  <th key={heading} className="p-3">
                    {heading}
                  </th>
                ))}
              </tr>
            </thead>

            <tbody>
              {inventory.map((item) => {
                const quantities = [
                  item.availableQuantity,
                  item.reservedQuantity,
                  item.inTransitQuantity,
                  item.deliveredQuantity,
                ];

                const consistent =
                  quantities.every(
                    (quantity) =>
                      Number.isInteger(quantity) && quantity >= 0
                  ) &&
                  quantities.reduce((sum, quantity) => sum + quantity, 0) ===
                    item.totalQuantity;

                return (
                  <tr
                    key={item.bundleId}
                    className="border-b border-slate-100"
                  >
                    <td className="p-3 font-medium">
                      {pointName(item.collectionPointId)}
                    </td>
                    <td className="p-3">{item.itemType}</td>
                    <td className="p-3">{item.sizeCategory}</td>
                    <td className="p-3">{item.condition}</td>
                    <td className="p-3 font-semibold">
                      {item.totalQuantity}
                    </td>
                    <td className="p-3 text-teal-700">
                      {item.availableQuantity}
                    </td>
                    <td className="p-3">{item.reservedQuantity}</td>
                    <td className="p-3">{item.inTransitQuantity}</td>
                    <td className="p-3">{item.deliveredQuantity}</td>
                    <td className="p-3">
                      <span
                        className={
                          consistent
                            ? "text-green-700 font-semibold"
                            : "text-red-700 font-semibold"
                        }
                      >
                        {consistent ? "Balanced" : "Mismatch"}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>

          {!inventory.length && (
            <p className="py-8 text-center text-slate-500">
              {loading ? "Loading inventory..." : "No donated inventory recorded yet."}
            </p>
          )}
        </div>
      </section>

      <section className="mt-8 bg-white border border-slate-200 rounded-2xl p-6">
        <h3 className="text-xl font-bold">
          Shelter demand overview
        </h3>

        <div className="overflow-x-auto mt-5">
          <table className="w-full text-sm text-left whitespace-nowrap">
            <thead className="bg-slate-100 text-slate-600">
              <tr>
                {[
                  "Shelter",
                  "Item",
                  "Size",
                  "Required",
                  "Committed",
                  "Delivered",
                  "Remaining",
                  "Excess",
                  "Urgency",
                  "Status",
                ].map((heading) => (
                  <th key={heading} className="p-3">
                    {heading}
                  </th>
                ))}
              </tr>
            </thead>

            <tbody>
              {requests.map((request) => {
                const excess = Math.max(
                  0,
                  request.committedQuantity -
                    Math.max(
                      0,
                      request.requiredQuantity -
                        request.deliveredQuantity
                    )
                );

                return (
                  <tr
                    key={request.requestId}
                    className="border-b border-slate-100"
                  >
                    <td className="p-3 font-medium">
                      {shelterName(request.shelterId)}
                    </td>
                    <td className="p-3">{request.itemType}</td>
                    <td className="p-3">{request.sizeCategory}</td>
                    <td className="p-3">{request.requiredQuantity}</td>
                    <td className="p-3">{request.committedQuantity}</td>
                    <td className="p-3">{request.deliveredQuantity}</td>
                    <td className="p-3">{request.remainingQuantity}</td>
                    <td className="p-3 text-amber-700 font-semibold">
                      {excess}
                    </td>
                    <td className="p-3">
                      <StatusBadge status={request.urgency} />
                    </td>
                    <td className="p-3">
                      <StatusBadge status={request.status} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>

          {!requests.length && (
            <p className="py-8 text-center text-slate-500">
              {loading ? "Loading requests..." : "No shelter requests recorded yet."}
            </p>
          )}
        </div>
      </section>
    </DashboardLayout>
  );
}
