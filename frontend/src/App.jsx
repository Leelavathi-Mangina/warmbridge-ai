import { useAuth } from "react-oidc-context";
import { useState } from "react";
import {
  HeartHandshake,
  ShieldCheck,
  Package,
  Truck,
  Building2,
  LogOut,
} from "lucide-react";

import { apiRequest } from "./services/api.js";

import CoordinatorDashboard from "./pages/CoordinatorDashboard";

import ShelterDashboard from "./pages/ShelterDashboard";

import VolunteerDashboard from "./pages/VolunteerDashboard";

export default function App() {
  const auth = useAuth();

  const [profile, setProfile] = useState(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  async function verifyProfile() {
    setLoading(true);
    setError("");
    setProfile(null);

    try {
      const data = await apiRequest("/me", auth.user?.access_token);

      setProfile(data);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  async function logout() {
    const domain = import.meta.env.VITE_COGNITO_DOMAIN;
    const clientId = import.meta.env.VITE_COGNITO_CLIENT_ID;
    const logoutUri = import.meta.env.VITE_COGNITO_REDIRECT_URI;

    setProfile(null);
    setError("");

    await auth.removeUser();

    window.location.assign(
      `${domain}/logout?client_id=${encodeURIComponent(
        clientId,
      )}&logout_uri=${encodeURIComponent(logoutUri)}`,
    );
  }

  if (auth.isLoading) {
    return (
      <div className="min-h-screen grid place-items-center bg-slate-50">
        <p className="text-slate-600">Loading WarmBridge AI...</p>
      </div>
    );
  }

  if (auth.error) {
    return (
      <div className="min-h-screen grid place-items-center bg-slate-50 p-6">
        <div className="bg-white p-8 rounded-2xl shadow">
          <h2 className="text-xl font-bold text-red-600">
            Authentication error
          </h2>

          <p className="mt-3 text-slate-600">{auth.error.message}</p>

          <button
            onClick={() => auth.signinRedirect()}
            className="mt-5 bg-teal-700 text-white px-5 py-3 rounded-xl"
          >
            Try again
          </button>
        </div>
      </div>
    );
  }

  if (auth.isAuthenticated && profile?.role === "COORDINATOR") {
    return (
      <CoordinatorDashboard
        accessToken={auth.user.access_token}
        onLogout={logout}
      />
    );
  }

  if (auth.isAuthenticated && profile?.role === "SHELTER") {
    return (
      <ShelterDashboard
        accessToken={auth.user.access_token}
        onLogout={logout}
      />
    );
  }

  if (auth.isAuthenticated && profile?.role === "VOLUNTEER") {
    return (
      <VolunteerDashboard
        accessToken={auth.user.access_token}
        onLogout={logout}
      />
    );
  }

  if (auth.isAuthenticated) {
    return (
      <div className="min-h-screen bg-slate-50">
        <header className="bg-white border-b border-slate-200 p-5 flex justify-between items-center">
          <div className="flex items-center gap-3">
            <HeartHandshake className="text-teal-700" />
            <h1 className="font-bold text-xl">WarmBridge AI</h1>
          </div>

          <button
            onClick={logout}
            className="flex items-center gap-2 text-red-600"
          >
            <LogOut size={18} />
            Sign out
          </button>
        </header>

        <main className="max-w-4xl mx-auto p-6">
          <div className="bg-white rounded-2xl p-8 shadow-sm">
            <h2 className="text-2xl font-bold">Welcome to WarmBridge AI</h2>

            <p className="mt-2 text-green-700">Cognito login successful.</p>

            <button
              onClick={verifyProfile}
              disabled={loading}
              className="mt-6 bg-teal-700 text-white px-5 py-3 rounded-xl disabled:opacity-50"
            >
              {loading ? "Verifying..." : "Verify backend access"}
            </button>

            {error && <p className="mt-4 text-red-600">{error}</p>}

            {profile && (
              <div className="mt-6 bg-slate-100 p-5 rounded-xl">
                <p className="font-semibold text-green-700">
                  Backend authentication successful
                </p>

                <pre className="mt-3 text-sm whitespace-pre-wrap break-all">
                  {JSON.stringify(profile, null, 2)}
                </pre>
              </div>
            )}
          </div>
        </main>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
      <main className="max-w-3xl w-full text-center">
        <div className="inline-flex bg-teal-100 text-teal-700 p-5 rounded-3xl">
          <HeartHandshake size={48} />
        </div>

        <h1 className="mt-6 text-5xl font-bold text-slate-900">
          WarmBridge
          <span className="text-teal-700"> AI</span>
        </h1>

        <p className="mt-4 text-lg text-slate-600">
          Connecting winter donations to shelters through coordinated volunteer
          deliveries.
        </p>

        <div className="grid sm:grid-cols-3 gap-4 mt-10">
          {[
            {
              icon: Package,
              title: "Coordinator",
              description: "Manage donated inventory",
            },
            {
              icon: Building2,
              title: "Shelter",
              description: "Request essential supplies",
            },
            {
              icon: Truck,
              title: "Volunteer",
              description: "Claim and deliver donations",
            },
          ].map(({ icon: Icon, title, description }) => (
            <div
              key={title}
              className="bg-white rounded-2xl border border-slate-200 p-6"
            >
              <Icon className="mx-auto text-teal-700" size={30} />

              <h2 className="font-semibold mt-3">{title}</h2>

              <p className="text-sm text-slate-500 mt-2">{description}</p>
            </div>
          ))}
        </div>

        <button
          onClick={() => auth.signinRedirect()}
          className="mt-10 bg-teal-700 hover:bg-teal-800 text-white font-semibold px-10 py-4 rounded-xl"
        >
          Sign in to WarmBridge AI
        </button>

        <div className="mt-5 flex items-center justify-center gap-2 text-sm text-slate-500">
          <ShieldCheck size={17} />
          Secured with Amazon Cognito
        </div>
      </main>
    </div>
  );
}
