/**
 * @since 9.1.0
 * Small benchmark harness.
 *
 * No dependency, no timer noise: every case is warmed up first, then measured over several
 * samples, and the median is reported. A benchmark that only reports a single run of a
 * microsecond-scale operation is measuring the garbage collector.
 */

export interface BenchResult {
  name: string;
  /** microseconds per operation */
  median: number;
  /** microseconds per operation, fastest sample */
  fastest: number;
  /** microseconds per operation, slowest sample */
  slowest: number;
  /**
   * @since 9.1.0
   * median operations per second
   */
  opsPerSecond: number;
  samples: number;
}

export interface BenchOptions {
  /** calls per sample, defaults to a size that keeps a sample near 50 ms */
  iterations?: number;
  /** measured samples, defaults to 7 */
  samples?: number;
  /** warmup calls before measuring, defaults to 1000 */
  warmup?: number;
}

const DEFAULT_SAMPLES = 7;
const DEFAULT_WARMUP = 1000;

function nowMs(): number {
  return Number(process.hrtime.bigint()) / 1e6;
}

function median(values: Array<number>): number {
  const sorted = values.slice().sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[middle - 1] + sorted[middle]) / 2 : sorted[middle];
}

/**
 * @since 9.1.0
 * Run a benchmark case
 * @param name
 * @param fn
 * @param options
 */
export function bench(name: string, fn: () => void, options: BenchOptions = {}): BenchResult {
  const samples = options.samples ?? DEFAULT_SAMPLES;
  const warmup = options.warmup ?? DEFAULT_WARMUP;

  for (let index = 0; index < warmup; index++) {
    fn();
  }

  /** one probe run to pick an iteration count that lands near 50 ms */
  let iterations = options.iterations;
  if (iterations === undefined) {
    const probeStart = nowMs();
    fn();
    const probeMs = Math.max(nowMs() - probeStart, 0.000001);
    iterations = Math.max(1, Math.round(50 / probeMs));
  }

  const perOperation: Array<number> = [];
  for (let sample = 0; sample < samples; sample++) {
    const start = nowMs();
    for (let index = 0; index < iterations; index++) {
      fn();
    }
    perOperation.push((nowMs() - start) / iterations * 1000);
  }

  const value = median(perOperation);
  return {
    name,
    median: value,
    fastest: Math.min(...perOperation),
    slowest: Math.max(...perOperation),
    opsPerSecond: value === 0 ? Infinity : 1e6 / value,
    samples
  };
}

/**
 * Run an async benchmark case, awaiting every call
 * @param name
 * @param fn
 * @param options
 */
export async function benchAsync(
  name: string,
  fn: () => Promise<any>,
  options: BenchOptions = {}
): Promise<BenchResult> {
  const samples = options.samples ?? DEFAULT_SAMPLES;
  const warmup = options.warmup ?? 100;

  for (let index = 0; index < warmup; index++) {
    await fn();
  }

  const iterations = options.iterations ?? 1000;
  const perOperation: Array<number> = [];
  for (let sample = 0; sample < samples; sample++) {
    const start = nowMs();
    for (let index = 0; index < iterations; index++) {
      await fn();
    }
    perOperation.push((nowMs() - start) / iterations * 1000);
  }

  const value = median(perOperation);
  return {
    name,
    median: value,
    fastest: Math.min(...perOperation),
    slowest: Math.max(...perOperation),
    opsPerSecond: value === 0 ? Infinity : 1e6 / value,
    samples
  };
}

function pad(value: string, width: number): string {
  return value.length >= width ? value : value + " ".repeat(width - value.length);
}

function padLeft(value: string, width: number): string {
  return value.length >= width ? value : " ".repeat(width - value.length) + value;
}

/**
 * @since 9.1.0
 * Print results as a table
 * @param results
 */
export function report(results: Array<BenchResult>): void {
  const width = Math.max(...results.map(item => item.name.length));
  console.log(`${pad("case", width)}  ${padLeft("median", 10)}  ${padLeft("ops/s", 12)}  ${padLeft("min", 10)}  ${padLeft("max", 10)}`);
  console.log(`${"-".repeat(width)}  ${"-".repeat(10)}  ${"-".repeat(12)}  ${"-".repeat(10)}  ${"-".repeat(10)}`);
  for (const item of results) {
    console.log(
      `${pad(item.name, width)}  ` +
      `${padLeft(item.median.toFixed(4) + " µs", 10)}  ` +
      `${padLeft(Math.round(item.opsPerSecond).toLocaleString("en-US"), 12)}  ` +
      `${padLeft(item.fastest.toFixed(4), 10)}  ` +
      `${padLeft(item.slowest.toFixed(4), 10)}`
    );
  }
  console.log("");
}

/**
 * @since 9.1.0
 * Print a section header
 * @param title
 */
export function section(title: string): void {
  console.log(`\n=== ${title} ===`);
}

/**
 * @since 9.1.0
 * Compare two results, printing the ratio
 * @param baseline
 * @param candidate
 */
export function compare(baseline: BenchResult, candidate: BenchResult): void {
  const ratio = baseline.median / candidate.median;
  const direction = ratio >= 1 ? "faster" : "slower";
  const factor = ratio >= 1 ? ratio : 1 / ratio;
  console.log(
    `${candidate.name} is ${factor.toFixed(2)}x ${direction} than ${baseline.name} ` +
    `(${candidate.median.toFixed(4)} µs vs ${baseline.median.toFixed(4)} µs)`
  );
}

/**
 * @since 9.1.0
 * Assert a result stays inside a budget, so a benchmark can also act as a regression guard
 * @param result
 * @param budgetMicroseconds
 */
export function withinBudget(result: BenchResult, budgetMicroseconds: number): void {
  const status = result.median <= budgetMicroseconds ? "ok" : "OVER BUDGET";
  console.log(
    `[${status}] ${result.name}: ${result.median.toFixed(4)} µs ` +
    `(budget ${budgetMicroseconds} µs)`
  );
  if (result.median > budgetMicroseconds) {
    process.exitCode = 1;
  }
}
