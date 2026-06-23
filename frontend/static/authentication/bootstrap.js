import { ApiError } from "../services/ApiClient.js";
import { AuthApiClient } from "../services/AuthApiClient.js";

const root = document.querySelector("[data-auth-root]");
if (!(root instanceof HTMLElement)) throw new Error("Authentication root is missing");

const elements = Object.freeze({
  form: root.querySelector("[data-auth-form]"),
  headline: root.querySelector("[data-auth-headline]"),
  description: root.querySelector("[data-auth-description]"),
  eyebrow: root.querySelector("[data-auth-eyebrow]"),
  title: root.querySelector("[data-auth-title]"),
  panelDescription: root.querySelector("[data-auth-panel-description]"),
  username: root.querySelector("[data-username]"),
  password: root.querySelector("[data-password]"),
  confirmation: root.querySelector("[data-password-confirmation]"),
  confirmationField: root.querySelector("[data-confirmation-field]"),
  submit: root.querySelector("[data-auth-submit]"),
  modeQuestion: root.querySelector("[data-mode-question]"),
  modeToggle: root.querySelector("[data-mode-toggle]"),
  visibility: root.querySelector("[data-password-visibility]"),
  formError: root.querySelector("[data-form-error]"),
});

for (const [name, element] of Object.entries(elements)) {
  if (!(element instanceof HTMLElement)) throw new Error(`Authentication element is missing: ${name}`);
}

const auth = new AuthApiClient();
let mode = "login";

function setMode(nextMode) {
  mode = nextMode;
  const registering = mode === "register";
  root.dataset.mode = mode;
  elements.headline.textContent = "Work directly with structure.";
  elements.description.textContent = "Design, explore and refine in one continuous molecular workspace.";
  elements.eyebrow.textContent = registering ? "New account" : "Welcome back";
  elements.title.textContent = registering ? "Create your account" : "Sign in to ProVR";
  elements.panelDescription.textContent = registering
    ? "One account for your structures and every compatible headset."
    : "Your structures and workspace are ready when you are.";
  elements.confirmationField.hidden = !registering;
  elements.confirmation.required = registering;
  elements.password.autocomplete = registering ? "new-password" : "current-password";
  elements.submit.textContent = registering ? "Create Account" : "Sign In";
  elements.modeQuestion.textContent = registering ? "Already have an account?" : "New to ProVR?";
  elements.modeToggle.textContent = registering ? "Sign in" : "Create account";
  clearErrors();
}

function clearErrors() {
  elements.formError.textContent = "";
  for (const field of ["username", "password", "password_confirmation"]) {
    const output = root.querySelector(`[data-error-for="${field}"]`);
    if (output) output.textContent = "";
  }
  for (const input of [elements.username, elements.password, elements.confirmation]) {
    input.removeAttribute("aria-invalid");
  }
}

function setFieldError(name, message) {
  const output = root.querySelector(`[data-error-for="${name}"]`);
  const input = name === "username" ? elements.username
    : name === "password" ? elements.password
      : elements.confirmation;
  if (output) output.textContent = message;
  input.setAttribute("aria-invalid", "true");
}

function validate() {
  clearErrors();
  let valid = true;
  if (!elements.username.value.trim()) {
    setFieldError("username", "Enter a username.");
    valid = false;
  }
  if (elements.password.value === "") {
    setFieldError("password", "Enter a password.");
    valid = false;
  }
  if (mode === "register" && elements.confirmation.value !== elements.password.value) {
    setFieldError("password_confirmation", "Passwords do not match.");
    valid = false;
  }
  return valid;
}

async function submit(event) {
  event.preventDefault();
  if (!validate()) return;
  elements.submit.disabled = true;
  elements.submit.textContent = mode === "register" ? "Creating Account…" : "Signing In…";
  try {
    if (mode === "register") {
      await auth.register({
        username: elements.username.value,
        password: elements.password.value,
        passwordConfirmation: elements.confirmation.value,
      });
    } else {
      await auth.login({ username: elements.username.value, password: elements.password.value });
    }
    location.replace("/home");
  } catch (error) {
    if (error instanceof ApiError && error.code === "CONFLICT") {
      setFieldError("username", "This username is already in use.");
    } else {
      elements.formError.textContent = error instanceof Error ? error.message : "Unable to sign in.";
    }
  } finally {
    elements.submit.disabled = false;
    elements.submit.textContent = mode === "register" ? "Create Account" : "Sign In";
  }
}

elements.form.addEventListener("submit", submit);
elements.modeToggle.addEventListener("click", () => setMode(mode === "login" ? "register" : "login"));
elements.visibility.addEventListener("click", () => {
  const visible = elements.password.type === "text";
  elements.password.type = visible ? "password" : "text";
  elements.confirmation.type = visible ? "password" : "text";
  elements.visibility.textContent = visible ? "Show" : "Hide";
});

try {
  const session = await auth.session();
  if (session.authenticated) location.replace("/home");
} catch {
  // The form remains usable and will surface the actual request error on submit.
}
