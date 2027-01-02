import { useEffect, useRef, useState } from "react";

// Native BarcodeDetector where it exists (Android Chrome), ZXing-WASM elsewhere (iPhone, iPad, Mac Safari).
type Detector = { detect(src: HTMLVideoElement): Promise<{ rawValue: string; format: string }[]> };
const FORMATS = ["ean_13", "ean_8", "upc_a", "upc_e", "code_128", "code_39", "itf", "pdf417"];

async function makeDetector(): Promise<Detector> {
  const w = window as unknown as { BarcodeDetector?: { new (o: object): Detector; getSupportedFormats(): Promise<string[]> } };
  if (w.BarcodeDetector) {
    try {
      const supported = await w.BarcodeDetector.getSupportedFormats();
      if (supported.includes("ean_13")) return new w.BarcodeDetector({ formats: FORMATS.filter((f) => supported.includes(f)) });
    } catch {
      /* fall through */
    }
  }
  const { BarcodeDetector } = await import("barcode-detector/pure");
  return new BarcodeDetector({ formats: FORMATS as never }) as unknown as Detector;
}

/** A code seen again within this long of last being in view is a double scan. */
export const CAMERA_REPEAT_MS = 10_000;

/**
 * Camera barcode scanner. Calls onCode once per barcode. A code is ignored
 * while it stays in view and for 10 seconds after it was last seen, so a book
 * held or passed under the camera twice is added once. For more copies of
 * the same title, use the Qty box.
 */
export function CameraScanner({ onCode, onClose }: { onCode: (code: string) => void; onClose: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState<string | null>(null);
  const seen = useRef(new Map<string, number>());
  const [skipped, setSkipped] = useState<string | null>(null);
  const cb = useRef(onCode);
  cb.current = onCode;

  useEffect(() => {
    let stream: MediaStream | null = null;
    let stop = false;
    (async () => {
      try {
        const detector = await makeDetector();
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: "environment", width: { ideal: 1280 }, height: { ideal: 720 } },
          audio: false,
        });
        if (stop || !video.current) return;
        video.current.srcObject = stream;
        await video.current.play();
        const tick = async () => {
          if (stop || !video.current) return;
          if (video.current.readyState >= 2) {
            try {
              const found = await detector.detect(video.current);
              const now = performance.now();
              for (const f of found) {
                const prev = seen.current.get(f.rawValue);
                seen.current.set(f.rawValue, now); // still in view: keep extending the window
                if (prev !== undefined && now - prev < CAMERA_REPEAT_MS) {
                  if (now - prev > 1500) setSkipped(f.rawValue); // came back after leaving view
                  continue;
                }
                setSkipped(null);
                navigator.vibrate?.(60);
                cb.current(f.rawValue);
              }
              for (const [code, at] of seen.current) if (now - at > CAMERA_REPEAT_MS) seen.current.delete(code);
            } catch {
              /* a frame failed; try the next */
            }
          }
          requestAnimationFrame(tick);
        };
        tick();
      } catch (e) {
        setError(`Camera unavailable: ${(e as Error).message}. BOSS must be opened over https.`);
      }
    })();
    return () => {
      stop = true;
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  return (
    <div className="camera">
      {error ? <p className="error">{error}</p> : <video ref={video} playsInline muted />}
      {skipped && <p className="muted small">Skipped a repeat scan of {skipped}. For more copies of one title, set Qty before scanning.</p>}
      <button type="button" onClick={onClose}>
        Close camera
      </button>
    </div>
  );
}
