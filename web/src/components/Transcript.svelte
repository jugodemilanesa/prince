<script lang="ts">
  import { transcript } from "../lib/stores";
</script>

<section>
  <h2>Transcripción</h2>
  <div class="log">
    {#each $transcript as entry}
      <p class="entry {entry.who}" class:partial={entry.partial}>
        <strong>{entry.who === "user" ? "Vos" : "IA"}:</strong> {entry.text}
      </p>
    {/each}
  </div>
</section>

<style>
  .log { max-height: 300px; overflow-y: auto; border: 1px solid #ddd; padding: 0.5rem; border-radius: 6px; }
  .entry.user { color: #1565c0; }
  .entry.ai { color: #2e7d32; }
  .entry.partial { opacity: 0.5; font-style: italic; }
</style>
