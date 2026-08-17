<script lang="ts">
  import CallControls from "./components/CallControls.svelte";
  import Transcript from "./components/Transcript.svelte";
  import MetricsPanel from "./components/MetricsPanel.svelte";
  import ConfigPanel from "./components/ConfigPanel.svelte";
  import { lastError } from "./lib/stores";
</script>

<main>
  <h1>Prince — llamada con IA</h1>
  <CallControls />
  {#if $lastError}<p class="error">{$lastError}</p>{/if}
  <div class="grid">
    <div><Transcript /><ConfigPanel /></div>
    <MetricsPanel />
  </div>
</main>

<style>
  main { max-width: 1100px; margin: 0 auto; padding: 2rem; font-family: system-ui, sans-serif; }
  .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 2rem; margin-top: 1.5rem; }
  .error { color: #c62828; }
</style>
