from src.renderers import HtmlRenderer, JsonRenderer
from src.factory import get_primary_renderer, get_secondary_renderer, create_render_context


def render_home(title: str) -> str:
    h = HtmlRenderer()
    j = JsonRenderer()
    return h.render(title) + j.render(title)


def render_about(body: str) -> str:
    primary = get_primary_renderer()
    secondary = get_secondary_renderer()
    return primary.render(body) + secondary.render(body)


def render_blog(post: str) -> str:
    ctx = create_render_context()
    return ctx.renderer.render(post) + ctx.fallback.render(post)
