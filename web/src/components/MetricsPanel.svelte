<script lang="ts">
  import { turns, usage } from "../lib/stores";
</script>

<section>
  <h2>Métricas</h2>
  <table>
      <thead>
        <tr><th>Turno</th><th>Cola silencio</th><th>Debounce</th><th>1er token LLM</th><th>1er audio TTS</th><th>Interrumpido</th></tr>
      </thead>
      <tbody>
        {#each $turns as t}
          <tr>
            <td>{t.turnIndex + 1}</td>
            <td>{t.silenceTailMs} ms</td>
            <td>{t.sttFinalMs} ms</td>
            <td>{t.llmFirstTokenMs} ms</td>
            <td>{t.ttsFirstAudioMs} ms</td>
            <td>{t.interrupted ? "sí" : "no"}</td>
          </tr>
        {/each}
      </tbody>
  </table>

  {#if $usage}
    <h3>Consumo de la llamada</h3>
    <ul>
      <li>STT: {$usage.sttSeconds.toFixed(1)} s de audio</li>
      <li>LLM: {$usage.llmInputTokens} tokens entrada / {$usage.llmOutputTokens} salida</li>
      <li>TTS: {$usage.ttsChars} caracteres</li>
      <li><strong>Costo estimado: ${$usage.estimatedCostUsd.toFixed(4)}</strong></li>
    </ul>
  {/if}
</section>

<style>
  table { border-collapse: collapse; width: 100%; }
  th, td { border: 1px solid #ddd; padding: 0.3rem 0.6rem; text-align: right; }
</style>
