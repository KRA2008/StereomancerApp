<script setup lang="ts">
import { ref, onMounted } from 'vue';
import { context } from '@devvit/web/client';

const count = ref(0);
const postId = context.postId ?? 'unknown';

async function fetchCount() {
  const res = await fetch('/api/count');
  const data = await res.json();
  count.value = data.count;
}

async function increment() {
  const res = await fetch('/api/increment', { method: 'POST' });
  const data = await res.json();
  count.value = data.count;
}

onMounted(fetchCount);
</script>

<template>
  <div style="padding: 16px; font-family: sans-serif;">
    <h2>Vue.js on Devvit</h2>
    <p>Post ID: {{ postId }}</p>
    <button @click="increment">Count is: {{ count }}</button>
  </div>
</template>
