import { ApiClient } from "./ApiClient.js";

export class AuthApiClient {
  constructor({ api = new ApiClient() } = {}) {
    this.api = api;
  }

  session() {
    return this.api.request("/auth/session");
  }

  login({ username, password }) {
    return this.api.request("/auth/login", {
      method: "POST",
      body: { username, password },
    });
  }

  register({ username, password, passwordConfirmation }) {
    return this.api.request("/auth/register", {
      method: "POST",
      body: {
        username,
        password,
        password_confirmation: passwordConfirmation,
      },
    });
  }

  logout() {
    return this.api.request("/auth/logout", { method: "POST" });
  }
}
