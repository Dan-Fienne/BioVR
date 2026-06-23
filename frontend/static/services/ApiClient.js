export class ApiError extends Error {
  constructor(message, { status = 0, code = "UNKNOWN", details = {}, requestId = null } = {}) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.details = Object.freeze({ ...details });
    this.requestId = requestId;
  }
}

function apiPrefix() {
  return document.querySelector('meta[name="provr-api-prefix"]')?.content || "/api/v1";
}

export class ApiClient {
  constructor({ prefix = apiPrefix() } = {}) {
    this.prefix = prefix.replace(/\/$/, "");
  }

  async request(path, { method = "GET", body = null, headers = {}, responseType = "json" } = {}) {
    const requestHeaders = new Headers(headers);
    let payload = body;
    if (body !== null && !(body instanceof FormData) && typeof body !== "string") {
      requestHeaders.set("Content-Type", "application/json");
      payload = JSON.stringify(body);
    }
    const response = await fetch(`${this.prefix}${path}`, {
      method,
      body: payload,
      headers: requestHeaders,
      credentials: "same-origin",
    });
    if (!response.ok) throw await this.#error(response);
    if (response.status === 204) return null;
    if (responseType === "text") return response.text();
    if (responseType === "blob") return response.blob();
    return response.json();
  }

  async #error(response) {
    const payload = await response.json().catch(() => null);
    const error = payload?.error;
    return new ApiError(error?.message || `Request failed (${response.status})`, {
      status: response.status,
      code: error?.code || "HTTP_ERROR",
      details: error?.details || {},
      requestId: error?.request_id || null,
    });
  }
}
