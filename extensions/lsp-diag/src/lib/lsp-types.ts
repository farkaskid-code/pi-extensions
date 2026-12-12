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