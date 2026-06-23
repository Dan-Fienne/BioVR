import { ApiClient, ApiError } from "./ApiClient.js";

function apiPrefix() {
  return document.querySelector('meta[name="provr-api-prefix"]')?.content || "/api/v1";
}

export class StructureApiClient {
  constructor({ api = new ApiClient(), prefix = apiPrefix() } = {}) {
    this.api = api;
    this.prefix = prefix.replace(/\/$/, "");
  }

  async list() {
    const payload = await this.api.request("/structures");
    return payload.structures;
  }

  async rename(id, filename) {
    return this.api.request(`/structures/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: { filename },
    });
  }

  async delete(id) {
    return this.api.request(`/structures/${encodeURIComponent(id)}`, { method: "DELETE" });
  }

  contentUrl(id) {
    return `${this.prefix}/structures/${encodeURIComponent(id)}/content`;
  }

  sourceUrl(id) {
    return `${this.prefix}/structures/${encodeURIComponent(id)}/source`;
  }

  async readText(id) {
    const response = await fetch(this.sourceUrl(id), {
      cache: "no-store",
      credentials: "same-origin",
      headers: { Accept: "text/plain" },
    });
    if (!response.ok) {
      const payload = await response.json().catch(() => null);
      const error = payload?.error;
      throw new ApiError(error?.message || `Request failed (${response.status})`, {
        status: response.status,
        code: error?.code || "HTTP_ERROR",
        details: error?.details || {},
        requestId: error?.request_id || null,
      });
    }
    return Object.freeze({
      text: await response.text(),
      sourceName: decodeURIComponent(response.headers.get("X-ProVR-Filename") || "structure.pdb"),
    });
  }

  upload(files, { onProgress = () => {} } = {}) {
    const form = new FormData();
    if (files.length !== 1) throw new TypeError("Upload exactly one structure per request");
    form.append("file", files[0], files[0].name);
    return new Promise((resolve, reject) => {
      const request = new XMLHttpRequest();
      request.open("POST", `${this.prefix}/structures`);
      request.withCredentials = true;
      request.responseType = "json";
      request.upload.addEventListener("progress", (event) => {
        if (!event.lengthComputable) return;
        onProgress(Math.round((event.loaded / event.total) * 100));
      });
      request.addEventListener("load", () => {
        if (request.status >= 200 && request.status < 300) {
          resolve(request.response?.structures || []);
          return;
        }
        const error = request.response?.error;
        reject(new ApiError(error?.message || `Upload failed (${request.status})`, {
          status: request.status,
          code: error?.code || "HTTP_ERROR",
          details: error?.details || {},
          requestId: error?.request_id || null,
        }));
      });
      request.addEventListener("error", () => reject(new ApiError("Network connection failed")));
      request.send(form);
    });
  }
}
