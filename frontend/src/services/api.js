const API_BASE_URL = import.meta.env.VITE_API_BASE_URL;

export async function apiRequest(
  path,
  accessToken,
  options = {}
) {
  const headers = {
    Accept: "application/json",
    ...options.headers,
  };

  if (options.body) {
    headers["Content-Type"] = "application/json";
  }

  if (accessToken) {
    headers.Authorization = `Bearer ${accessToken}`;
  }

  const response = await fetch(`${API_BASE_URL}${path}`, {
    ...options,
    headers,
  });

  const result = await response.json();

  if (!response.ok) {
    const error = new Error(
      result.error?.message ||
        result.message ||
        "API request failed"
    );

    error.status = response.status;
    error.code = result.error?.code;

    throw error;
  }

  return result.data;
}