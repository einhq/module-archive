import { useCallback, useEffect, useRef, useState } from 'react';
import { execCommand } from '@ein/ui/signals';
import { shq } from '@ein/ui/lib';
import type { FaceDates, FaceListResult, FacePerson, PersonFace } from '@archive/people/api';
import { withoutDates } from '../lib/face-groups.ts';
export type { PersonFace } from '@archive/people/api';

/** Faces per page prepended above a sought date. */
const NEWER_PAGE = 200;

type UsePersonFacesResult = {
  person: FacePerson | null;
  /** The faces loaded so far: newest first, or the doubts first, those somebody asked about leading. */
  faces: PersonFace[];
  /** Every face in the list asked for, loaded or not. */
  total: number;
  /** The person's faces in question, whichever list was asked for. */
  doubtful: number;
  /** The whole list's dates, for the time rail; absent for the doubtful list. */
  dates: FaceDates | null;
  loading: boolean;
  loadingMore: boolean;
  hasMore: boolean;
  /** Append the next page; a no-op while one is in flight or when all are loaded. */
  loadMore: () => void;
  loadingNewer: boolean;
  /** There are faces before the first loaded one, after a `seek`. */
  hasNewer: boolean;
  /** Prepend the page before. */
  loadNewer: () => void;
  /** Load from this year, month or day instead; null goes back to the start of the list. */
  seek: (date: string | null) => void;
  /** The date the loaded faces were sought to, once they are the answer to it. */
  soughtDate: string | null;
  /** The first face of each list a page was prepended to: a grid of its own, so it does not re-pack. */
  seams: ReadonlySet<string>;
  error: Error | null;
  /** Reload from the first page, or from the date last sought. */
  refetch: () => void;
  /** Remove faces after a confirmed mutation without replacing the scroll box. */
  removeFaces: (paths: string[]) => void;
};

/**
 * The faces assigned to one person, a page at a time, newest first.
 *
 * Judging whether a cluster really is one person needs all of them, not the overview's
 * four-crop preview, but a person with thousands of faces is more than the API shell will
 * carry in one answer. So `person-faces` pages: `seek` starts at a date, `loadMore` appends,
 * `loadNewer` prepends, and `total` says how many there are while only some are loaded. A null
 * path is the idle state and runs nothing, so a modal driven by this only reads while it is
 * open. `doubtful` lists only the faces in question, those somebody asked about first.
 *
 * `beforePrepend` is called while the old list is still drawn, for holding the reader's place.
 */
