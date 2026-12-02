<script setup lang="ts">
import { ref, watch, computed } from 'vue'
const props = defineProps<{ url?: string; title: string; artist?: string }>()
const failed = ref(false)
watch(() => props.url, () => failed.value = false)
const hue = computed(() => Array.from(props.artist || props.title).reduce((a,c)=>a+c.charCodeAt(0)*7,0)%360)
</script>
<template><div class="cover" :style="{ '--cover-hue': hue }"><img v-if="url && !failed" :src="url" :alt="`${title} cover`" loading="lazy" referrerpolicy="no-referrer" @error="failed = true"><div v-else class="cover-fallback" role="img" :aria-label="`${title} — no cover artwork`"><div class="vinyl"><i/></div><span>{{ artist || title }}</span></div></div></template>
