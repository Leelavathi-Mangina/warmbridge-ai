import { useCallback, useEffect, useState } from "react";
import { ClipboardList, Package, Truck, CheckCircle, Plus } from "lucide-react";

import DashboardLayout from "../components/DashboardLayout";
import StatCard from "../components/StatCard";
import StatusBadge from "../components/StatusBadge";
import AIRequestAssistant from "../components/AIRequestAssistant";
import { apiRequest } from "../services/api";

const initialForm = {
  shelterId: "",
  itemType: "BLANKET",
  sizeCategory: "GENERAL",
  requiredQuantity: "",
  urgency: "MEDIUM",
  notes: "",
};

const inputClass =
  "w-full border border-slate-300 rounded-lg px-3 py-2 bg-white focus:outline-none focus:ring-2 focus:ring-teal-500";

export default function ShelterDashboard({ accessToken, onLogout }) {
  const [shelters, setShelters] = useState([]);
  const [requests, setRequests] = useState([]);
  const [form, setForm] = useState(initialForm);

  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  const [editingId, setEditingId] = useState(null);
  const [newQuantity, setNewQuantity] = useState("");
  const [editingVersion, setEditingVersion] = useState(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError("");

    try {
      const [profile, requestData] = await Promise.all([
        apiRequest("/me", accessToken),
        apiRequest("/requests", accessToken),
      ]);

      setShelters(profile.shelters);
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

  function applyAISuggestion(item) {
    if (submitting || loading) return;

    setForm((previous) => ({
      ...previous,
      itemType: item.itemType,
      sizeCategory: item.sizeCategory,
      requiredQuantity: String(item.quantity),
    }));

    setError("");
    setMessage(
      "AI suggestion applied. Select the shelter, review urgency and confirm the request.",
    );

    document.getElementById("create-resource-request")?.scrollIntoView({
      behavior: "smooth",
      block: "start",
    });
  }

  async function createRequest(event) {
    event.preventDefault();

    if (submitting || loading) return;

    setError("");
    setMessage("");

    const requiredQuantity = Number(form.requiredQuantity);

    if (
      !form.shelterId ||
      !Number.isInteger(requiredQuantity) ||
      requiredQuantity < 1 ||
      requiredQuantity > 100000
    ) {
      setError("Select a shelter and enter a valid quantity.");
      return;
    }

    setSubmitting(true);

    try {
      await apiRequest("/requests", accessToken, {
        method: "POST",
        body: JSON.stringify({
          ...form,
          requiredQuantity,
        }),
      });

      setMessage("Shelter request created successfully.");

      setForm((previous) => ({
        ...previous,
        requiredQuantity: "",
        notes: "",
      }));

      await loadData();
    } catch (err) {
      setError(
        `${err.message}. Refresh requests before retrying if the outcome is uncertain.`,
      );
    } finally {
      setSubmitting(false);
    }
  }

  function startEditing(request) {
    setEditingId(request.requestId);
    setNewQuantity(String(request.requiredQuantity));
    setEditingVersion(request.version);
    setError("");
    setMessage("");
  }

  function cancelEditing() {
    setEditingId(null);
    setNewQuantity("");
    setEditingVersion(null);
  }

  async function updateDemand(request) {
    if (submitting || loading) return;

    setError("");
    setMessage("");

    const requiredQuantity = Number(newQuantity);

    if (
      newQuantity.trim() === "" ||
      !Number.isInteger(requiredQuantity) ||
      requiredQuantity < request.deliveredQuantity ||
      requiredQuantity > 100000
    ) {
      setError(
        `Quantity must be an integer between ${request.deliveredQuantity} and 100000.`,
      );
      return;
    }

    setSubmitting(true);

    try {
      const result = await apiRequest(
        `/requests/${request.requestId}`,
        accessToken,
        {
          method: "PATCH",
          body: JSON.stringify({
            requiredQuantity,
            expectedVersion: editingVersion,
          }),
        },
      );

      if (result.reallocationRequired) {
        setMessage(
          `Demand updated. ${result.excessCommitment} excess committed items require resolution.`,
        );
      } else {
        setMessage("Shelter demand updated successfully.");
      }

      cancelEditing();
      await loadData();
    } catch (err) {
      if (err.status === 409) {
        cancelEditing();
        await loadData();
        setError(
          "Request changed. Review the latest quantities and try again.",
        );
      } else {
        setError(
          `${err.message}. Refresh before retrying if the outcome is uncertain.`,
        );
      }
    } finally {
      setSubmitting(false);
    }
  }

  function shelterName(id) {
    return shelters.find((shelter) => shelter.shelterId === id)?.name || id;
  }

  function calculateExcess(request) {
    if (request.status === "CANCELLED") {
      return request.committedQuantity;
    }

    return Math.max(
      0,
      request.committedQuantity -
        Math.max(0, request.requiredQuantity - request.deliveredQuantity),
    );
  }

  const totals = requests
    .filter((request) => request.status !== "CANCELLED")
    .reduce(
      (sum, request) => ({
        required: sum.required + request.requiredQuantity,
        committed: sum.committed + request.committedQuantity,
        delivered: sum.delivered + request.deliveredQuantity,
        remaining: sum.remaining + request.remainingQuantity,
      }),
      {
        required: 0,
        committed: 0,
        delivered: 0,
        remaining: 0,
      },
    );

  return (
    <DashboardLayout
      role="SHELTER"
      title="Shelter Dashboard"
      description="Request winter essentials and manage changing shelter needs."
      onLogout={onLogout}
      onRefresh={loadData}
      loading={loading || submitting}
    >
      {error && (
        <div
          role="alert"
          className="mb-5 rounded-xl bg-red-50 border border-red-200 p-4 text-red-700"
        >
          {error}
        </div>
      )}

      {message && (
        <div
          role="status"
          className="mb-5 rounded-xl bg-green-50 border border-green-200 p-4 text-green-700"
        >
          {message}
        </div>
      )}

      {loading && (
        <p className="mb-5 text-sm text-slate-500">
          Refreshing shelter data...
        </p>
      )}

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <StatCard
          title="Required items"
          value={totals.required}
          icon={ClipboardList}
          description="Current total requirements"
        />

        <StatCard
          title="Committed items"
          value={totals.committed}
          icon={Truck}
          description="Assigned but not delivered"
        />

        <StatCard
          title="Delivered items"
          value={totals.delivered}
          icon={CheckCircle}
          description="Delivery confirmed"
        />

        <StatCard
          title="Remaining demand"
          value={totals.remaining}
          icon={Package}
          description="Still awaiting allocation"
        />
      </div>

      <section className="mt-8 bg-white border border-slate-200 rounded-2xl p-6">
        <h3 className="text-xl font-bold">Assigned shelters</h3>

        <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4 mt-5">
          {shelters.map((shelter) => (
            <div
              key={shelter.shelterId}
              className="border border-slate-200 rounded-xl p-4"
            >
              <h4 className="font-semibold">{shelter.name}</h4>

              <p className="text-sm text-slate-500 mt-2">{shelter.address}</p>

              <p className="text-xs text-teal-700 mt-3">
                {shelter.verificationStatus}
              </p>
            </div>
          ))}
        </div>

        {!loading && !shelters.length && (
          <p className="text-slate-500 mt-4">
            No shelters assigned to your account.
          </p>
        )}
      </section>

      <AIRequestAssistant
        accessToken={accessToken}
        onApply={applyAISuggestion}
        disabled={loading || submitting}
      />

      <section
        id="create-resource-request"
        className="mt-8 bg-white border border-slate-200 rounded-2xl p-6 scroll-mt-6"
      >
        <h3 className="text-xl font-bold flex items-center gap-2">
          <Plus className="text-teal-700" />
          Create resource request
        </h3>

        <form
          onSubmit={createRequest}
          className="mt-6 grid sm:grid-cols-2 lg:grid-cols-3 gap-5"
        >
          <label className="space-y-2">
            <span className="text-sm font-medium">Shelter</span>

            <select
              name="shelterId"
              value={form.shelterId}
              onChange={updateField}
              className={inputClass}
              required
            >
              <option value="">Select shelter</option>

              {shelters.map((shelter) => (
                <option key={shelter.shelterId} value={shelter.shelterId}>
                  {shelter.name}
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
            <span className="text-sm font-medium">Required quantity</span>

            <input
              type="number"
              name="requiredQuantity"
              min="1"
              max="100000"
              step="1"
              value={form.requiredQuantity}
              onChange={updateField}
              className={inputClass}
              required
            />
          </label>

          <label className="space-y-2">
            <span className="text-sm font-medium">Urgency</span>

            <select
              name="urgency"
              value={form.urgency}
              onChange={updateField}
              className={inputClass}
            >
              <option value="LOW">Low</option>
              <option value="MEDIUM">Medium</option>
              <option value="HIGH">High</option>
            </select>
          </label>

          <label className="space-y-2 sm:col-span-2 lg:col-span-3">
            <span className="text-sm font-medium">
              Additional notes (optional)
            </span>

            <textarea
              name="notes"
              value={form.notes}
              onChange={updateField}
              maxLength={500}
              rows={3}
              className={inputClass}
              placeholder="Describe any additional requirements"
            />
          </label>

          <button
            type="submit"
            disabled={submitting || loading || !shelters.length}
            className="bg-teal-700 hover:bg-teal-800 text-white rounded-lg px-5 py-3 font-semibold disabled:opacity-50"
          >
            {submitting ? "Processing..." : "Create request"}
          </button>
        </form>
      </section>

      <section className="mt-8 bg-white border border-slate-200 rounded-2xl p-6">
        <h3 className="text-xl font-bold">Shelter requests</h3>

        <p className="text-sm text-slate-500 mt-2">
          Update requirements whenever shelter needs change.
        </p>

        <div className="space-y-5 mt-6">
          {requests.map((request) => {
            const excess = calculateExcess(request);

            return (
              <article
                key={request.requestId}
                className="border border-slate-200 rounded-xl p-5"
              >
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h4 className="font-bold text-lg">
                      {shelterName(request.shelterId)}
                    </h4>

                    <p className="text-sm text-slate-500">
                      {request.itemType} · {request.sizeCategory}
                    </p>
                  </div>

                  <div className="flex gap-2">
                    <StatusBadge status={request.urgency} />
                    <StatusBadge status={request.status} />
                  </div>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mt-5">
                  {[
                    ["Required", request.requiredQuantity],
                    ["Committed", request.committedQuantity],
                    ["Delivered", request.deliveredQuantity],
                    ["Remaining", request.remainingQuantity],
                  ].map(([label, value]) => (
                    <div key={label} className="bg-slate-50 rounded-lg p-3">
                      <p className="text-xs text-slate-500">{label}</p>

                      <p className="text-xl font-bold mt-1">{value}</p>
                    </div>
                  ))}
                </div>

                {request.notes && (
                  <p className="text-sm text-slate-600 mt-4">
                    Notes: {request.notes}
                  </p>
                )}

                {excess > 0 && (
                  <div className="mt-4 bg-amber-50 border border-amber-200 rounded-lg p-4 text-amber-800">
                    <p className="font-semibold">
                      {excess} excess committed items
                    </p>

                    <p className="text-sm mt-1">
                      Reserved items may need cancellation. Collected items may
                      require reallocation to another eligible shelter.
                    </p>
                  </div>
                )}

                {editingId === request.requestId ? (
                  <div className="mt-5 flex flex-wrap items-end gap-3">
                    <label className="space-y-2">
                      <span className="text-sm font-medium">
                        New required quantity
                      </span>

                      <input
                        type="number"
                        min={request.deliveredQuantity}
                        max="100000"
                        step="1"
                        value={newQuantity}
                        onChange={(event) => setNewQuantity(event.target.value)}
                        className={inputClass}
                        disabled={submitting}
                      />
                    </label>

                    <button
                      onClick={() => updateDemand(request)}
                      disabled={submitting || loading}
                      className="bg-teal-700 text-white rounded-lg px-4 py-2 disabled:opacity-50"
                    >
                      Save changes
                    </button>

                    <button
                      onClick={cancelEditing}
                      disabled={submitting}
                      className="border border-slate-300 rounded-lg px-4 py-2"
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  request.status !== "CANCELLED" && (
                    <button
                      onClick={() => startEditing(request)}
                      disabled={submitting || loading}
                      className="mt-5 border border-teal-700 text-teal-700 rounded-lg px-4 py-2 font-medium disabled:opacity-50"
                    >
                      Update demand
                    </button>
                  )
                )}

                <p className="text-xs text-slate-400 mt-4">
                  Record version: {request.version}
                </p>
              </article>
            );
          })}
        </div>

        {!requests.length && (
          <p className="text-center text-slate-500 py-8">
            {loading
              ? "Loading requests..."
              : "No resource requests created yet."}
          </p>
        )}
      </section>
    </DashboardLayout>
  );
}
