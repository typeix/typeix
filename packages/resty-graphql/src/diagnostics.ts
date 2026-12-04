export type DiagnosticLevel = "warn" | "error";

/**
 * @since 9.0.0
 * @interface
 * @name IDiagnostic
 *
 * @description
 * One schema generation problem
 */
export interface IDiagnostic {
  level: DiagnosticLevel;
  code: string;
  message: string;
}

/**
 * Collects schema generation problems.
 *
 * A schema that silently loses a field is worse than a failed build, so every
 * skip or guess is recorded and can be turned into a hard failure with `strict`.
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
   * Report a problem that makes the schema invalid
   * @param code
   * @param message
   */
  error(code: string, message: string): void {
    this.add("error", code, message);
  }

  toString(): string {
    return this.items
      .map(item => `[resty-graphql] ${item.level}: ${item.message}`)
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
