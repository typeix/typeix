export type DiagnosticLevel = "warn" | "error";

/**
 * @since 9.0.0
 * @interface
 * @name IDiagnostic
 *
 * @description
 * One document generation problem
 */
export interface IDiagnostic {
  level: DiagnosticLevel;
  code: string;
  message: string;
}

/**
 * Collects document generation problems.
 *
 * A generated document must never silently lose an endpoint, every skip is
 * reported here so it can be logged, tested or turned into a CI failure.
 */
export class Diagnostics {
  private readonly items: Array<IDiagnostic> = [];
  private readonly seen = new Set<string>();

  get all(): Array<IDiagnostic> {
    return this.items.slice();
  }

  get warnings(): Array<IDiagnostic> {
    return this.items.filter(item => item.level === "warn");
  }

  get errors(): Array<IDiagnostic> {
    return this.items.filter(item => item.level === "error");
  }

  get empty(): boolean {
    return this.items.length === 0;
  }

  /**
   * Report a non fatal problem
   * @param code
   * @param message
   */
  warn(code: string, message: string): void {
    this.add("warn", code, message);
  }

  /**
   * Report a problem that makes the document invalid
   * @param code
   * @param message
   */
  error(code: string, message: string): void {
    this.add("error", code, message);
  }

  toString(): string {
    return this.items
      .map(item => `[resty-swagger] ${item.level}: ${item.message}`)
      .join("\n");
  }

  private add(level: DiagnosticLevel, code: string, message: string): void {
    const key = `${level}:${code}:${message}`;
    if (this.seen.has(key)) {
      return;
    }
    this.seen.add(key);
    this.items.push({level, code, message});
  }
}
