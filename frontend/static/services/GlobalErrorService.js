const RESIZE_OBSERVER_MESSAGES = new Set([
  "ResizeObserver loop completed with undelivered notifications.",
  "ResizeObserver loop limit exceeded",
]);

function errorMessage(value) {
  if (value instanceof Error) return value.message;
  return String(value ?? "");
}

/** Owns global browser error and unhandled-rejection listeners. */
export class GlobalErrorService {
  constructor({ windowObject, logger, onFatalError }) {
    this.windowObject = windowObject;
    this.logger = logger;
    this.onFatalError = onFatalError;
    this.started = false;
    this.onError = (event) => this.#handleWindowError(event);
    this.onRejection = (event) => this.#handleFatal("browser.unhandled_rejection", event.reason);
  }

  start() {
    if (this.started) return;
    this.windowObject.addEventListener("error", this.onError);
    this.windowObject.addEventListener("unhandledrejection", this.onRejection);
    this.started = true;
  }

  stop() {
    if (!this.started) return;
    this.windowObject.removeEventListener("error", this.onError);
    this.windowObject.removeEventListener("unhandledrejection", this.onRejection);
    this.started = false;
  }

  #handleWindowError(event) {
    const candidate = event.error ?? event.message;
    const message = errorMessage(candidate);
    if (RESIZE_OBSERVER_MESSAGES.has(message)) {
      this.logger.warn(
        "browser.resize_observer_delivery_deferred",
        "Browser deferred a ResizeObserver delivery; canvas sizing remains recoverable",
        { message, recoverable: true },
      );
      return;
    }
    this.#handleFatal("browser.unhandled_error", candidate);
  }

  #handleFatal(event, error) {
    this.logger.error(event, "Unhandled browser failure", { error });
    this.onFatalError?.(error);
  }
}
