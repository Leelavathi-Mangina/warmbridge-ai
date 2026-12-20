
import { useRef, useState } from "react";
import {
  Sparkles,
  AlertCircle,
  ShieldCheck,
  ArrowDown,
  LoaderCircle,
} from "lucide-react";

import { apiRequest } from "../services/api";

export default function AIRequestAssistant({
  accessToken,
  onApply,
  disabled = false,
}) {
  const [text, setText] = useState("");
  const [result, setResult] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  const operationLock = useRef(false);

  async function extractRequirements() {
    if (operationLock.current || disabled) return;

    setError("");
    setMessage("");
    setResult(null);

    const input = text.trim();

    if (input.length < 3 || input.length > 1000) {
      setError("Enter between 3 and 1000 characters.");
      return;
    }

    operationLock.current = true;
    setLoading(true);

    try {
      const response = await apiRequest(
        "/ai/extract-request",
        accessToken,
        {
          method: "POST",
          body: JSON.stringify({ text: input }),
        }
      );

      setResult(response);
    } catch (err) {
      setError(
        `${err.message}. You can continue using the manual request form.`
      );
    } finally {
      operationLock.current = false;
      setLoading(false);
    }
  }

  function applySuggestion(item) {
    if (loading || disabled) return;

    if (
      result?.requiresClarification ||
      item.quantity === null ||
      item.sizeCategory === "UNKNOWN"
    ) {
      return;
    }

    onApply(item);

    setMessage(
      "Suggestion copied to the request form. Review all fields before submitting."
    );
  }

  return (
    <section className="mt-8 rounded-2xl border border-teal-200 bg-white p-6">
      <div className="flex flex-wrap items-center gap-3">
        <Sparkles className="text-teal-700" />

        <h3 className="text-xl font-bold">
          AI-Assisted Request
        </h3>

        <span className="rounded-full bg-teal-50 px-3 py-1 text-xs font-medium text-teal-700">
          Gemini powered
        </span>
      </div>

      <p className="mt-3 text-sm text-slate-600">
        Describe your shelter's requirements in English,
        Telugu, or a mixture of both languages.
      </p>

      <p className="mt-2 text-xs text-slate-500">
        Enter resource requirements only. Do not include
        personal or confidential information.
      </p>

      <label className="mt-5 block">
        <span className="text-sm font-medium">
          Describe your requirements
        </span>

        <textarea
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            setResult(null);
            setError("");
            setMessage("");
          }}
          disabled={loading || disabled}
          maxLength={1000}
          rows={4}
          placeholder="Example: We need 20 blankets and 10 jackets for children."
          className="mt-2 w-full rounded-xl border border-slate-300 p-4 focus:outline-none focus:ring-2 focus:ring-teal-500 disabled:opacity-60"
        />
      </label>

      <div className="mt-1 text-right text-xs text-slate-500">
        {text.length}/1000 characters
      </div>

      <div className="mt-4 flex flex-wrap gap-3">
        <button
          type="button"
          onClick={extractRequirements}
          disabled={
            loading ||
            disabled ||
            text.trim().length < 3
          }
          className="flex items-center gap-2 rounded-lg bg-teal-700 px-5 py-3 font-semibold text-white hover:bg-teal-800 disabled:opacity-50"
        >
          {loading ? (
            <LoaderCircle
              size={18}
              className="animate-spin"
            />
          ) : (
            <Sparkles size={18} />
          )}

          {loading
            ? "Extracting requirements..."
            : "Extract requirements with AI"}
        </button>

        <button
          type="button"
          disabled={loading || disabled}
          onClick={() => {
            setText("");
            setResult(null);
            setError("");
            setMessage("");
          }}
          className="rounded-lg border border-slate-300 px-5 py-3 disabled:opacity-50"
        >
          Clear
        </button>
      </div>

      {error && (
        <div
          role="alert"
          className="mt-5 flex items-start gap-3 rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-700"
        >
          <AlertCircle size={20} />
          <p>{error}</p>
        </div>
      )}

      {result && (
        <div className="mt-6 space-y-4 border-t border-slate-200 pt-5">
          <div className="flex items-center gap-2 text-teal-700">
            <ShieldCheck size={20} />

            <h4 className="font-semibold">
              Human review required
            </h4>
          </div>

          <p className="text-sm text-slate-600">
            AI suggestions may be incorrect. Verify the
            item type, quantity and size before creating
            any request.
          </p>

          {result.requiresClarification && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-amber-800">
              <h4 className="font-semibold">
                Clarification required
              </h4>

              <ul className="mt-2 list-disc space-y-1 pl-5 text-sm">
                {result.clarificationQuestions.map(
                  (question, index) => (
                    <li key={index}>{question}</li>
                  )
                )}
              </ul>

              <p className="mt-3 text-sm">
                Update your description with the missing
                details and extract again, or use the
                manual request form.
              </p>
            </div>
          )}

          {result.unsupportedItems.length > 0 && (
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
              <h4 className="font-semibold">
                Unsupported items
              </h4>

              <p className="mt-2 text-sm text-slate-600">
                {result.unsupportedItems.join(", ")}
              </p>

              <p className="mt-2 text-xs text-slate-500">
                WarmBridge currently supports blankets
                and jackets only.
              </p>
            </div>
          )}

          <div className="grid gap-4 sm:grid-cols-2">
            {result.items.map((item, index) => {
              const canApply =
                !result.requiresClarification &&
                item.quantity !== null &&
                item.sizeCategory !== "UNKNOWN";

              return (
                <article
                  key={index}
                  className="rounded-xl border border-slate-200 p-4"
                >
                  <h4 className="font-semibold">
                    Suggestion {index + 1}
                  </h4>

                  <div className="mt-4 grid grid-cols-3 gap-2">
                    <div className="rounded-lg bg-slate-50 p-3">
                      <p className="text-xs text-slate-500">
                        Item
                      </p>
                      <p className="mt-1 text-sm font-bold">
                        {item.itemType}
                      </p>
                    </div>

                    <div className="rounded-lg bg-slate-50 p-3">
                      <p className="text-xs text-slate-500">
                        Quantity
                      </p>
                      <p className="mt-1 text-sm font-bold">
                        {item.quantity ?? "Unknown"}
                      </p>
                    </div>

                    <div className="rounded-lg bg-slate-50 p-3">
                      <p className="text-xs text-slate-500">
                        Size
                      </p>
                      <p className="mt-1 text-sm font-bold">
                        {item.sizeCategory}
                      </p>
                    </div>
                  </div>

                  <button
                    type="button"
                    disabled={!canApply || disabled || loading}
                    onClick={() => applySuggestion(item)}
                    className="mt-4 flex w-full items-center justify-center gap-2 rounded-lg border border-teal-700 px-3 py-2 text-sm font-medium text-teal-700 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <ArrowDown size={16} />
                    Use in request form
                  </button>
                </article>
              );
            })}
          </div>

          {!result.items.length && (
            <p className="text-sm text-slate-500">
              No supported resource suggestions found.
            </p>
          )}

          {message && (
            <p
              role="status"
              className="rounded-lg bg-green-50 p-3 text-sm text-green-700"
            >
              {message}
            </p>
          )}

          {result.metadata && (
            <div className="flex flex-wrap gap-x-5 gap-y-2 border-t border-slate-200 pt-4 text-xs text-slate-500">
              <span>
                Model: {result.metadata.model}
              </span>

              <span>
                Latency: {result.metadata.latencyMs} ms
              </span>

              <span>
                Tokens: {result.metadata.totalTokens ?? "N/A"}
              </span>
            </div>
          )}
        </div>
      )}

      <p className="mt-5 text-xs text-slate-500">
        AI does not automatically create requests, assign
        urgency, reserve resources or modify inventory.
      </p>
    </section>
  );
}
