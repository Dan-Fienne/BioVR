"""Server-rendered authentication and ProVR Home product entry."""

from fastapi import APIRouter, Request
from fastapi.responses import HTMLResponse, RedirectResponse
from fastapi.templating import Jinja2Templates

from backend.core.browser_assets import build_import_map
from backend.core.settings import Settings


def create_pages_router(settings: Settings) -> APIRouter:
    router = APIRouter(include_in_schema=False)
    templates = Jinja2Templates(directory=settings.templates_dir)

    def context(request: Request) -> dict[str, object]:
        return {
            "request": request,
            "app_name": settings.app_name,
            "app_version": settings.app_version,
            "api_prefix": settings.api_prefix,
            "static_url": settings.static_url,
            "import_map_json": build_import_map(settings.static_url),
        }

    async def render_authentication(request: Request) -> HTMLResponse:
        return templates.TemplateResponse(
            request=request,
            name="index.html",
            context=context(request),
            headers={"Cache-Control": "no-store"},
        )

    async def render_home(request: Request) -> HTMLResponse:
        return templates.TemplateResponse(
            request=request,
            name="home.html",
            context=context(request),
            headers={"Cache-Control": "no-store"},
        )

    async def retire_workspace() -> RedirectResponse:
        # The former desktop workspace was a development shell, not a product surface.
        return RedirectResponse(url="/home", status_code=303)

    router.add_api_route(
        "/",
        render_authentication,
        methods=["GET"],
        response_class=HTMLResponse,
        name="authentication",
    )
    router.add_api_route(
        "/home",
        render_home,
        methods=["GET"],
        response_class=HTMLResponse,
        name="home",
    )
    router.add_api_route(
        "/workspace",
        retire_workspace,
        methods=["GET"],
        response_class=RedirectResponse,
        name="retired_workspace",
    )
    return router
