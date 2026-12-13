/** LSP wire types shared by the client and the diagnostic formatters. */

export interface Position {
  line: number;
  character: number;
}

export interface Range {
  start: Position;
  end?: Position;
}

export interface LspDiagnostic {
  range: Range;
  severity?: number; // 1 = error, 2 = warning, 3 = info, 4 = hint
  message?: string;
  code?: string | number | { value?: string | number };
  source?: string;
}

/** Navigation wire types (`documentSymbol`, `definition`, `references`, `hover`). */

export interface Location {
  uri: string;
  range: Range;
}

export interface LocationLink {
  originSelectionRange?: Range;
  targetUri: string;
  targetRange: Range;
  targetSelectionRange?: Range;
}

export interface DocumentSymbol {
  name: string;
  detail?: string;
  kind: number;
  range: Range;
  selectionRange: Range;
  children?: DocumentSymbol[];
}

export interface SymbolInformation {
  name: string;
  kind: number;
  location: Location;
  containerName?: string;
}

export interface MarkupContent {
  kind: string;
  value: string;
}

export type MarkedString = string | { language: string; value: string };

export interface HoverResult {
  contents: MarkupContent | MarkedString | Array<MarkupContent | MarkedString>;
  range?: Range;
}