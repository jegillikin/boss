// Uses the browser's BarcodeDetector where it exists (Chrome on Android),
// and the ZXing-WASM polyfill everywhere else (Safari on iPhone and iPad).
import { BarcodeDetector as Polyfill } from "barcode-detector/pure";

const FORMATS = ["ean_13", "ean_8", "upc_a", "upc_e", "code_128"];
const TARGET_MS = 1000;

const $ = (id) => document.getElementById(id);
const video = $("video");
const reads = [];
let stream = null;
let detector = null;
let armedAt = null;
let looping = false;
let engine = "";

async function makeDetector() {
  if ("BarcodeDetector" in window) {
    try {
      const supported = await window.BarcodeDetector.getSupportedFormats();
      if (supported.includes("ean_13")) {
        engine = "native";
        return new window.BarcodeDetector({ formats: FORMATS.filter((f) => supported.includes(f)) });
      }
    } catch { /* fall through to the polyfill */ }
  }
  engine = "zxing-wasm";
  return new Polyfill({ formats: FORMATS });
}

function record(code, format, input, ms) {
  reads.push({ code, format, input, ms, ua: navigator.userAgent });
  const tr = document.createElement("tr");
  const time = ms === null ? "n/a" : `${Math.round(ms)} ms`;
  tr.innerHTML = `<td>${reads.length}</td><td>${code}</td><td>${format}</td><td>${input}</td><td>${time}</td>`;
  $("log").prepend(tr);
  renderStats();
}

function renderStats() {
  const timed = reads.filter((r) => r.input.startsWith("camera") && r.ms !== null).map((r) => r.ms).sort((a, b) => a - b);
  if (!timed.length) {
    $("stats").textContent = `${reads.length} read(s). No timed camera reads yet.`;
    return;
  }
  const median = timed[Math.floor(timed.length / 2)];
  const under = timed.filter((t) => t <= TARGET_MS).length;
  const ok = median <= TARGET_MS;
  $("stats").innerHTML =
    `Camera (${engine}): ${timed.length} timed reads, median <b>${Math.round(median)} ms</b>, ` +
    `${under}/${timed.length} under 1 s. <span class="${ok ? "pass" : "fail"}">${ok ? "PASS" : "NOT YET"}</span>`;
}

async function loop() {
  if (!looping) return;
  if (armedAt !== null && video.readyState >= 2) {
    try {
      const found = await detector.detect(video);
      if (found.length && armedAt !== null) {
        const ms = performance.now() - armedAt;
        armedAt = null;
        const f = found[0];
        record(f.rawValue, f.format, `camera (${engine})`, ms);
        navigator.vibrate?.(60);
      }
    } catch (e) {
      console.warn(e);
    }
  }
  requestAnimationFrame(loop);
}

$("start").onclick = async () => {
  try {
    detector ??= await makeDetector();
    stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: "environment", width: { ideal: 1280 }, height: { ideal: 720 } },
      audio: false,
    });
    video.srcObject = stream;
    await video.play();
    looping = true;
    armedAt = performance.now();
    loop();
  } catch (e) {
    alert(`Camera failed: ${e.message}. The page must be opened over https.`);
  }
};
$("next").onclick = () => { armedAt = performance.now(); };
$("stop").onclick = () => {
  looping = false;
  armedAt = null;
  stream?.getTracks().forEach((t) => t.stop());
};

// Keyboard-wedge scanners type the digits fast and press Enter. People type
// about 150-300 ms per key; scanners send a key every few milliseconds to ~60 ms.
let wedgeStart = null;
let lastKey = null;
$("wedge").addEventListener("keydown", (e) => {
  const now = performance.now();
  if (wedgeStart === null) wedgeStart = now;
  if (e.key === "Enter") {
    const code = e.target.value.trim();
    const ms = (lastKey ?? now) - wedgeStart;
    const perKey = code.length > 1 ? ms / (code.length - 1) : Infinity;
    if (code) record(code, /^\d{13}$/.test(code) ? "ean_13" : "text", perKey < 80 ? "scanner" : "typed", ms);
    e.target.value = "";
    wedgeStart = null;
    lastKey = null;
  } else {
    lastKey = now;
  }
});

$("copy").onclick = async () => {
  const lines = ["#,code,format,input,ms,device", ...reads.map((r, i) => `${i + 1},${r.code},${r.format},${r.input},${r.ms === null ? "" : Math.round(r.ms)},"${r.ua}"`)];
  await navigator.clipboard.writeText(lines.join("\n"));
  $("copy").textContent = "Copied";
  setTimeout(() => ($("copy").textContent = "Copy results"), 1500);
};
$("clear").onclick = () => {
  reads.length = 0;
  $("log").innerHTML = "";
  renderStats();
};
