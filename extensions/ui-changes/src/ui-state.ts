/** Shared UI state, mutated by event handlers and read by the editor's status row. */

import type { ReadonlyFooterDataProvider } from "@earendil-works/pi-coding-agent";

export interface UiState {
	busyMs: number;
	busyStart: number | null;
	/** Tool labels by tool call id, so parallel calls attribute errors correctly. */
	activeTools: Map<string, string>;
	promptTitle: string | null;
	lastError: string | null;
	compactionCount: number;
	gitDirty: boolean;
	footerData: ReadonlyFooterDataProvider | undefined;
	requestRender: () => void;
}

export interface Segment {
	id: string;
	text: string;
	priority: number;
}