import {AiUsageRecord} from "../interfaces";

/**
 * How many records are kept.
 *
 * The tracker is an observability aid, not a billing ledger - a ledger belongs in a database, and
 * an unbounded array in a long lived process is a leak with extra steps.
 */
const RECORDS = 1000;

/**
 * @since 9.6.0
 * @class
 * @name AiUsageTracker
 *
 * @description
 * Records what every model call cost.
 *
 * Filled from the `onEnd` callback of a call the package builds, so a route that returns its own
 * stream result is only recorded when the application reports it. Published on the shared injector
 * under its class token, which is what a budget guard, a dashboard or a log shipper injects.
 */
export class AiUsageTracker {
  private readonly records: Array<AiUsageRecord> = [];

  /**
   * Record one finished call.
   *
   * @param record the usage of the call
   */
  record(record: AiUsageRecord): void {
    this.records.push(record);
    if (this.records.length > RECORDS) {
      this.records.splice(0, this.records.length - RECORDS);
    }
  }

  /**
   * Every recorded call, oldest first.
   */
  snapshot(): Array<AiUsageRecord> {
    return this.records.slice();
  }

  /**
   * The recorded calls of one route or model.
   *
   * @param filter picks the records
   */
  where(filter: (record: AiUsageRecord) => boolean): Array<AiUsageRecord> {
    return this.records.filter(filter);
  }

  /**
   * Token totals, for a budget check or a dashboard.
   */
  totals(): {calls: number; inputTokens: number; outputTokens: number; totalTokens: number} {
    const totals = {calls: this.records.length, inputTokens: 0, outputTokens: 0, totalTokens: 0};
    for (const record of this.records) {
      totals.inputTokens += record.inputTokens ?? 0;
      totals.outputTokens += record.outputTokens ?? 0;
      totals.totalTokens += record.totalTokens ?? 0;
    }
    return totals;
  }

  /**
   * Forget everything recorded so far.
   */
  reset(): void {
    this.records.length = 0;
  }
}
