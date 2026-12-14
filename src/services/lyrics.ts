import type { LrcLine } from '../types';
export function parseLrc(lyrics: string | null): LrcLine[] {
  if (!lyrics) return [];
  const offset = Number(lyrics.match(/\[offset:([+-]?\d+)\]/i)?.[1] ?? 0) / 1000;
  const result: LrcLine[] = [];
  for (const line of lyrics.split(/\r?\n/)) {
    const timestamps = [...line.matchAll(/\[(\d+):(\d{2}(?:\.\d+)?)\]/g)];
    const text = line.replace(/\[[^\]]*\]/g, '').trim();
    for (const stamp of timestamps) {
      const seconds = Number(stamp[2]);
      if (seconds < 60) result.push({time: Math.max(0, Number(stamp[1])*60+seconds+offset), text});
    }
  }
  return result.sort((a,b)=>a.time-b.time);
}
