import { StartupDocumentFactory } from "./launch/StartupDocumentFactory.js?v=0.15.8";
import { LaunchSourceCache, requireStructureId } from "./launch/LaunchSourceCache.js?v=0.15.8";
import { HomeLaunchStateView } from "./launch/HomeLaunchStateView.js?v=0.15.8";
import { ImmersiveApplicationHost } from "./launch/ImmersiveApplicationHost.js?v=0.15.8";

function userFacingVrError(error) {
  if (!(error instanceof Error)) return "Unable to enter VR.";
  if (error.name === "NotAllowedError" || error.name === "SecurityError") {
    return "VR access was not allowed. Open ProVR over HTTPS and confirm the headset prompt.";
  }
  if (error.name === "NotSupportedError") {
    return "This browser or device does not support immersive VR.";
  }
  if (error.name === "InvalidStateError") {
    return "Another immersive session is already active.";
  }
  return error.message || "Unable to enter VR.";
}

/**
 * Single Home -> immersive ProVR launch coordinator.
 *
 * It owns the user-activation boundary only. Startup document creation,
 * source caching, Home state projection and application hosting are delegated
 * to focused collaborators so launch behavior does not fragment into one-off
 * string branches as Design, Snapshot, Docking and Refine grow.
 */
export class DirectVrLaunchCoordinator {
  #document;
  #window;
  #navigator;
  #launchPromise = null;
  #disposed = false;
  #pendingSessionPromise = null;
  #stateView;
  #applicationHost;
  #sourceCache;
  #startupDocuments;

  constructor({
    documentObject = document,
    windowObject = window,
    navigatorObject = navigator,
    structuresApi,
    applicationFactory = null,
    stateView = null,
    applicationHost = null,
    sourceCache = null,
    startupDocuments = null,
  }) {
    if (!structuresApi) throw new TypeError("DirectVrLaunchCoordinator requires StructureApiClient");
    this.#document = documentObject;
    this.#window = windowObject;
    this.#navigator = navigatorObject;
    this.#stateView = stateView ?? new HomeLaunchStateView({ documentObject });
    this.#applicationHost = applicationHost ?? new ImmersiveApplicationHost({ applicationFactory });
    this.#sourceCache = sourceCache ?? new LaunchSourceCache({
      structuresApi,
      preloadApplicationModule: () => this.#applicationHost.preload(),
    });
    this.#startupDocuments = startupDocuments ?? new StartupDocumentFactory();
  }

  get active() { return this.#applicationHost.active || this.#launchPromise != null; }

  prepare(structure) {
    this.#assertAvailable();
    return this.#sourceCache.prepareStructure(structure);
  }

  launch(structure, button) {
    return this.launchStructure(structure, button);
  }

  launchBlankDesign(button) {
    return this.#launchWithStartupDocument(
      () => Promise.resolve(this.#startupDocuments.blankDesign()),
      button,
    );
  }

  launchStructure(structure, button) {
    const id = requireStructureId(structure);
    return this.#launchWithStartupDocument(
      () => Promise.resolve(this.#startupDocuments.serverStructure({ ...structure, id }, {
        loadSource: () => this.prepare({ ...structure, id }),
      })),
      button,
    );
  }

  launchSnapshot(file, button, snapshotService) {
    if (!snapshotService || typeof snapshotService.read !== "function") {
      throw new TypeError("Snapshot launch requires SnapshotOpenService");
    }
    return this.#launchWithStartupDocument(
      () => Promise.resolve(this.#startupDocuments.snapshot(file, {
        loadSource: () => snapshotService.read(file),
      })),
      button,
    );
  }

  async dispose() {
    if (this.#disposed) return;
    this.#disposed = true;
    const pendingSession = this.#pendingSessionPromise;
    this.#pendingSessionPromise = null;
    if (pendingSession) {
      void pendingSession.then((session) => session.end()).catch(() => {});
    }
    await this.#applicationHost.disposeCurrent({ logError: () => {} });
    this.#stateView.reset();
    this.#sourceCache.clear();
  }

  #launchWithStartupDocument(loadStartupDocument, button) {
    this.#assertAvailable();
    if (this.active) return this.#launchPromise ?? Promise.resolve();
    if (typeof loadStartupDocument !== "function") {
      return Promise.reject(new TypeError("A startup document loader is required for VR launch"));
    }
    if (!this.#window.isSecureContext) {
      return Promise.reject(new Error("WebXR requires HTTPS (localhost is accepted for development)."));
    }
    if (!this.#navigator.xr || typeof this.#navigator.xr.requestSession !== "function") {
      return Promise.reject(new Error("This browser does not expose the WebXR Device API."));
    }

    let sessionPromise;
    try {
      // This call must remain inside the original user-activation task.
      sessionPromise = this.#navigator.xr.requestSession("immersive-vr", {
        optionalFeatures: ["local-floor"],
      });
    } catch (error) {
      return Promise.reject(new Error(userFacingVrError(error), { cause: error }));
    }

    this.#pendingSessionPromise = sessionPromise;
    this.#stateView.setStarting(button);
    const operation = this.#completeLaunch(loadStartupDocument, sessionPromise);
    this.#launchPromise = operation;
    return operation;
  }

  async #completeLaunch(loadStartupDocument, sessionPromise) {
    let requestedSession = null;
    const trackedSessionPromise = sessionPromise.then((session) => {
      requestedSession = session;
      return session;
    });

    try {
      const startupDocument = await loadStartupDocument();
      this.#assertAvailable();
      this.#stateView.setRuntimeActive();
      const application = await this.#applicationHost.create({
        documentObject: this.#document,
        windowObject: this.#window,
        startupDocument,
        initialImmersiveSessionPromise: trackedSessionPromise,
        onImmersiveSessionEnded: () => { this.#handleImmersiveSessionEnded(); },
      });
      this.#assertAvailable();
      await application.start();
      this.#stateView.setPresenting();
    } catch (error) {
      await this.#rollbackLaunch({ requestedSession, trackedSessionPromise });
      throw new Error(userFacingVrError(error), { cause: error });
    } finally {
      this.#launchPromise = null;
      this.#pendingSessionPromise = null;
    }
  }

  async #rollbackLaunch({ requestedSession, trackedSessionPromise }) {
    if (requestedSession) {
      try { await requestedSession.end(); } catch { /* local rollback continues */ }
    } else {
      void trackedSessionPromise.then((session) => session.end()).catch(() => {});
    }
    await this.#applicationHost.disposeCurrent({ logError: () => {} });
    this.#stateView.reset();
  }

  #handleImmersiveSessionEnded() {
    const launch = this.#launchPromise;
    if (launch) {
      void launch.then(
        () => this.#returnToHome(),
        () => {},
      );
      return;
    }
    void this.#returnToHome();
  }

  async #returnToHome() {
    await this.#applicationHost.disposeCurrent({
      logError: (error) => {
        console.error(Object.freeze({
          timestamp: new Date().toISOString(),
          level: "error",
          event: "home.direct_vr_dispose_failed",
          message: "Direct VR application cleanup failed",
          error,
        }));
      },
    });
    this.#stateView.reset();
  }

  #assertAvailable() {
    if (this.#disposed) throw new Error("Direct VR launcher is disposed");
  }
}
