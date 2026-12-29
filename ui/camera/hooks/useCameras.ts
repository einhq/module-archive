import { CAMERAS_ROOT } from '@archive/paths';
import { useCallback, useEffect, useState } from 'react';
import { execCommand } from '@ein/ui/signals';
import type { CameraListEntry, CameraProposal, ScanResult } from '@archive/camera/api';
import { adoptProposal } from '../lib/link-camera.ts';
export type { CameraListEntry, CameraProposal } from '@archive/camera/api';

export { CAMERAS_ROOT };

type UseCamerasResult = {
  cameras: CameraListEntry[];
  loading: boolean;
  /** With `count`: the answer to what each camera took is in, or will not come. */
  counted: boolean;
  error: Error | null;
  refetch: () => void;
  /** Proposals from the last scan this session; null until one has run. */
  scan: ScanResult | null;
  scanning: boolean;
  scanError: string | null;
  runScan: () => Promise<void>;
  /**
   * Give an already-registered camera the fingerprint it was missing, then link
   * the media that fingerprint identifies.
   */
  adopt: (proposal: CameraProposal) => Promise<number>;
};

/**
 * The camera registry (`camera-list`). `count` has it say what each camera took as well, which takes
 * a moment in a large archive: the cameras are there first, and what they took follows.
 *
 * The scan for *unregistered* cameras is deliberately not part of the load: it
 * is a question about the whole media corpus rather than about this directory,
 * and it is asked only when somebody opens that view.
 */
export function useCameras({ count = false }: { count?: boolean } = {}): UseCamerasResult {
  const [cameras, setCameras] = useState<CameraListEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [counted, setCounted] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const [scan, setScan] = useState<ScanResult | null>(null);
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);

  const fetchCameras = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);
      setCameras(await execCommand<CameraListEntry[]>('camera-list'));
    } catch (err) {
      setError(err instanceof Error ? err : new Error(String(err)));
      setCameras([]);
    } finally {
      setLoading(false);
    }
    if (!count) return;
    try {
      setCameras(await execCommand<CameraListEntry[]>('camera-list --count'));
    } catch {
      // The cameras stand without it.
    } finally {
      setCounted(true);
    }
  }, [count]);

  useEffect(() => {
    fetchCameras();
  }, [fetchCameras]);

  const runScan = useCallback(async () => {
    try {
      setScanning(true);
      setScanError(null);
      setScan(await execCommand<ScanResult>('camera-scan'));
    } catch (err) {
      setScanError(err instanceof Error ? err.message : String(err));
      setScan(null);
    } finally {
      setScanning(false);
    }
  }, []);

  const adopt = useCallback(async (proposal: CameraProposal): Promise<number> => {
    const linked = await adoptProposal(proposal);
    await Promise.all([fetchCameras(), runScan()]);
    return linked;
  }, [fetchCameras, runScan]);

  return { cameras, loading, counted, error, refetch: fetchCameras, scan, scanning, scanError, runScan, adopt };
}
