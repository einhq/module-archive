import { useCallback, useMemo } from 'react';
import type { MediaSpeaker } from '@archive/media/api';
import type { Span } from '@archive/media/speakers';
import { usePersistedState } from '@ein/ui/hooks';
import { attachSpeakers, cueAt, namesVoices } from '../lib/vtt.ts';
import { useTranscriptCues } from './useTranscriptCues.ts';

/** A recording's transcript as the players are told of it: its language, its voices, and the time said to be nobody's. */
export type PlayerTranscript = { language?: string; speakers: MediaSpeaker[]; clearedTurns: Span[] };

/**
 * What the subtitle button and the native track call the transcript's language.
 *
 * Whisper reports an ISO-639-1 code; `Intl.DisplayNames` turns it into the viewer's own word for
 * that language. It throws on a code it does not know, so the code itself is the fallback.
 */
export function transcriptLabel(language?: string): string {
  if (!language) return 'Transcript';
  try {
    return new Intl.DisplayNames(undefined, { type: 'language' }).of(language) ?? language;
  } catch {
    return language;
  }
}

/**
 * The subtitles of the lightbox's video and audio players: whether they show, the line at a
 * time (`lineAt`), and the switch. On until the viewer turns them off, which is remembered for both
 * players. `on` is false without a transcript, and nothing is fetched while it is.
 */
export function useSubtitles(transcript: PlayerTranscript | undefined, transcriptUrl: string) {
  const [preference, setPreference] = usePersistedState<'on' | 'off'>('player.subtitles', 'on');
  const on = transcript !== undefined && preference === 'on';
  const toggle = useCallback(() => setPreference(preference === 'on' ? 'off' : 'on'), [setPreference, preference]);
  const { cues } = useTranscriptCues(on ? transcriptUrl : null);
  const speakers = transcript?.speakers;
  const cleared = transcript?.clearedTurns;
  const spoken = useMemo(() => (cues ? attachSpeakers(cues, speakers ?? [], cleared) : null), [cues, speakers, cleared]);
  const lineAt = useCallback((seconds: number) => spoken ? cueAt(spoken, seconds) : undefined, [spoken]);
  const namedVoices = namesVoices(speakers ?? []);
  return { on, toggle, setPreference, lineAt, namedVoices };
}
