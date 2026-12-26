/**
 * Combined calibration selector: profiles and raw thinking levels in one menu.
 *
 * Mirrors the host's ThinkingSelectorComponent (search input, select list,
 * confirm/cancel/save keybindings) so it matches the rest of the TUI.
 */

import {
  Container,
  Input,
  SelectList,
  Spacer,
  Text,
  fuzzyFilter,
  getKeybindings,
} from "@earendil-works/pi-tui";
import {
  DynamicBorder,
  getSelectListTheme,
  keyText,
  type Theme,
} from "@earendil-works/pi-coding-agent";
import type { CalibrationMenuItem } from "../lib/menu.ts";

const SELECT_LIST_LAYOUT = {
  minPrimaryColumnWidth: 12,
  maxPrimaryColumnWidth: 32,
};

interface SelectItem {
  value: string;
  label: string;
  description?: string;
}

export interface CalibrationSelectorOptions {
  items: CalibrationMenuItem[];
  currentValue: string;
  defaultProfile?: string;
  theme: Theme;
  onSelect: (item: CalibrationMenuItem) => void;
  onCancel: () => void;
  onSelectAsDefault?: (item: CalibrationMenuItem) => void;
}

export class CalibrationSelectorComponent extends Container {
  private searchInput: Input;
  private selectList: SelectList;
  private selectListChildIndex: number;
  private allItems: SelectItem[];
  private itemByValue = new Map<string, CalibrationMenuItem>();
  private onSelect: (item: CalibrationMenuItem) => void;
  private onCancel: () => void;
  private onSelectAsDefault?: (item: CalibrationMenuItem) => void;
  private _focused = false;

  get focused(): boolean {
    return this._focused;
  }

  set focused(value: boolean) {
    this._focused = value;
    this.searchInput.focused = value;
  }

  constructor(options: CalibrationSelectorOptions) {
    super();
    this.onSelect = options.onSelect;
    this.onCancel = options.onCancel;
    this.onSelectAsDefault = options.onSelectAsDefault;

    this.allItems = options.items.map((item) => {
      this.itemByValue.set(item.value, item);
      const isCurrent = item.value === options.currentValue;
      const isDefault =
        item.kind === "profile" &&
        options.defaultProfile !== undefined &&
        item.value === `profile:${options.defaultProfile}`;
      let description = item.description;
      if (isDefault) description = description ? `${description} · default` : "default";
      return {
        value: item.value,
        label: `${isCurrent ? "✓ " : "  "}${item.label}`,
        description,
      };
    });

    this.addChild(new DynamicBorder());
    this.addChild(new Spacer(1));
    this.addChild(new Text("Calibration", 0, 0));
    this.addChild(new Spacer(1));
    this.addChild(new Text(`${keyText("app.thinking.cycle")} cycles profiles in-session`, 0, 0));
    this.addChild(new Spacer(1));
    this.searchInput = new Input({ placeholder: "Filter profiles and thinking levels" });
    this.searchInput.onSubmit = () => this.selectList.handleInput("\r");
    this.addChild(this.searchInput);
    this.addChild(new Spacer(1));
    this.selectList = this.buildSelectList(this.allItems, options.currentValue);
    this.selectListChildIndex = this.children.length;
    this.addChild(this.selectList);
    this.addChild(new Spacer(1));
    const hints = [
      `${keyText("tui.select.confirm")} select`,
      `${keyText("app.thinking.save")} set default profile`,
      `${keyText("tui.select.cancel")} cancel`,
    ].join(" · ");
    this.addChild(new Text(options.theme.fg("dim", `  ${hints}`), 0, 0));
    this.addChild(new DynamicBorder());
  }

  private buildSelectList(items: SelectItem[], preselect: string | undefined): SelectList {
    const list = new SelectList(
      items,
      Math.max(1, items.length),
      getSelectListTheme(),
      SELECT_LIST_LAYOUT,
    );
    const currentIndex = items.findIndex((item) => item.value === preselect);
    if (currentIndex !== -1) list.setSelectedIndex(currentIndex);
    list.onSelect = (item) => {
      const original = this.itemByValue.get(item.value);
      if (original) this.onSelect(original);
    };
    list.onCancel = () => this.onCancel();
    return list;
  }

  private applyFilter(query: string): void {
    const filtered = query
      ? fuzzyFilter(
          this.allItems,
          query,
          (item) => `${item.value} ${item.label} ${item.description ?? ""}`,
        )
      : this.allItems;
    const selectedValue = this.selectList.getSelectedItem()?.value;
    const newList = this.buildSelectList(filtered, selectedValue);
    this.children[this.selectListChildIndex] = newList;
    this.selectList = newList;
  }

  handleInput(keyData: string): void {
    const kb = getKeybindings();
    if (kb.matches(keyData, "app.thinking.save") && this.onSelectAsDefault) {
      const selected = this.selectList.getSelectedItem();
      if (selected) {
        const original = this.itemByValue.get(selected.value);
        if (original) this.onSelectAsDefault(original);
      }
      return;
    }
    const isNav =
      kb.matches(keyData, "tui.select.up") ||
      kb.matches(keyData, "tui.select.down") ||
      kb.matches(keyData, "tui.select.confirm") ||
      kb.matches(keyData, "tui.select.cancel");
    if (isNav) {
      this.selectList.handleInput(keyData);
      return;
    }
    const previousQuery = this.searchInput.getValue();
    this.searchInput.handleInput(keyData);
    const query = this.searchInput.getValue();
    if (query !== previousQuery) this.applyFilter(query);
  }

  getSelectList(): SelectList {
    return this.selectList;
  }
}
