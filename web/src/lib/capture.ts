import { float32ToInt16 } from "./pcm";

export interface CaptureFrame {
  pcm: ArrayBuffer; // PCM16 listo para el WebSocket
  level: number;    // RMS del frame (0..1), para el VAD del barge-in
}

// Pide el mic con cancelación de eco (crítico para que la IA no se auto-interrumpa),
// lo procesa a 16 kHz y entrega frames PCM16 + nivel para el WebSocket.
export async function startCapture(onFrame: (frame: CaptureFrame) => void): Promise<() => void> {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1, sampleRate: 16000 },
  });
  const ctx = new AudioContext({ sampleRate: 16000 });
  await ctx.audioWorklet.addModule("/worklet/capture-processor.js");
  const source = ctx.createMediaStreamSource(stream);
  const node = new AudioWorkletNode(ctx, "capture-processor");
  node.port.onmessage = (ev: MessageEvent<{ pcm: Float32Array; level: number }>) => {
    onFrame({ pcm: float32ToInt16(ev.data.pcm).buffer, level: ev.data.level });
  };
  source.connect(node);
  return () => {
    node.disconnect(); source.disconnect();
    stream.getTracks().forEach((t) => t.stop());
    void ctx.close();
  };
}
