<script lang="ts">
  import { callConfig, callState } from "../lib/stores";

  const voices = [
    { id: "aura-2-celeste-es", label: "Celeste (es)" },
    { id: "aura-2-estrella-es", label: "Estrella (es)" },
    { id: "aura-2-nestor-es", label: "Néstor (es)" },
  ];
</script>

<section>
  <h2>Configuración <small>(aplica en la próxima llamada)</small></h2>
  <fieldset disabled={$callState !== "idle"}>
    <label>Prompt del sistema
      <textarea rows="4" bind:value={$callConfig.systemPrompt}></textarea>
    </label>
    <label>Voz
      <select bind:value={$callConfig.voice}>
        {#each voices as v}<option value={v.id}>{v.label}</option>{/each}
      </select>
    </label>
    <label>Fin de turno (ms de silencio)
      <input type="number" min="1000" max="5000" step="100" bind:value={$callConfig.utteranceEndMs} />
    </label>
  </fieldset>
</section>

<style>
  label { display: block; margin-bottom: 0.8rem; }
  textarea, select, input { display: block; width: 100%; margin-top: 0.3rem; }
</style>
