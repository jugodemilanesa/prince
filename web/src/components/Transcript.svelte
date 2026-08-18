<script lang="ts">
  import { tick } from "svelte";
  import { transcript } from "../lib/stores";

  let logEl: HTMLDivElement;
  let lastCount = 0;

  $: if ($transcript.length !== lastCount) {
    lastCount = $transcript.length;
    tick().then(() => {
      logEl.scrollTop = logEl.scrollHeight;
    });
  }
</script>

<section>
  <h2>Transcripción</h2>
  <div class="log" bind:this={logEl}>
    {#if $transcript.length === 0}
      <p class="empty">Sin mensajes todavía. Tocá "Llamar" y empezá a hablar.</p>
    {/if}
    {#each $transcript as entry}
      <div class="row {entry.who}">
        <span class="bubble" class:partial={entry.partial}>{entry.text}</span>
      </div>
    {/each}
  </div>
</section>

<style>
  .log {
    max-height: 320px;
    overflow-y: auto;
    border: 1px solid #e0e0e0;
    padding: 0.75rem;
    border-radius: 8px;
    display: flex;
    flex-direction: column;
    gap: 0.4rem;
    background: #fafafa;
  }
  .row { display: flex; }
  .row.user { justify-content: flex-end; }
  .row.ai { justify-content: flex-start; }
  .bubble {
    max-width: 80%;
    padding: 0.45rem 0.7rem;
    border-radius: 12px;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    font-size: 0.95rem;
    line-height: 1.35;
  }
  .user .bubble { background: #1976d2; color: #fff; border-bottom-right-radius: 3px; }
  .ai .bubble { background: #e8f5e9; color: #1b5e20; border-bottom-left-radius: 3px; }
  .bubble.partial { opacity: 0.6; font-style: italic; }
  .empty { color: #9e9e9e; font-style: italic; text-align: center; }
</style>
