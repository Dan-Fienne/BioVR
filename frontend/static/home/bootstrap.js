import { ApiError } from "../services/ApiClient.js";
import { AuthApiClient } from "../services/AuthApiClient.js";
import { StructureApiClient } from "../services/StructureApiClient.js";
import { DirectVrLaunchCoordinator } from "./DirectVrLaunchCoordinator.js?v=0.15.8";
import { SnapshotOpenService } from "./SnapshotOpenService.js?v=0.15.8";

const root = document.querySelector("[data-home-root]");
if (!(root instanceof HTMLElement)) throw new Error("ProVR home root is missing");

const requireElement = (selector) => {
  const element = root.querySelector(selector);
  if (!(element instanceof HTMLElement)) throw new Error(`Required home element is missing: ${selector}`);
  return element;
};

const elements = Object.freeze({
  accountMenu: root.querySelector("[data-account-menu]"),
  accountInitial: requireElement("[data-account-initial]"),
  accountName: requireElement("[data-account-name]"),
  signOut: requireElement("[data-sign-out]"),
  startDesign: requireElement("[data-start-design]"),
  openSnapshot: requireElement("[data-open-snapshot]"),
  snapshotInput: requireElement("[data-snapshot-input]"),
  openUpload: requireElement("[data-open-upload]"),
  emptyUpload: requireElement("[data-empty-upload]"),
  uploadDialog: root.querySelector("[data-upload-dialog]"),
  uploadForm: root.querySelector("[data-upload-form]"),
  uploadInput: root.querySelector("[data-upload-input]"),
  uploadSubmit: requireElement("[data-upload-submit]"),
  uploadQueue: requireElement("[data-upload-queue]"),
  dropZone: requireElement("[data-drop-zone]"),
  loading: requireElement("[data-library-loading]"),
  grid: requireElement("[data-structure-grid]"),
  empty: requireElement("[data-empty-library]"),
  structureCount: requireElement("[data-structure-count]"),
  tools: requireElement("[data-library-tools]"),
  sortField: requireElement("[data-sort-field]"),
  search: root.querySelector("[data-search]"),
  sort: root.querySelector("[data-sort]"),
  renameDialog: root.querySelector("[data-rename-dialog]"),
  renameForm: root.querySelector("[data-rename-form]"),
  renameInput: root.querySelector("[data-rename-input]"),
  renameError: requireElement("[data-rename-error]"),
  deleteDialog: root.querySelector("[data-delete-dialog]"),
  deleteForm: root.querySelector("[data-delete-form]"),
  deleteFilename: requireElement("[data-delete-filename]"),
  deleteError: requireElement("[data-delete-error]"),
  toast: requireElement("[data-toast]"),
});

for (const key of ["uploadInput", "snapshotInput", "search", "sort", "renameInput"]) {
  if (!(elements[key] instanceof HTMLInputElement) && !(elements[key] instanceof HTMLSelectElement)) {
    throw new Error(`Invalid home control: ${key}`);
  }
}
for (const key of ["uploadDialog", "renameDialog", "deleteDialog"]) {
  if (!(elements[key] instanceof HTMLDialogElement)) throw new Error(`Invalid dialog: ${key}`);
}
for (const key of ["uploadForm", "renameForm", "deleteForm"]) {
  if (!(elements[key] instanceof HTMLFormElement)) throw new Error(`Invalid form: ${key}`);
}
if (!(elements.accountMenu instanceof HTMLDetailsElement)) throw new Error("Invalid account menu");

const auth = new AuthApiClient();
const structuresApi = new StructureApiClient();
const snapshotOpen = new SnapshotOpenService();
const directVr = new DirectVrLaunchCoordinator({ structuresApi });
let structures = [];
let selectedFiles = [];
let renameTarget = null;
let deleteTarget = null;
let toastTimer = null;

function showToast(message) {
  elements.toast.textContent = message;
  elements.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { elements.toast.hidden = true; }, 3200);
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let unit = units[0];
  for (let index = 1; value >= 1024 && index < units.length; index += 1) {
    value /= 1024;
    unit = units[index];
  }
  return `${value >= 10 ? value.toFixed(1) : value.toFixed(2)} ${unit}`;
}

