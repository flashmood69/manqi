// In-memory ingestion state shared by REST and MQTT (DECISIONS A-02, B-87, B-90): the rate
// limit per API key and the error report per key. One process holds it; a restart empties it.
// Created once per app, so test apps do not share it.

import type { ReadingRejection } from '../../shared/domain/ingest.ts';
import type { IngestReport, IngestReportEntry, IngestResult } from '../../shared/schemas/ingest.ts';

/** How many rejections a report keeps (contracts/iot.md §5). */
export const REPORT_RECENT = 50;

/** The report of the external broker, which has no API key (§3.3). */
export const EXTERNAL_BROKER = 'external';

export type IngestRuntime = {
  /**
   * Counts one request or message of `key` in the current one-second window. False when the
   * key has used up `perSecond` in this window.
   */
  take: (key: string, now: Date, perSecond: number) => boolean;
  /** Adds an ingestion result to the key's report. */
  record: (
    key: string,
    now: Date,
    channel: IngestReportEntry['channel'],
    result: IngestResult,
    topic?: string | null,
  ) => void;
  /** Adds a refusal of a whole message (MQTT: topic, payload, rate limit). */
  refuse: (
    key: string,
    now: Date,
    entry: Omit<IngestReportEntry, 'occurred_at'> & { code: ReadingRejection },
  ) => void;
  report: (key: string) => IngestReport;
};

function emptyReport(): IngestReport {
  return { since: null, accepted: 0, duplicates: 0, rejected: {}, rate_limited: 0, recent: [] };
}

export function createIngestRuntime(): IngestRuntime {
  const windows = new Map<string, { second: number; count: number }>();
  const reports = new Map<string, IngestReport>();

  function reportOf(key: string, now: Date): IngestReport {
    let report = reports.get(key);
    if (!report) {
      report = emptyReport();
      reports.set(key, report);
    }
    report.since ??= now.toISOString();
    return report;
  }

  function addRejection(report: IngestReport, entry: IngestReportEntry): void {
    report.rejected[entry.code] = (report.rejected[entry.code] ?? 0) + 1;
    report.recent.unshift(entry);
    if (report.recent.length > REPORT_RECENT) report.recent.length = REPORT_RECENT;
  }

  return {
    take(key, now, perSecond) {
      const second = Math.floor(now.getTime() / 1000);
      const window = windows.get(key);
      if (!window || window.second !== second) {
        windows.set(key, { second, count: 1 });
        return perSecond >= 1;
      }
      if (window.count >= perSecond) return false;
      window.count += 1;
      return true;
    },
    record(key, now, channel, result, topic = null) {
      const report = reportOf(key, now);
      report.accepted += result.accepted;
      report.duplicates += result.duplicates;
      // Oldest first, so the newest entry ends up on top.
      for (const r of result.rejected) {
        addRejection(report, {
          occurred_at: now.toISOString(),
          channel,
          code: r.code,
          asset: r.asset,
          sensor: r.sensor,
          at: r.at,
          topic,
        });
      }
    },
    refuse(key, now, entry) {
      const report = reportOf(key, now);
      if (entry.code === 'RATE_LIMITED') report.rate_limited += 1;
      addRejection(report, { occurred_at: now.toISOString(), ...entry });
    },
    report(key) {
      return structuredClone(reports.get(key) ?? emptyReport());
    },
  };
}
