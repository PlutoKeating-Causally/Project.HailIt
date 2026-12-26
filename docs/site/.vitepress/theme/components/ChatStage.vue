<script setup lang="ts">
import { useText } from '../i18n';
import PlusIcon from './PlusIcon.vue';

const t = useText();
</script>

<template>
  <figure class="stage">
    <div class="chat" role="group" :aria-label="t.chat.label">
      <div class="chat-head">{{ t.chat.name }}</div>
      <div class="chat-body">
        <p class="bubble mine">{{ t.chat.ask }}</p>
        <div class="from-bot">
          <img src="/logo.svg" alt="" width="36" height="36">
          <div class="said">
            <div class="who">HailIt<span>{{ t.chat.bot }}</span></div>
            <p class="bubble">{{ t.chat.first }}</p>
            <details class="process">
              <summary><span>✅ {{ t.chat.cardOne.title }}</span><PlusIcon /></summary>
              <ul><li v-for="[tool, arg] in t.chat.cardOne.steps" :key="arg"><b>{{ tool }}</b><code>{{ arg }}</code></li></ul>
            </details>
            <p class="bubble">{{ t.chat.second }}</p>
          </div>
        </div>
        <div class="mine-group">
          <p class="bubble mine">{{ t.chat.interject }}</p>
          <small>{{ t.chat.received }}</small>
        </div>
        <div class="from-bot">
          <img src="/logo.svg" alt="" width="36" height="36">
          <div class="said">
            <div class="who">HailIt<span>{{ t.chat.bot }}</span></div>
            <details class="process" open>
              <summary><span>✅ {{ t.chat.cardTwo.title }}</span><PlusIcon /></summary>
              <ul><li v-for="[tool, arg] in t.chat.cardTwo.steps" :key="arg"><b>{{ tool }}</b><code>{{ arg }}</code></li></ul>
            </details>
            <p class="bubble">{{ t.chat.last }}</p>
          </div>
        </div>
      </div>
      <div class="chat-input">{{ t.chat.input }}</div>
    </div>
    <figcaption>{{ t.chat.note }}</figcaption>
  </figure>
</template>
