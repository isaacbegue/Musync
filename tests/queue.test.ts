import { describe, it, expect } from 'vitest';
import { initialQueue, insertQueue, nextEntry, moveQueue, shuffled, trimHistory } from '../src/services/queue';
import type { Track } from '../src/types';
const tracks = Array.from({length: 500}, (_,id) => ({ id, title: `Track ${id}`, path: `/music/${id}.mp3` } as Track));
describe('cola de reproducción', () => {
  it('empieza en la selección de la vista y limita únicamente la creación a 150', () => {
    const q = initialQueue(tracks, 40);
    expect(q).toHaveLength(150); expect(q[0].id).toBe(40); expect(q[149].id).toBe(189);
  });
  it('no pierde inserciones explícitas al superar 150', () => {
    const q = initialQueue(tracks);
    for (const mode of ['next','end','between'] as const) {
      const result = insertQueue(q, q[30].queueId, [tracks[200]], mode, () => .5);
      expect(result).toHaveLength(151); expect(result.some(t=>t.id===200)).toBe(true);
      expect(result.filter(t=>t.id!==200)).toEqual(q);
    }
  });
  it('permite duplicados con identidad independiente y avanza entre ellos', () => {
    const q = initialQueue([tracks[0],tracks[0],tracks[1]]);
    expect(new Set(q.map(t=>t.queueId)).size).toBe(3);
    expect(nextEntry(q,q[0].queueId,'off')).toBe(q[1]);
    expect(nextEntry(q,q[1].queueId,'off')).toBe(q[2]);
  });
  it('inserta en ambos extremos válidos del futuro sin cambiar el pasado', () => {
    const q = initialQueue(tracks.slice(0,5));
    expect(insertQueue(q,q[2].queueId,[tracks[99]],'between',()=>0)[3].id).toBe(99);
    expect(insertQueue(q,q[2].queueId,[tracks[99]],'between',()=>.999)[5].id).toBe(99);
  });
  it('termina, repite toda la fila y repite una solo al acabar', () => {
    const q = initialQueue(tracks.slice(0,2));
    expect(nextEntry(q,q[1].queueId,'off')).toBeUndefined();
    expect(nextEntry(q,q[1].queueId,'all')).toBe(q[0]);
    expect(nextEntry(q,q[0].queueId,'one',true)).toBe(q[0]);
    expect(nextEntry(q,q[0].queueId,'one',false)).toBe(q[1]);
  });
  it('reordena sin mutar la fila ni cambiar identidad', () => {
    const q = initialQueue(tracks.slice(0,3)); const moved = moveQueue(q,0,2);
    expect(moved.map(t=>t.id)).toEqual([1,2,0]); expect(q[0].id).toBe(0);
    expect(moved[2].queueId).toBe(q[0].queueId);
  });
  it('mix usa únicamente la vista y no repite pistas', () => {
    const view = tracks.slice(300); const mix = initialQueue(shuffled(view,()=>.4));
    expect(mix).toHaveLength(150); expect(new Set(mix.map(t=>t.id)).size).toBe(150);
    expect(mix.every(t=>t.id>=300)).toBe(true);
  });
  it('libera historial viejo preservando todo el futuro y la repetición', () => {
    const q = insertQueue(initialQueue(tracks),null,tracks.slice(150,250),'end');
    const trimmed=trimHistory(q,q[100].queueId,'off');
    expect(trimmed[0]).toBe(q[75]); expect(trimmed.at(-1)).toBe(q.at(-1));
    expect(trimHistory(q,q[100].queueId,'all')).toBe(q);
  });
});
