<script lang="ts">
  import { CallConnection } from "../lib/connection";
  import { callState, callConfig, transcript, turns, usage } from "../lib/stores";

  let conn: CallConnection | null = null;

  async function toggleCall() {
    if ($callState === "idle") {
      transcript.set([]); turns.set([]); usage.set(null);
      conn = new CallConnection();
      await conn.start($callConfig);
    } else {
      conn?.hangUp(); conn = null;
    }
  }

  const labels: Record<string, string> = {
    idle: "Sin llamada", listening: "Escuchando…", thinking: "Pensando…", speaking: "Hablando",
  };
</script>

<div class="controls">
  <button class:active={$callState !== "idle"} on:click={toggleCall}>
    {$callState === "idle" ? "📞 Llamar" : "🔴 Colgar"}
  </button>
  <span class="state state-{$callState}">{labels[$callState]}</span>
</div>

<style>
  .controls { display: flex; align-items: center; gap: 1rem; }
  button { font-size: 1.2rem; padding: 0.6rem 1.4rem; cursor: pointer; }
  .state { font-weight: 600; }
  .state-listening { color: #2e7d32; }
  .state-thinking { color: #f9a825; }
  .state-speaking { color: #1565c0; }
</style>
