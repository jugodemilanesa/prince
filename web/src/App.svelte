<script lang="ts">
  import CallControls from "./components/CallControls.svelte";
  import { lastError } from "./lib/stores";
</script>

<main>
  <h1>Prince — llamada con IA</h1>
  <CallControls />
  {#if $lastError}<p class="error">{$lastError}</p>{/if}
</main>

<style>
  main { max-width: 960px; margin: 0 auto; padding: 2rem; font-family: system-ui, sans-serif; }
  .error { color: #c62828; }
</style>
