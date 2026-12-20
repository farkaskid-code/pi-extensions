class HtmlRenderer:
    def render(self, text: str) -> str:
        return f"<p>{text}</p>"


class JsonRenderer:
    def render(self, text: str) -> str:
        return '{"text": "' + text + '"}'


class MarkdownRenderer:
    def render(self, text: str) -> str:
        return f"**{text}**"


class TextRenderer:
    def render(self, text: str) -> str:
        return text
