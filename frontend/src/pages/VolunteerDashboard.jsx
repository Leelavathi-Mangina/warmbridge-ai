
import { useCallback, useEffect, useRef, useState } from "react";
import { Package, Truck, Lock, CheckCircle } from "lucide-react";

import DashboardLayout from "../components/DashboardLayout";
import StatCard from "../components/StatCard";
import StatusBadge from "../components/StatusBadge";
import { apiRequest } from "../services/api";

const inputClass =
  "w-full border border-slate-300 rounded-lg px-3 py-2 bg-white";

const primaryButton =
  "bg-teal-700 hover:bg-teal-800 text-white rounded-lg px-4 py-2 font-medium disabled:opacity-50";

const secondaryButton =
  "border border-slate-300 rounded-lg px-4 py-2 font-medium disabled:opacity-50";

const initialForm = {
  bundleId: "",
  requestId: "",
  quantity: "",
};

export default function VolunteerDashboard({
  accessToken,
  onLogout,
}) {
  const [points, setPoints] = useState([]);
  const [inventory, setInventory] = useState([]);
  const [shelters, setShelters] = useState([]);
  const [requests, setRequests] = useState([]);
  const [claims, setClaims] = useState([]);
  const [allocations, setAllocations] = useState({});

  const [form, setForm] = useState(initialForm);
  const [deliveryQuantities, setDeliveryQuantities] = useState({});
  const [plans, setPlans] = useState({});

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  const operationLock = useRef(false);
  const pendingKeys = useRef(new Map());
  const requestCache = useRef(new Map());

  // Load the current server state.
  const loadData = useCallback(async () => {
    setLoading(true);
    setError("");

    try {
      const [
        pointData,
        inventoryData,
        shelterData,
        requestData,
        claimData,
      ] = await Promise.all([
        apiRequest("/collection-points", accessToken),
        apiRequest("/inventory", accessToken),
        apiRequest("/shelters", accessToken),
        apiRequest("/requests", accessToken),
        apiRequest("/claims/me", accessToken),
      ]);

      const allocationEntries = await Promise.all(
        claimData.map(async (claim) => [
          claim.claimId,
          await apiRequest(
            `/claims/${claim.claimId}/allocations`,
            accessToken
          ),
        ])
      );

      requestData.forEach((request) => {
        requestCache.current.set(request.requestId, request);
      });

      setPoints(pointData);
      setInventory(inventoryData);
      setShelters(shelterData);
      setRequests(requestData);
      setClaims(claimData);
      setAllocations(Object.fromEntries(allocationEntries));

      // Recommendations must be refreshed after state changes.
      setPlans({});
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [accessToken]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  function pointName(id) {
    return points.find(
      (point) => point.collectionPointId === id
    )?.name || id;
  }

  function shelterName(id) {
    return shelters.find(
      (shelter) => shelter.shelterId === id
    )?.name || id;
  }

  function destinationName(requestId) {
    const request =
      requests.find((item) => item.requestId === requestId) ||
      requestCache.current.get(requestId);

    return request
      ? shelterName(request.shelterId)
      : `Request ${requestId}`;
  }

  const availableInventory = inventory.filter(
    (item) => item.availableQuantity > 0
  );

  const selectedBundle = availableInventory.find(
    (item) => item.bundleId === form.bundleId
  );

  const compatibleRequests = requests
    .filter(
      (request) =>
        selectedBundle &&
        request.status === "OPEN" &&
        request.remainingQuantity > 0 &&
        request.itemType === selectedBundle.itemType &&
        request.sizeCategory === selectedBundle.sizeCategory
    )
    .sort((a, b) => {
      const priority = { HIGH: 0, MEDIUM: 1, LOW: 2 };

      return (
        priority[a.urgency] - priority[b.urgency] ||
        a.createdAt.localeCompare(b.createdAt) ||
        a.requestId.localeCompare(b.requestId)
      );
    });

  const selectedRequest = compatibleRequests.find(
    (request) => request.requestId === form.requestId
  );

  const maxQuantity =
    selectedBundle && selectedRequest
      ? Math.min(
          selectedBundle.availableQuantity,
          selectedRequest.remainingQuantity,
          100000
        )
      : 0;

  // Reuse an idempotency key when retrying the same
  // operation after an uncertain network/server failure.
  async function postOperation(path, payload, useKey) {
    const body = payload === undefined
      ? undefined
      : JSON.stringify(payload);

    const signature = `${path}:${body || ""}`;
    const headers = {};

    if (useKey) {
      if (!pendingKeys.current.has(signature)) {
        pendingKeys.current.set(
          signature,
          crypto.randomUUID()
        );
      }

      headers["Idempotency-Key"] =
        pendingKeys.current.get(signature);
    }

    try {
      const result = await apiRequest(path, accessToken, {
        method: "POST",
        headers,
        ...(body !== undefined ? { body } : {}),
      });

      pendingKeys.current.delete(signature);

      return result;
    } catch (err) {
      // A definitive client error can be corrected.
      // Keep the key for uncertain server/network errors.
      if (err.status >= 400 && err.status < 500) {
        pendingKeys.current.delete(signature);
      }

      throw err;
    }
  }

  async function runAction(action, successMessage) {
    if (operationLock.current || loading) return;

    operationLock.current = true;
    setBusy(true);
    setError("");
    setMessage("");

    try {
      const result = await action();

      setMessage(
        typeof successMessage === "function"
          ? successMessage(result)
          : successMessage
      );

      await loadData();
    } catch (err) {
      if (err.status === 409) {
        await loadData();

        setError(
          `${err.message}. Review the refreshed data before retrying.`
        );
      } else {
        setError(
          `${err.message}. Refresh and verify the operation before retrying.`
        );
      }
    } finally {
      operationLock.current = false;
      setBusy(false);
    }
  }

  async function reserve(event) {
    event.preventDefault();

    const quantity = Number(form.quantity);

    if (
      !selectedBundle ||
      !selectedRequest ||
      !Number.isInteger(quantity) ||
      quantity < 1 ||
      quantity > maxQuantity
    ) {
      setError("Select compatible resources and a valid quantity.");
      return;
    }

    await runAction(
      async () => {
        const result = await postOperation(
          "/claims",
          {
            bundleId: form.bundleId,
            requestId: form.requestId,
            quantity,
          },
          true
        );

        setForm(initialForm);

        return result;
      },
      (result) =>
        result.replayed
          ? "Existing reservation recovered."
          : "Resources reserved successfully."
    );
  }

  function pickup(claim) {
    return runAction(
      () =>
        postOperation(
          `/claims/${claim.claimId}/pickup`,
          undefined,
          false
        ),
      "Physical pickup confirmed. Resources are now in transit."
    );
  }

  function cancel(claim) {
    if (!window.confirm("Release this reservation?")) return;

    return runAction(
      () =>
        postOperation(
          `/claims/${claim.claimId}/cancel`,
          undefined,
          false
        ),
      "Reservation cancelled. Reserved stock released."
    );
  }

  function deliver(claim, allocation) {
    const remaining =
      allocation.quantity - allocation.deliveredQuantity;

    const quantity = Number(
      deliveryQuantities[allocation.allocationId] ?? remaining
    );

    if (
      !Number.isInteger(quantity) ||
      quantity < 1 ||
      quantity > remaining
    ) {
      setError(`Enter a delivery quantity from 1 to ${remaining}.`);
      return;
    }

    if (!window.confirm(`Confirm physical delivery of ${quantity} items?`)) {
      return;
    }

    return runAction(
      async () => {
        const result = await postOperation(
          `/claims/${claim.claimId}/deliver`,
          {
            allocationId: allocation.allocationId,
            quantity,
          },
          true
        );

        setDeliveryQuantities((previous) => {
          const next = { ...previous };
          delete next[allocation.allocationId];
          return next;
        });

        return result;
      },
      "Delivery confirmed successfully."
    );
  }

  // Retrieve current excess and eligible destinations.
  async function checkReallocation(claim, allocation) {
    if (operationLock.current || loading) return;

    operationLock.current = true;
    setBusy(true);
    setError("");
    setMessage("");

    try {
      const plan = await apiRequest(
        `/claims/${claim.claimId}/reallocation-options?allocationId=${encodeURIComponent(
          allocation.allocationId
        )}`,
        accessToken
      );

      setPlans((previous) => ({
        ...previous,
        [allocation.allocationId]: plan,
      }));
    } catch (err) {
      setError(err.message);

      setPlans((previous) => {
        const next = { ...previous };
        delete next[allocation.allocationId];
        return next;
      });
    } finally {
      operationLock.current = false;
      setBusy(false);
    }
  }

  function reallocate(claim, allocation, plan, recommendation) {
    if (
      !window.confirm(
        `Transfer ${recommendation.quantity} items to ${recommendation.shelterName}?`
      )
    ) {
      return;
    }

    return runAction(
      async () => {
        const result = await postOperation(
          `/claims/${claim.claimId}/reallocate`,
          {
            sourceAllocationId: allocation.allocationId,
            destinationRequestId:
              recommendation.destinationRequestId,
            quantity: recommendation.quantity,
            expectedClaimVersion:
              plan.expectedClaimVersion,
            expectedAllocationVersion:
              plan.expectedAllocationVersion,
            expectedSourceVersion:
              plan.expectedSourceVersion,
            expectedDestinationVersion:
              recommendation.expectedDestinationVersion,
          },
          true
        );

        return result;
      },
      `Reallocated ${recommendation.quantity} items to ${recommendation.shelterName}. Refresh recommendations before another transfer.`
    );
  }

  const totals = claims.reduce(
    (sum, claim) => ({
      reserved:
        sum.reserved +
        (claim.status === "RESERVED" ? claim.quantity : 0),

      inTransit:
        sum.inTransit +
        (claim.status === "IN_TRANSIT"
          ? claim.quantity - claim.deliveredQuantity
          : 0),

      delivered:
        sum.delivered + claim.deliveredQuantity,
    }),
    { reserved: 0, inTransit: 0, delivered: 0 }
  );

  const disabled = busy || loading;

  return (
    <DashboardLayout
      role="VOLUNTEER"
      title="Volunteer Dashboard"
      description="Claim winter resources, coordinate pickups and deliver donations to shelters."
      onLogout={onLogout}
      onRefresh={loadData}
      loading={disabled}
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

      {disabled && (
        <p className="mb-4 text-sm text-slate-500">
          Processing latest server data...
        </p>
      )}

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <StatCard
          title="My claims"
          value={claims.length}
          icon={Package}
        />

        <StatCard
          title="Reserved items"
          value={totals.reserved}
          icon={Lock}
        />

        <StatCard
          title="In transit"
          value={totals.inTransit}
          icon={Truck}
        />

        <StatCard
          title="Delivered items"
          value={totals.delivered}
          icon={CheckCircle}
        />
      </div>

      {/* Available inventory */}

      <section className="mt-8 bg-white border border-slate-200 rounded-2xl p-6">
        <h3 className="text-xl font-bold">
          Available resources
        </h3>

        <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4 mt-5">
          {availableInventory.map((item) => (
            <article
              key={item.bundleId}
              className="border border-slate-200 rounded-xl p-4"
            >
              <h4 className="font-semibold">
                {pointName(item.collectionPointId)}
              </h4>

              <p className="text-sm text-slate-500 mt-2">
                {item.itemType} · {item.sizeCategory} · {item.condition}
              </p>

              <p className="text-3xl font-bold text-teal-700 mt-3">
                {item.availableQuantity}
              </p>

              <p className="text-xs text-slate-500">
                Items available
              </p>

              <button
                disabled={disabled}
                onClick={() =>
                  setForm({
                    bundleId: item.bundleId,
                    requestId: "",
                    quantity: "",
                  })
                }
                className={`${secondaryButton} mt-4 w-full`}
              >
                Select bundle
              </button>
            </article>
          ))}
        </div>

        {!availableInventory.length && (
          <p className="mt-5 text-slate-500">
            No available resources.
          </p>
        )}
      </section>

      {/* Open shelter demand */}

      <section className="mt-8 bg-white border border-slate-200 rounded-2xl p-6">
        <h3 className="text-xl font-bold">
          Open shelter requests
        </h3>

        <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4 mt-5">
          {requests.map((request) => (
            <article
              key={request.requestId}
              className="border border-slate-200 rounded-xl p-4"
            >
              <div className="flex justify-between gap-2">
                <h4 className="font-semibold">
                  {shelterName(request.shelterId)}
                </h4>

                <StatusBadge status={request.urgency} />
              </div>

              <p className="text-sm text-slate-500 mt-2">
                {request.itemType} · {request.sizeCategory}
              </p>

              <p className="text-2xl font-bold mt-3">
                {request.remainingQuantity}
              </p>

              <p className="text-xs text-slate-500">
                Items awaiting allocation
              </p>
            </article>
          ))}
        </div>

        {!requests.length && (
          <p className="mt-5 text-slate-500">
            No open requests with remaining demand.
          </p>
        )}
      </section>

      {/* Reservation form */}

      <section className="mt-8 bg-white border border-slate-200 rounded-2xl p-6">
        <h3 className="text-xl font-bold">
          Reserve resources
        </h3>

        <p className="text-sm text-slate-500 mt-2">
          Only matching item types and sizes can be reserved.
        </p>

        <form
          onSubmit={reserve}
          className="grid sm:grid-cols-2 gap-5 mt-5"
        >
          <label className="space-y-2">
            <span className="text-sm font-medium">
              Inventory bundle
            </span>

            <select
              value={form.bundleId}
              onChange={(event) =>
                setForm({
                  bundleId: event.target.value,
                  requestId: "",
                  quantity: "",
                })
              }
              className={inputClass}
              required
            >
              <option value="">Select inventory</option>

              {availableInventory.map((item) => (
                <option
                  key={item.bundleId}
                  value={item.bundleId}
                >
                  {pointName(item.collectionPointId)}
                  {" — "}
                  {item.itemType} / {item.sizeCategory}
                  {" — "}
                  {item.availableQuantity} available
                </option>
              ))}
            </select>
          </label>

          <label className="space-y-2">
            <span className="text-sm font-medium">
              Compatible shelter request
            </span>

            <select
              value={form.requestId}
              onChange={(event) =>
                setForm((previous) => ({
                  ...previous,
                  requestId: event.target.value,
                  quantity: "",
                }))
              }
              className={inputClass}
              disabled={!selectedBundle}
              required
            >
              <option value="">Select request</option>

              {compatibleRequests.map((request) => (
                <option
                  key={request.requestId}
                  value={request.requestId}
                >
                  {shelterName(request.shelterId)}
                  {" — "}
                  {request.urgency}
                  {" — "}
                  {request.remainingQuantity} needed
                </option>
              ))}
            </select>
          </label>

          <label className="space-y-2">
            <span className="text-sm font-medium">
              Reservation quantity
            </span>

            <input
              type="number"
              min="1"
              max={maxQuantity || 1}
              step="1"
              value={form.quantity}
              onChange={(event) =>
                setForm((previous) => ({
                  ...previous,
                  quantity: event.target.value,
                }))
              }
              className={inputClass}
              disabled={!maxQuantity}
              required
            />

            <p className="text-xs text-slate-500">
              Maximum reservable quantity: {maxQuantity}
            </p>
          </label>

          <div className="flex items-end">
            <button
              type="submit"
              disabled={disabled || !maxQuantity}
              className={`${primaryButton} w-full`}
            >
              Reserve resources
            </button>
          </div>
        </form>
      </section>

      {/* Claim lifecycle */}

      <section className="mt-8 bg-white border border-slate-200 rounded-2xl p-6">
        <h3 className="text-xl font-bold">My claims</h3>

        <div className="space-y-5 mt-5">
          {claims.map((claim) => {
            const bundle = inventory.find(
              (item) => item.bundleId === claim.bundleId
            );

            const claimAllocations =
              allocations[claim.claimId] || [];

            const expired =
              Date.parse(claim.expiresAt) <= Date.now();

            return (
              <article
                key={claim.claimId}
                className="border border-slate-200 rounded-xl p-5"
              >
                <div className="flex flex-wrap justify-between gap-3">
                  <div>
                    <h4 className="font-bold text-lg">
                      {claim.quantity} {bundle?.itemType || "items"}
                    </h4>

                    <p className="text-sm text-slate-500">
                      Pickup: {bundle
                        ? pointName(bundle.collectionPointId)
                        : claim.bundleId}
                    </p>
                  </div>

                  <StatusBadge status={claim.status} />
                </div>

                <div className="grid grid-cols-2 gap-3 mt-4">
                  <div className="bg-slate-50 rounded-lg p-3">
                    <p className="text-xs text-slate-500">
                      Claimed quantity
                    </p>
                    <p className="text-xl font-bold">
                      {claim.quantity}
                    </p>
                  </div>

                  <div className="bg-slate-50 rounded-lg p-3">
                    <p className="text-xs text-slate-500">
                      Delivered quantity
                    </p>
                    <p className="text-xl font-bold">
                      {claim.deliveredQuantity}
                    </p>
                  </div>
                </div>

                {claim.status === "RESERVED" && (
                  <div className="mt-4">
                    <p className="text-sm text-slate-500">
                      Pickup deadline:{" "}
                      {new Date(claim.expiresAt).toLocaleString()}
                    </p>

                    {expired && (
                      <p className="mt-2 text-sm text-amber-700">
                        Pickup deadline passed. Cancel to release
                        the reserved stock.
                      </p>
                    )}

                    <div className="flex flex-wrap gap-3 mt-4">
                      <button
                        disabled={disabled || expired}
                        onClick={() => pickup(claim)}
                        className={primaryButton}
                      >
                        Confirm pickup
                      </button>

                      <button
                        disabled={disabled}
                        onClick={() => cancel(claim)}
                        className={secondaryButton}
                      >
                        Cancel reservation
                      </button>
                    </div>
                  </div>
                )}

                {/* Delivery allocations */}

                <h5 className="font-semibold mt-6 mb-3">
                  Delivery allocations
                </h5>

                <div className="space-y-3">
                  {claimAllocations.map((allocation) => {
                    const remaining =
                      allocation.quantity -
                      allocation.deliveredQuantity;

                    const plan = plans[allocation.allocationId];

                    return (
                      <div
                        key={allocation.allocationId}
                        className="bg-slate-50 border border-slate-200 rounded-xl p-4"
                      >
                        <div className="flex flex-wrap justify-between gap-2">
                          <h6 className="font-semibold break-all">
                            {destinationName(allocation.requestId)}
                          </h6>

                          <StatusBadge status={allocation.status} />
                        </div>

                        <div className="grid grid-cols-3 gap-3 mt-3 text-sm">
                          <div>
                            <p className="text-slate-500">
                              Allocated
                            </p>
                            <p className="font-bold">
                              {allocation.quantity}
                            </p>
                          </div>

                          <div>
                            <p className="text-slate-500">
                              Delivered
                            </p>
                            <p className="font-bold">
                              {allocation.deliveredQuantity}
                            </p>
                          </div>

                          <div>
                            <p className="text-slate-500">
                              Remaining
                            </p>
                            <p className="font-bold">
                              {remaining}
                            </p>
                          </div>
                        </div>

                        {claim.status === "IN_TRANSIT" &&
                          allocation.status === "ACTIVE" &&
                          remaining > 0 && (
                            <>
                              <div className="flex flex-wrap items-end gap-3 mt-4">
                                <label className="space-y-2">
                                  <span className="text-sm font-medium">
                                    Delivery quantity
                                  </span>

                                  <input
                                    type="number"
                                    min="1"
                                    max={remaining}
                                    step="1"
                                    value={
                                      deliveryQuantities[
                                        allocation.allocationId
                                      ] ?? remaining
                                    }
                                    onChange={(event) =>
                                      setDeliveryQuantities(
                                        (previous) => ({
                                          ...previous,
                                          [allocation.allocationId]:
                                            event.target.value,
                                        })
                                      )
                                    }
                                    className={`${inputClass} max-w-40`}
                                  />
                                </label>

                                <button
                                  disabled={disabled}
                                  onClick={() =>
                                    deliver(claim, allocation)
                                  }
                                  className={primaryButton}
                                >
                                  Confirm delivery
                                </button>

                                <button
                                  disabled={disabled}
                                  onClick={() =>
                                    checkReallocation(
                                      claim,
                                      allocation
                                    )
                                  }
                                  className={secondaryButton}
                                >
                                  Check demand changes
                                </button>
                              </div>

                              {/* Reallocation recommendations */}

                              {plan && (
                                <div className="mt-5 border border-amber-200 bg-amber-50 rounded-xl p-4">
                                  <h6 className="font-bold text-amber-900">
                                    Reallocation assessment
                                  </h6>

                                  <p className="mt-2 text-sm text-amber-800">
                                    Transferable excess:{" "}
                                    <strong>
                                      {plan.transferableQuantity}
                                    </strong>
                                  </p>

                                  <p className="text-sm text-amber-800">
                                    Proposed transfer:{" "}
                                    {plan.proposedQuantity}
                                  </p>

                                  <p className="text-sm text-amber-800">
                                    Unallocated excess:{" "}
                                    {plan.unallocatedExcess}
                                  </p>

                                  {plan.transferableQuantity === 0 && (
                                    <p className="mt-3 text-sm text-green-700">
                                      No excess detected for this allocation.
                                    </p>
                                  )}

                                  {plan.transferableQuantity > 0 &&
                                    !plan.recommendations.length && (
                                      <p className="mt-3 text-sm text-amber-800">
                                        No eligible alternative shelter found.
                                        Keep the resources in transit.
                                      </p>
                                    )}

                                  <div className="space-y-3 mt-4">
                                    {plan.recommendations.map(
                                      (recommendation) => (
                                        <div
                                          key={
                                            recommendation.destinationRequestId
                                          }
                                          className="bg-white rounded-lg border border-amber-200 p-4"
                                        >
                                          <div className="flex flex-wrap justify-between gap-2">
                                            <p className="font-semibold">
                                              {recommendation.shelterName}
                                            </p>

                                            <StatusBadge
                                              status={recommendation.urgency}
                                            />
                                          </div>

                                          <p className="text-sm mt-2">
                                            Recommended quantity:{" "}
                                            <strong>
                                              {recommendation.quantity}
                                            </strong>
                                          </p>

                                          <p className="text-sm text-slate-500 mt-1">
                                            Straight-line distance:{" "}
                                            {Number(
                                              recommendation.estimatedDistanceKm
                                            ).toFixed(2)} km
                                          </p>

                                          <button
                                            disabled={disabled}
                                            onClick={() =>
                                              reallocate(
                                                claim,
                                                allocation,
                                                plan,
                                                recommendation
                                              )
                                            }
                                            className={`${primaryButton} mt-3`}
                                          >
                                            Confirm reallocation
                                          </button>
                                        </div>
                                      )
                                    )}
                                  </div>

                                  <p className="text-xs text-slate-600 mt-4">
                                    Ranked by urgency, distance and
                                    request age. Recommendations do not
                                    reserve stock. Confirm one transfer
                                    at a time and refresh the plan.
                                  </p>
                                </div>
                              )}
                            </>
                          )}
                      </div>
                    );
                  })}
                </div>

                <p className="text-xs text-slate-400 mt-4">
                  Claim version: {claim.version}
                </p>
              </article>
            );
          })}
        </div>

        {!claims.length && (
          <p className="py-8 text-center text-slate-500">
            {loading ? "Loading claims..." : "No claims yet."}
          </p>
        )}
      </section>
    </DashboardLayout>
  );
}
