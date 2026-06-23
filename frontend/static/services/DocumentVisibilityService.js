/** Reports visibility changes through an owned listener. */
export class DocumentVisibilityService {
  constructor({ documentObject, logger }) {
    this.documentObject = documentObject;
    this.logger = logger;
    this.started = false;
    this.onVisibilityChange = () => {
      this.logger.info("document.visibility_changed", "Document visibility changed", {
        visibilityState: this.documentObject.visibilityState,
      });
    };
  }

  start() {
    if (this.started) return;
    this.documentObject.addEventListener("visibilitychange", this.onVisibilityChange);
    this.started = true;
  }

  stop() {
    if (!this.started) return;
    this.documentObject.removeEventListener("visibilitychange", this.onVisibilityChange);
    this.started = false;
  }
}
