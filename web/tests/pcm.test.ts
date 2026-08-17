import { expect, test } from "bun:test";
import { float32ToInt16, int16ToFloat32 } from "../src/lib/pcm";

test("float32 [-1,1] mapea a int16 y con clipping en los extremos", () => {
  const out = float32ToInt16(new Float32Array([0, 0.5, 1, -1, 1.5, -1.5]));
  expect(Array.from(out)).toEqual([0, 16383, 32767, -32768, 32767, -32768]);
});

test("la ida y vuelta conserva la señal con error mínimo", () => {
  const src = new Float32Array([0.25, -0.75, 0.99]);
  const back = int16ToFloat32(float32ToInt16(src));
  for (let i = 0; i < src.length; i++) expect(Math.abs(back[i] - src[i])).toBeLessThan(0.001);
});
