import { useEffect, useRef, useState } from "react";

// Native BarcodeDetector where it exists (Android Chrome), ZXing-WASM elsewhere (iPhone, iPad, Mac Safari).
type Detector = { detect(src: HTMLVideoElement): Promise<{ rawValue: string; format: string }[]> };
const FORMATS = ["ean_13", "ean_8", "upc_a", "upc_e", "code_128"];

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

/**
 * Camera barcode scanner. Calls onCode once per barcode; the same code is
 * ignored for 2.5 seconds so a book held in view isn't added twice.
 */
export function CameraScanner({ onCode, onClose }: { onCode: (code: string) => void; onClose: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState<string | null>(null);
  const last = useRef<{ code: string; at: number }>({ code: "", at: 0 });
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
              const f = found[0];
              const now = performance.now();
              if (f && (f.rawValue !== last.current.code || now - last.current.at > 2500)) {
                last.current = { code: f.rawValue, at: now };
                navigator.vibrate?.(60);
                cb.current(f.rawValue);
              }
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
      <button type="button" onClick={onClose}>
        Close camera
      </button>
    </div>
  );
}
