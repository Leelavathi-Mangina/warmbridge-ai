import {
  HeartHandshake,
  LogOut,
  RefreshCw,
} from "lucide-react";

export default function DashboardLayout({
  role,
  title,
  description,
  onLogout,
  onRefresh,
  loading,
  children,
}) {
  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <header className="bg-white border-b border-slate-200">
        <div className="max-w-7xl mx-auto px-5 py-4 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="bg-teal-100 p-3 rounded-xl">
              <HeartHandshake className="text-teal-700" />
            </div>

            <div>
              <h1 className="text-xl font-bold">
                WarmBridge
                <span className="text-teal-700"> AI</span>
              </h1>

              <p className="text-xs text-slate-500">
                Winter donation coordination
              </p>
            </div>
          </div>

          <div className="flex items-center gap-4">
            <span className="bg-teal-50 text-teal-800 px-3 py-2 rounded-lg text-xs font-semibold">
              {role}
            </span>

            <button
              onClick={onLogout}
              className="flex items-center gap-2 text-sm text-red-600"
            >
              <LogOut size={18} />
              Sign out
            </button>
          </div>
        </div>
      </header>

      <main className="max-w-7xl mx-auto px-5 py-8">
        <div className="flex flex-wrap justify-between items-center gap-4 mb-8">
          <div>
            <h2 className="text-3xl font-bold">
              {title}
            </h2>

            <p className="text-slate-500 mt-2">
              {description}
            </p>
          </div>

          {onRefresh && (
            <button
              onClick={onRefresh}
              disabled={loading}
              className="flex items-center gap-2 border border-slate-200 bg-white px-4 py-2 rounded-lg disabled:opacity-50"
            >
              <RefreshCw
                size={17}
                className={loading ? "animate-spin" : ""}
              />
              Refresh
            </button>
          )}
        </div>

        {children}
      </main>

      <footer className="text-center text-sm text-slate-500 py-6">
        WarmBridge AI · Winter Hacks 2026
      </footer>
    </div>
  );
}