import type { Theme } from "@earendil-works/pi-coding-agent";
import {
  type Component,
  type TuiMouseEvent,
  type TuiMouseEventResult,
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
} from "@earendil-works/pi-tui";

const DIAG_PREVIEW_LINES = 3;
/** Minimum gap between a diagnostic row's left label and its right-aligned status. */
const ROW_GAP = 5;

/** Compact diagnostic row: one header line plus dim, gutter-prefixed output. */
export class DiagBlock implements Component {
  constructor(
    private theme: Theme,
    private left: string,
    private right: string,
    private lines: string[],
    private indent: number,
    private expanded: boolean,
    private expandHint: string,
    private onToggle?: (expanded: boolean) => void,
  ) {}

  render(width: number): string[] {
    const inner = Number.isFinite(width) ? Math.max(1, Math.floor(width)) : 1;
    const available = Math.max(1, inner - this.indent);
    const right = this.fitRight(available);
    const out = [this.renderHeader(inner, right)];
    out.push(...this.renderOutput(inner, visibleWidth(right)));
    return out;
  }

  /** The status, truncated to half the row so it can never crowd out the label. */
  private fitRight(available: number): string {
    const maxRight = Math.max(1, Math.floor(available / 2));
    return visibleWidth(this.right) > maxRight
      ? truncateToWidth(this.right, maxRight, "…")
      : this.right;
  }

  private renderHeader(inner: number, right: string): string {
    const prefix = " ".repeat(this.indent);
    const available = Math.max(1, inner - this.indent);
    if (available < 8) return prefix + truncateToWidth(this.left, available, "…");
    const rightWidth = visibleWidth(right);
    const maxLeft = Math.max(1, available - rightWidth - ROW_GAP);
    const left = truncateToWidth(this.left, maxLeft, "…");
    const gap = Math.max(1, available - visibleWidth(left) - rightWidth);
    return prefix + left + " ".repeat(gap) + right;
  }

  private renderOutput(inner: number, reserve: number): string[] {
    if (this.lines.length === 0) return [];
    const gutterWidth = this.indent + 2;
    if (inner <= gutterWidth) {
      return this.lines.map((line) => truncateToWidth(line, inner, "…"));
    }
    const gutter = " ".repeat(this.indent) + this.theme.fg("borderMuted", "│ ");
    // Stop where the header's label stops, so the block reads as one column.
    const max = Math.max(1, inner - gutterWidth - ROW_GAP - reserve);
    const showAll = this.expanded || this.lines.length <= DIAG_PREVIEW_LINES + 1;
    const visible = showAll ? this.lines : this.lines.slice(0, DIAG_PREVIEW_LINES);
    const out: string[] = [];
    for (const line of visible) {
      // Expanded shows the whole message, so wrap instead of cutting it at the edge.
      if (this.expanded) {
        const bodyMax = Math.max(1, max - 2);
        wrapTextWithAnsi(line, bodyMax).forEach((segment, index) =>
          out.push(gutter + (index === 0 ? segment : `  ${segment}`)),
        );
      } else {
        out.push(gutter + truncateToWidth(line, max, "…"));
      }
    }
    if (!showAll) {
      const hidden = this.lines.length - DIAG_PREVIEW_LINES;
      const hint = this.theme.fg(
        "muted",
        `… +${hidden} ${hidden === 1 ? "line" : "lines"} (${this.expandHint})`,
      );
      out.push(gutter + truncateToWidth(hint, max, "…"));
    }
    return out;
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (event.type !== "click" || event.button !== "left") return undefined;
    this.expanded = !this.expanded;
    this.onToggle?.(this.expanded);
    return { handled: true, render: true };
  }

  invalidate(): void {}
}