import { HtmlRenderer } from "./renderers/html.ts";
import { JsonRenderer } from "./renderers/json.ts";
import { MarkdownRenderer } from "./renderers/markdown.ts";
import { TextRenderer } from "./renderers/text.ts";
import { XmlRenderer } from "./renderers/xml.ts";

export function getPrimaryRenderer() {
  return new HtmlRenderer();
}

export function getSecondaryRenderer() {
  return new JsonRenderer();
}

export function createRenderContext() {
  return {
    renderer: new HtmlRenderer(),
    fallback: new TextRenderer(),
    markup: new MarkdownRenderer(),
    xml: new XmlRenderer(),
  };
}
