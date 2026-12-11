// Reads a QR code with the phone's camera (used by the iPhone hosting beta to swap codes).
import jsQR from 'jsqr';

export interface Scanner {
  result: Promise<string>;
  stop(): void;
}

/** Asks for the camera once, so later codes carry this phone's real Wi-Fi address. */
export async function allowCamera(): Promise<boolean> {
  try {
    const s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
    s.getTracks().forEach((t) => t.stop());
    return true;
  } catch {
    return false;
  }
}

export function scan(box: HTMLElement, accept: (s: string) => boolean = () => true): Scanner {
  const video = document.createElement('video');
  video.setAttribute('playsinline', '');
  video.muted = true;
  box.append(video);
  const cv = document.createElement('canvas'), c = cv.getContext('2d', { willReadFrequently: true })!;
  let stream: MediaStream | null = null, timer: ReturnType<typeof setTimeout> | null = null, stopped = false;
  const stop = () => {
    stopped = true;
    if (timer) clearTimeout(timer);
    stream?.getTracks().forEach((t) => t.stop());
    video.remove();
  };
  const result = new Promise<string>((done, fail) => {
    navigator.mediaDevices
      .getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1280 } }, audio: false })
      .then((s) => {
        if (stopped) return s.getTracks().forEach((t) => t.stop());
        stream = s;
        video.srcObject = s;
        void video.play();
        const look = () => {
          if (stopped) return;
          if (video.readyState >= 2 && video.videoWidth) {
            const k = Math.min(1, 640 / Math.max(video.videoWidth, video.videoHeight));
            cv.width = Math.round(video.videoWidth * k);
            cv.height = Math.round(video.videoHeight * k);
            c.drawImage(video, 0, 0, cv.width, cv.height);
            const img = c.getImageData(0, 0, cv.width, cv.height);
            const q = jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' });
            if (q?.data && accept(q.data)) {
              stop();
              return done(q.data);
            }
          }
          timer = setTimeout(look, 120);
        };
        look();
      })
      .catch(() => fail(new Error('The camera is not available. Allow camera access for this page in your browser settings.')));
  });
  return { result, stop };
}
