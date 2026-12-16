// Audio conversion between the phone network (Twilio: 8 kHz, 8-bit G.711 mu-law) and Gemini Live
// (16 kHz 16-bit PCM in, 24 kHz 16-bit PCM out).

const BIAS = 0x84, CLIP = 32635;

export function mulawToPcm(byte: number): number {
  const u = ~byte & 0xff, sign = u & 0x80, exponent = (u >> 4) & 0x07, mantissa = u & 0x0f;
  const sample = (((mantissa << 3) + BIAS) << exponent) - BIAS;
  return sign ? -sample : sample;
}

export function pcmToMulaw(sample: number): number {
  const sign = sample < 0 ? 0x80 : 0;
  let s = Math.min(CLIP, Math.abs(sample)) + BIAS, exponent = 7;
  for (let mask = 0x4000; (s & mask) === 0 && exponent > 0; mask >>= 1) exponent--;
  const mantissa = (s >> (exponent + 3)) & 0x0f;
  return ~(sign | (exponent << 4) | mantissa) & 0xff;
}

/** Twilio media payload (base64 mu-law 8 kHz) -> Gemini input (base64 PCM16 16 kHz). */
export function twilioToGemini(payload: string): string {
  const mu = Buffer.from(payload, "base64"), out = new Int16Array(mu.length * 2);
  let prev = mu.length ? mulawToPcm(mu[0]) : 0;
  for (let i = 0; i < mu.length; i++) {
    const cur = mulawToPcm(mu[i]);
    out[i * 2] = (prev + cur) >> 1; // linear 2x upsample
    out[i * 2 + 1] = cur;
    prev = cur;
  }
  return Buffer.from(out.buffer).toString("base64");
}

/** Gemini output (PCM16 24 kHz) -> phone (mu-law 8 kHz), with a low-pass filter before 3:1 decimation. Keeps state between chunks. */
export class GeminiToTwilio {
  private taps: Float32Array;
  private history: Float32Array;
  private phase = 0;
  constructor() {
    const n = 31, cutoff = 3400 / 24000, mid = (n - 1) / 2;
    this.taps = new Float32Array(n); let sum = 0;
    for (let i = 0; i < n; i++) {
      const x = i - mid, sinc = x === 0 ? 2 * cutoff : Math.sin(2 * Math.PI * cutoff * x) / (Math.PI * x);
      this.taps[i] = sinc * (0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (n - 1))); sum += this.taps[i];
    }
    for (let i = 0; i < n; i++) this.taps[i] /= sum;
    this.history = new Float32Array(n - 1);
  }
  convert(base64Pcm24k: string): Buffer {
    const raw = Buffer.from(base64Pcm24k, "base64");
    const samples = new Int16Array(raw.buffer, raw.byteOffset, Math.floor(raw.length / 2));
    const pad = this.taps.length - 1, buf = new Float32Array(pad + samples.length);
    buf.set(this.history); for (let i = 0; i < samples.length; i++) buf[pad + i] = samples[i];
    this.history = buf.slice(buf.length - pad);
    const out: number[] = [];
    let i = this.phase;
    for (; i < samples.length; i += 3) {
      let acc = 0; for (let k = 0; k < this.taps.length; k++) acc += this.taps[k] * buf[pad + i - k];
      out.push(pcmToMulaw(Math.round(acc)));
    }
    this.phase = i - samples.length;
    return Buffer.from(out);
  }
}