function formatDate(value) {
  const date = new Date(value);
  const today = new Date();
  const sameDay = date.toDateString() === today.toDateString();
  if (sameDay) return `Today at ${date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
  return date.toLocaleDateString([], { year: "numeric", month: "short", day: "numeric" });
}

function formatType(value) {
  const normalized = String(value || "structure").toLocaleUpperCase();
  if (normalized === "MMCIF") return "CIF";
  if (normalized === "ENT") return "PDB";
  return normalized;
}

function createActionButton(label, action, item, className = "") {
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = label;
  if (className) button.className = className;
  button.addEventListener("click", () => action(item));
  return button;
}

const SVG_NAMESPACE = "http://www.w3.org/2000/svg";

function createSvgElement(name, attributes = {}) {
  const element = document.createElementNS(SVG_NAMESPACE, name);
  for (const [attribute, value] of Object.entries(attributes)) {
    element.setAttribute(attribute, String(value));
  }
  return element;
}

function createOpenInVrIcon() {
  const icon = createSvgElement("svg", {
    viewBox: "0 0 24 24",
    "aria-hidden": "true",
    class: "open-structure-icon",
  });
  icon.append(
    createSvgElement("path", {
      d: "M4.5 10.25A2.25 2.25 0 0 1 6.75 8h10.5a2.25 2.25 0 0 1 2.25 2.25v3.5A2.25 2.25 0 0 1 17.25 16h-2.4l-1.35-1.75h-3L9.15 16h-2.4a2.25 2.25 0 0 1-2.25-2.25z",
    }),
    createSvgElement("circle", { cx: "8.25", cy: "12", r: "1.1" }),
    createSvgElement("circle", { cx: "15.75", cy: "12", r: "1.1" }),
  );
  return icon;
}

function createMoreIcon() {
  const icon = createSvgElement("svg", {
    viewBox: "0 0 16 4",
    "aria-hidden": "true",
    class: "more-actions-icon",
  });
  for (const cx of [2, 8, 14]) {
    icon.append(createSvgElement("circle", { cx, cy: "2", r: "1.15" }));
  }
  return icon;
}

function closeStructureMenus(except = null) {
  for (const menu of elements.grid.querySelectorAll("details.structure-menu[open]")) {
    if (menu !== except) menu.removeAttribute("open");
  }
}

function launchBlankDesign() {
  if (directVr.active) return;
  void directVr.launchBlankDesign(elements.startDesign).catch((error) => {
    showToast(error instanceof Error ? error.message : "Unable to start a blank Design VR scene.");
  });
}

function openSnapshotPicker() {
  if (directVr.active) return;
  elements.snapshotInput.value = "";
  elements.snapshotInput.click();
}

function handleSnapshotSelection() {
  const file = elements.snapshotInput.files?.[0];
  elements.snapshotInput.value = "";
  if (!file) return;
  void directVr.launchSnapshot(file, elements.openSnapshot, snapshotOpen).catch((error) => {
    showToast(error instanceof Error ? error.message : "Unable to open snapshot in VR.");
  });
}

function render() {
  const query = elements.search.value.trim().toLocaleLowerCase();
  const sort = elements.sort.value;
  const visible = structures.filter((item) => item.filename.toLocaleLowerCase().includes(query));
  visible.sort((left, right) => {
    if (sort === "name") return left.filename.localeCompare(right.filename, undefined, { sensitivity: "base" });
    if (sort === "size") return right.file_size - left.file_size;
    return new Date(right.created_at) - new Date(left.created_at);
  });

  const fragment = document.createDocumentFragment();
  for (const item of visible) {
    const card = document.createElement("article");
    card.className = "structure-card";

    const header = document.createElement("div");
    header.className = "structure-card-header";

    const typeMark = document.createElement("span");
    typeMark.className = "file-mark";
    typeMark.textContent = formatType(item.file_format);
    typeMark.setAttribute("aria-hidden", "true");

    const copy = document.createElement("div");
    copy.className = "structure-copy";
    const name = document.createElement("h3");
    name.textContent = item.filename;
    name.title = item.filename;
    const metadata = document.createElement("p");
    metadata.textContent = `${formatType(item.file_format)} · ${formatBytes(item.file_size)} · ${formatDate(item.created_at)}`;
    copy.append(name, metadata);
    header.append(typeMark, copy);

    const actions = document.createElement("div");
    actions.className = "structure-card-actions";
    const open = document.createElement("button");
    open.type = "button";
    open.className = "open-structure";
    open.dataset.openInVr = "";
    open.setAttribute("aria-label", `Open ${item.filename} in VR`);
    const openLabel = document.createElement("span");
    openLabel.dataset.openInVrLabel = "";
    openLabel.textContent = "Open in VR";
    open.append(createOpenInVrIcon(), openLabel);
    const prepareVrStructure = () => { void directVr.prepare(item).catch(() => {}); };
    open.addEventListener("pointerenter", prepareVrStructure, { once: true });
    open.addEventListener("focus", prepareVrStructure, { once: true });
    open.addEventListener("click", () => {
      closeStructureMenus();
      void directVr.launch(item, open).catch((error) => {
        showToast(error instanceof Error ? error.message : "Unable to enter VR.");
      });
    });

    const menu = document.createElement("details");
    menu.className = "structure-menu";
    menu.addEventListener("toggle", () => {
      if (menu.open) closeStructureMenus(menu);
    });
    const summary = document.createElement("summary");
    summary.setAttribute("aria-label", `More actions for ${item.filename}`);
    summary.append(createMoreIcon());
    const popover = document.createElement("div");
    popover.className = "structure-popover";
    popover.append(
      createActionButton("Rename", openRename, item),
      Object.assign(document.createElement("a"), {
        href: structuresApi.contentUrl(item.id),
        textContent: "Download Original",
        download: item.filename,
      }),
      createActionButton("Delete", openDelete, item, "delete-action"),
    );
    menu.append(summary, popover);
    actions.append(open, menu);
    card.append(header, actions);
    fragment.append(card);
  }

  elements.grid.replaceChildren(fragment);
  elements.loading.hidden = true;
  elements.empty.hidden = structures.length !== 0;
  elements.tools.hidden = structures.length === 0;
  elements.sortField.hidden = structures.length < 10;
  elements.structureCount.hidden = structures.length === 0;
  elements.structureCount.textContent = String(structures.length);

  if (structures.length > 0 && visible.length === 0) {
    const noResults = document.createElement("p");
    noResults.className = "loading-state";
    noResults.textContent = "No structures match your search.";
    elements.grid.append(noResults);
  }
}

async function loadStructures() {
  try {
    structures = await structuresApi.list();
    render();
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      location.replace("/");
      return;
    }
    elements.loading.textContent = error instanceof Error ? error.message : "Unable to load structures.";
  }
}

function openUpload() {
  selectedFiles = [];
  elements.uploadInput.value = "";
  elements.uploadQueue.replaceChildren();
  elements.uploadSubmit.disabled = true;
  elements.uploadDialog.showModal();
}

function acceptFiles(files) {
  const accepted = [...files].filter((file) => /\.(pdb|ent|cif|mmcif)$/i.test(file.name));
  selectedFiles = accepted;
  elements.uploadSubmit.disabled = accepted.length === 0;
  const fragment = document.createDocumentFragment();
  for (const file of accepted) {
    const row = document.createElement("div");
    row.className = "upload-row";
    row.dataset.fileName = file.name;
    const title = document.createElement("strong");
    title.textContent = file.name;
    const status = document.createElement("span");
    status.textContent = formatBytes(file.size);
    const progress = document.createElement("div");
    progress.className = "upload-progress";
    progress.append(document.createElement("i"));
    row.append(title, status, progress);
    fragment.append(row);
  }
  elements.uploadQueue.replaceChildren(fragment);
  if (accepted.length !== files.length) showToast("Only PDB, ENT, CIF, and mmCIF files can be uploaded.");
}

async function uploadSelected(event) {
  if (event.submitter?.value === "cancel") return;
  event.preventDefault();
  if (selectedFiles.length === 0) return;
  elements.uploadSubmit.disabled = true;
  let uploadedCount = 0;
  try {
    for (const file of selectedFiles) {
      const row = [...elements.uploadQueue.children].find((item) => item.dataset.fileName === file.name);
      const status = row?.querySelector("span");
      const progress = row?.querySelector("i");
      if (status) status.textContent = "Uploading…";
      const created = await structuresApi.upload([file], {
        onProgress: (percent) => {
          if (progress) progress.style.width = `${percent}%`;
          if (status) status.textContent = `Uploading · ${percent}%`;
        },
      });
      uploadedCount += created.length;
      if (progress) progress.style.width = "100%";
      if (status) status.textContent = created[0]?.filename === file.name
        ? "Ready"
        : `Ready as ${created[0]?.filename || file.name}`;
    }
    await loadStructures();
    showToast(uploadedCount === 1 ? "Structure uploaded." : `${uploadedCount} structures uploaded.`);
    setTimeout(() => elements.uploadDialog.close(), 450);
  } catch (error) {
    showToast(error instanceof Error ? error.message : "Upload failed.");
  } finally {
    elements.uploadSubmit.disabled = false;
  }
}

function openRename(item) {
  closeStructureMenus();
  renameTarget = item;
  elements.renameInput.value = item.filename;
  elements.renameError.textContent = "";
  elements.renameDialog.showModal();
  elements.renameInput.focus();
  elements.renameInput.select();
}

async function rename(event) {
  if (event.submitter?.value === "cancel") return;
  event.preventDefault();
  if (!renameTarget) return;
  elements.renameError.textContent = "";
  try {
    const updated = await structuresApi.rename(renameTarget.id, elements.renameInput.value);
    const index = structures.findIndex((item) => item.id === updated.id);
    if (index >= 0) structures[index] = updated;
    elements.renameDialog.close();
    showToast(updated.filename === elements.renameInput.value
      ? "Structure renamed."
      : `Structure renamed to ${updated.filename}.`);
    render();
  } catch (error) {
    elements.renameError.textContent = error instanceof Error ? error.message : "Rename failed.";
  }
}

function openDelete(item) {
  closeStructureMenus();
  deleteTarget = item;
  elements.deleteFilename.textContent = item.filename;
  elements.deleteError.textContent = "";
  elements.deleteDialog.showModal();
}

async function deleteStructure(event) {
  if (event.submitter?.value === "cancel") return;
  event.preventDefault();
  if (!deleteTarget) return;
  elements.deleteError.textContent = "";
  try {
    await structuresApi.delete(deleteTarget.id);
    structures = structures.filter((item) => item.id !== deleteTarget.id);
    elements.deleteDialog.close();
    showToast("Structure deleted.");
    render();
  } catch (error) {
    elements.deleteError.textContent = error instanceof Error ? error.message : "Delete failed.";
  }
}

async function signOut() {
  await directVr.dispose();
  try { await auth.logout(); } finally { location.replace("/"); }
}

elements.signOut.addEventListener("click", signOut);
elements.startDesign.addEventListener("click", launchBlankDesign);
elements.openSnapshot.addEventListener("click", openSnapshotPicker);
elements.snapshotInput.addEventListener("change", handleSnapshotSelection);
elements.openUpload.addEventListener("click", openUpload);
elements.emptyUpload.addEventListener("click", openUpload);
elements.uploadInput.addEventListener("change", () => acceptFiles(elements.uploadInput.files || []));
elements.uploadForm.addEventListener("submit", uploadSelected);
elements.search.addEventListener("input", render);
elements.sort.addEventListener("change", render);
elements.renameForm.addEventListener("submit", rename);
elements.deleteForm.addEventListener("submit", deleteStructure);
for (const type of ["dragenter", "dragover"]) {
  elements.dropZone.addEventListener(type, (event) => {
    event.preventDefault();
    elements.dropZone.dataset.dragging = "true";
  });
}
for (const type of ["dragleave", "drop"]) {
  elements.dropZone.addEventListener(type, (event) => {
    event.preventDefault();
    elements.dropZone.dataset.dragging = "false";
  });
}
elements.dropZone.addEventListener("drop", (event) => acceptFiles(event.dataTransfer?.files || []));

document.addEventListener("click", (event) => {
  const target = event.target;
  if (!(target instanceof Node)) return;
  if (!elements.accountMenu.contains(target)) elements.accountMenu.removeAttribute("open");
  if (!elements.grid.contains(target)) closeStructureMenus();
});
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  elements.accountMenu.removeAttribute("open");
  closeStructureMenus();
});
window.addEventListener("pagehide", () => { void directVr.dispose(); }, { once: true });

try {
  const session = await auth.session();
  if (!session.authenticated || !session.account) {
    location.replace("/");
  } else {
    elements.accountName.textContent = session.account.username;
    elements.accountInitial.textContent = session.account.username.trim().charAt(0).toLocaleUpperCase() || "U";
    root.hidden = false;
    await loadStructures();
  }
} catch {
  location.replace("/");
}
