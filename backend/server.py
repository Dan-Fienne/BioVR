"""FastAPI application composition root."""

from __future__ import annotations

from fastapi import FastAPI
from fastapi.staticfiles import StaticFiles

from backend.core.browser_assets import build_import_map, csp_sha256
from backend.core.errors import register_exception_handlers
from backend.core.lifespan import create_default_lifecycle, create_lifespan
from backend.core.logging import configure_logging
from backend.core.middleware import (
    AccessLogMiddleware,
    AllowedHostsMiddleware,
    RequestBodyLimitMiddleware,
    RequestContextMiddleware,
    SecurityHeadersMiddleware,
)
from backend.core.observability import RuntimeMetrics
from backend.core.settings import Settings, load_settings
from backend.interfaces.api.router import api_router
from backend.interfaces.api.routers.pages import create_pages_router


def create_app(settings: Settings | None = None) -> FastAPI:
    """Create the single production ProVR application with complete platform ownership."""

    resolved_settings = settings or load_settings()
    configure_logging(resolved_settings)
    metrics = RuntimeMetrics()
    lifecycle = create_default_lifecycle(resolved_settings, metrics)

    app = FastAPI(
        title=resolved_settings.app_name,
        version=resolved_settings.app_version,
        debug=False,
        docs_url=resolved_settings.api_docs_url,
        redoc_url=None,
        openapi_url=resolved_settings.openapi_url,
        lifespan=create_lifespan(lifecycle),
    )
    app.state.settings = resolved_settings
    app.state.metrics = metrics
    app.state.lifecycle = lifecycle

    # Middleware is registered from inner to outer. Request context and security
    # headers therefore cover every rejection and framework-generated response.
    app.add_middleware(
        AllowedHostsMiddleware,
        allowed_hosts=resolved_settings.allowed_hosts,
        metrics=metrics,
    )
    app.add_middleware(
        RequestBodyLimitMiddleware,
        max_bytes=resolved_settings.max_request_body_bytes,
        metrics=metrics,
    )
    app.add_middleware(AccessLogMiddleware, metrics=metrics)
    app.add_middleware(
        SecurityHeadersMiddleware,
        hsts_max_age_seconds=resolved_settings.hsts_max_age_seconds,
        inline_script_hashes=(csp_sha256(build_import_map(resolved_settings.static_url)),),
    )
    app.add_middleware(
        RequestContextMiddleware,
        request_id_header=resolved_settings.request_id_header,
        correlation_id_header=resolved_settings.correlation_id_header,
    )

    register_exception_handlers(app, metrics)

    app.mount(
        resolved_settings.static_url,
        StaticFiles(directory=resolved_settings.static_dir, check_dir=True),
        name="static",
    )
    app.include_router(api_router, prefix=resolved_settings.api_prefix)
    app.include_router(create_pages_router(resolved_settings))

    return app
