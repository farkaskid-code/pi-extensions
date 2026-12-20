from dataclasses import dataclass

from src.renderers import HtmlRenderer, JsonRenderer, MarkdownRenderer, TextRenderer


@dataclass
class RenderContext:
    renderer: HtmlRenderer
    fallback: TextRenderer
    markup: MarkdownRenderer


def get_primary_renderer() -> HtmlRenderer:
    return HtmlRenderer()


def get_secondary_renderer() -> JsonRenderer:
    return JsonRenderer()


def create_render_context() -> RenderContext:
    return RenderContext(HtmlRenderer(), TextRenderer(), MarkdownRenderer())
