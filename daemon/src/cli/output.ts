export interface OutputStreams {
  stdout: Pick<NodeJS.WriteStream, "write">;
  stderr: Pick<NodeJS.WriteStream, "write">;
}

export interface OutputOptions {
  json: boolean;
  streams?: OutputStreams;
}

export interface SerializableError {
  code: string;
  message: string;
  exitCode: number;
}

export class OutputWriter {
  readonly json: boolean;
  private readonly stdout: Pick<NodeJS.WriteStream, "write">;
  private readonly stderr: Pick<NodeJS.WriteStream, "write">;

  constructor(options: OutputOptions) {
    this.json = options.json;
    this.stdout = options.streams?.stdout ?? process.stdout;
    this.stderr = options.streams?.stderr ?? process.stderr;
  }

  rawJson(value: unknown): void {
    this.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
  }

  data<T>(value: T, formatHuman: (val: T) => string): void {
    if (this.json) {
      this.rawJson(value);
      return;
    }
    const rendered = formatHuman(value);
    this.stdout.write(rendered.endsWith("\n") ? rendered : `${rendered}\n`);
  }

  info(message: string): void {
    this.stderr.write(`${message}\n`);
  }

  warn(message: string): void {
    this.stderr.write(`warn: ${message}\n`);
  }

  error(message: string): void {
    this.stderr.write(`error: ${message}\n`);
  }

  formatError(err: SerializableError): void {
    if (this.json) {
      this.stderr.write(
        `${JSON.stringify({ error: { code: err.code, message: err.message } }, null, 2)}\n`,
      );
      return;
    }
    this.error(err.message);
  }
}

export function formatDuration(totalSeconds: number): string {
  const safe = Number.isFinite(totalSeconds) ? Math.max(0, Math.round(totalSeconds)) : 0;
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  if (hours === 0 && minutes === 0) {
    return `${safe}s`;
  }
  if (hours === 0) {
    return `${minutes}m`;
  }
  if (minutes === 0) {
    return `${hours}h`;
  }
  return `${hours}h ${minutes}m`;
}

export function truncate(text: string, maxLength: number): string {
  if (text.length <= maxLength) {
    return text;
  }
  if (maxLength <= 1) {
    return text.slice(0, maxLength);
  }
  return `${text.slice(0, maxLength - 1)}…`;
}

export function formatTable(headers: readonly string[], rows: readonly (readonly string[])[]): string {
  const widths = headers.map((header, index) => {
    let max = header.length;
    for (const row of rows) {
      const cell = row[index] ?? "";
      if (cell.length > max) {
        max = cell.length;
      }
    }
    return max;
  });

  const formatRow = (cells: readonly string[]) =>
    cells
      .map((cell, index) => {
        const width = widths[index] ?? 0;
        return index === cells.length - 1 ? cell : cell.padEnd(width);
      })
      .join("  ");

  const lines = [
    formatRow(headers),
    widths.map((w) => "-".repeat(w)).join("  "),
    ...rows.map(formatRow),
  ];
  return lines.join("\n");
}