export function usePersonFaces(
  personPath: string | null,
  { doubtful: onlyDoubtful = false, beforePrepend }: { doubtful?: boolean; beforePrepend?: () => void } = {},
): UsePersonFacesResult {
  const [person, setPerson] = useState<FacePerson | null>(null);
  const [faces, setFaces] = useState<PersonFace[]>([]);
  const [total, setTotal] = useState(0);
  const [doubtful, setDoubtful] = useState(0);
  const [dates, setDates] = useState<FaceDates | null>(null);
  const [startOffset, setStartOffset] = useState(0);
  const [nextOffset, setNextOffset] = useState<number | null>(null);
  const [seams, setSeams] = useState<ReadonlySet<string>>(new Set<string>());
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadingNewer, setLoadingNewer] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const list = `person-faces ${shq(personPath ?? '')} ${onlyDoubtful ? '--doubtful --sort doubt' : '--sort newest'}`;
  // The date sought in the list it was sought in: another list starts at its start.
  const [sought, setSought] = useState<{ list: string; date: string } | null>(null);
  const at = sought?.list === list ? sought.date : null;
  const [soughtDate, setSoughtDate] = useState<string | null>(null);
  // Which list is on screen, so switching lists shows a loader rather than the old one.
  const loadedListRef = useRef<string | null>(null);
  const facesRef = useRef<PersonFace[]>([]);
  facesRef.current = faces;
  // Bumped by every first-page load, so a page that lands after the list changed is dropped.
  const generationRef = useRef(0);
  // A first page on its way replaces the list, so nothing is added to the old one meanwhile.
  const replacingRef = useRef(false);
  const loadingMoreRef = useRef(false);
  const loadingNewerRef = useRef(false);

  const fetchFaces = useCallback(async () => {
    const generation = ++generationRef.current;
    if (!personPath) {
      setPerson(null);
      setFaces([]);
      setTotal(0);
      setDoubtful(0);
      setDates(null);
      setStartOffset(0);
      setNextOffset(null);
      setError(null);
      loadedListRef.current = null;
      return;
    }
    const initial = loadedListRef.current !== list;
    replacingRef.current = true;
    try {
      if (initial) setLoading(true);
      setError(null);
      const result = await execCommand<FaceListResult>(at ? `${list} --at ${at}` : list);
      if (generation !== generationRef.current) return;
      setPerson(result.person ?? null);
      setFaces(result.faces ?? []);
      setTotal(result.total ?? 0);
      setDoubtful(result.doubtful ?? 0);
      setDates(result.dates ?? null);
      setStartOffset(result.offset ?? 0);
      setNextOffset(result.nextOffset ?? null);
      setSeams(new Set<string>());
      setSoughtDate(at);
      loadedListRef.current = list;
    } catch (err) {
      if (generation !== generationRef.current) return;
      setError(err instanceof Error ? err : new Error(String(err)));
      if (initial) {
        setFaces([]);
        setTotal(0);
        setDates(null);
        setStartOffset(0);
        setNextOffset(null);
      }
    } finally {
      if (generation === generationRef.current) {
        replacingRef.current = false;
        setLoading(false);
      }
    }
  }, [personPath, list, at]);

  useEffect(() => {
    fetchFaces();
  }, [fetchFaces]);

  const seek = useCallback((date: string | null) => setSought(date === null ? null : { list, date }), [list]);

  const loadMore = useCallback(async () => {
    if (nextOffset === null || replacingRef.current || loadingMoreRef.current) return;
    const generation = generationRef.current;
    loadingMoreRef.current = true;
    setLoadingMore(true);
    try {
      const page = await execCommand<FaceListResult>(`${list} --offset ${nextOffset}`);
      if (generation !== generationRef.current) return;
      setFaces((current) => {
        // A face can shift across a page edge if another tab moved faces in the meantime.
        const have = new Set(current.map((face) => face.facePath));
        return [...current, ...(page.faces ?? []).filter((face) => !have.has(face.facePath))];
      });
      setTotal(page.total ?? 0);
      setDoubtful(page.doubtful ?? 0);
      setNextOffset(page.nextOffset ?? null);
    } catch (err) {
      if (generation === generationRef.current) setError(err instanceof Error ? err : new Error(String(err)));
    } finally {
      loadingMoreRef.current = false;
      setLoadingMore(false);
    }
  }, [list, nextOffset]);

  const loadNewer = useCallback(async () => {
    if (startOffset === 0 || replacingRef.current || loadingNewerRef.current) return;
    const generation = generationRef.current;
    loadingNewerRef.current = true;
    setLoadingNewer(true);
    try {
      const from = Math.max(0, startOffset - NEWER_PAGE);
      const newer: PersonFace[] = [];
      // A page cut short by its byte budget is followed until it meets the loaded faces.
      for (let offset: number | undefined = from; offset !== undefined && offset < startOffset;) {
        const page: FaceListResult = await execCommand<FaceListResult>(`${list} --offset ${offset} --limit ${startOffset - offset}`);
        if (generation !== generationRef.current) return;
        newer.push(...page.faces);
        offset = page.nextOffset;
      }
      const first = facesRef.current[0]?.facePath;
      beforePrepend?.();
      if (first) setSeams((current) => new Set([...current, first]));
      setFaces((current) => {
        const have = new Set(current.map((face) => face.facePath));
        return [...newer.filter((face) => !have.has(face.facePath)), ...current];
      });
      setStartOffset(from);
    } catch (err) {
      if (generation === generationRef.current) setError(err instanceof Error ? err : new Error(String(err)));
    } finally {
      loadingNewerRef.current = false;
      setLoadingNewer(false);
    }
  }, [list, startOffset, beforePrepend]);

  const removeFaces = useCallback((paths: string[]) => {
    const removed = new Set(paths);
    const gone = facesRef.current.filter((face) => removed.has(face.facePath));
    const doubts = gone.filter((face) => face.doubt).length;
    if (doubts > 0) setDoubtful((current) => Math.max(0, current - doubts));
    setFaces((current) => current.filter((face) => !removed.has(face.facePath)));
    setDates((current) => current && withoutDates(current, gone));
    setTotal((current) => Math.max(0, current - removed.size));
    // Removed faces were all loaded, so everything after them moves up by as many.
    setNextOffset((current) => current === null ? null : Math.max(0, current - removed.size));
    setPerson((value) => value ? { ...value, faceCount: Math.max(0, value.faceCount - removed.size) } : value);
  }, []);

  return {
    person,
    faces,
    total,
    doubtful,
    dates,
    loading,
    loadingMore,
    hasMore: nextOffset !== null,
    loadMore,
    loadingNewer,
    hasNewer: startOffset > 0,
    loadNewer,
    seek,
    soughtDate,
    seams,
    error,
    refetch: fetchFaces,
    removeFaces,
  };
}
