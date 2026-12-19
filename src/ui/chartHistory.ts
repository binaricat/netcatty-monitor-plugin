import type { MonitorPoint } from '../domain/types';

type Reading = (point: MonitorPoint) => number | null;
type Sample = { at: number; value: number | null };

// The engine and exported reports keep the complete history. Only chart
// coordinates cross the UI bridge. Budget across charts, not per machine.
export function chartHistory(now: number, rangeMs: number, intervalMs: number, buckets: number) {
  const start = now - rangeMs;
  const width = Math.max(1, Math.ceil(rangeMs / buckets));
  const gap = Math.max(5000, intervalMs * 2.5);
  return {
    // A bucket can contribute either edge. Do not mistake decimation for downtime.
    intervalMs: Math.max(intervalMs, width),
    series(points: readonly MonitorPoint[], read: Reading): Sample[] {
      let from = 0;
      while (from < points.length && points[from]!.at < start) from++;
      let end = points.length;
      while (end > from && points[end - 1]!.at > now) end--;
      const output: Sample[] = [];

      // At most two extrema per time bucket, and one break between
      // consecutive extrema. Check original readings for missing samples
      // before connecting them, even when a bucket spans a network outage.
      let previous = -1;
      const append = (index: number) => {
        if (index <= previous) return;
        const point = points[index]!;
        const value = read(point);
        if (previous >= 0 && value != null && output[output.length - 1]?.value != null) {
          for (let i = previous + 1; i <= index; i++) {
            const last = points[i - 1]!, next = points[i]!;
            if (next.at - last.at > gap || read(next) == null) {
              output.push({ at: next.at - last.at > gap ? last.at + 1 : next.at, value: null });
              break;
            }
          }
        }
        output.push({ at: point.at, value });
        previous = index;
      };
      if (from >= end) return output;
      append(from);
      let cursor = from;
      while (cursor < end) {
        const limit = start + (Math.floor((points[cursor]!.at - start) / width) + 1) * width;
        let min = Infinity, max = -Infinity, lo = -1, hi = -1;
        do {
          const value = read(points[cursor]!);
          if (value != null && Number.isFinite(value)) {
            if (value < min) { min = value; lo = cursor; }
            if (value >= max) { max = value; hi = cursor; }
          }
          cursor++;
        } while (cursor < end && points[cursor]!.at < limit);
        append(Math.min(lo, hi));
        append(Math.max(lo, hi));
      }
      append(end - 1);
      return output;
    },
  };
}
