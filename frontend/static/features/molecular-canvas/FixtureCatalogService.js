export class FixtureCatalogService {
  constructor({ baseUrl = "/static/fixtures/molecular" } = {}) { this.baseUrl = baseUrl.replace(/\/$/, ""); this.manifest = null; }

  async loadManifest({ signal } = {}) {
    if (this.manifest) return this.manifest;
    const response = await fetch(`${this.baseUrl}/manifest.json`, { cache: "no-store", signal });
    if (!response.ok) throw new Error(`Fixture manifest request failed: ${response.status}`);
    const payload = await response.json();
    if (!Array.isArray(payload.fixtures)) throw new TypeError("Fixture manifest is invalid");
    this.manifest = Object.freeze({ ...payload, fixtures: Object.freeze(payload.fixtures.map((item) => Object.freeze({ ...item }))) });
    return this.manifest;
  }

  async load(path, { signal } = {}) {
    const manifest = await this.loadManifest({ signal });
    const item = manifest.fixtures.find((fixture) => fixture.path === path);
    if (!item) throw new RangeError(`Unknown molecular fixture: ${path}`);
    const response = await fetch(`${this.baseUrl}/${path}`, { cache: "no-store", signal });
    if (!response.ok) throw new Error(`Fixture request failed: ${path} (${response.status})`);
    return Object.freeze({ sourceName: path.split("/").pop(), text: await response.text(), fixture: item });
  }
}
