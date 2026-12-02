<script setup lang="ts">
defineProps<{ name: string; size?: number }>()
const paths: Record<string,string> = {
  library: 'M4 4h5v16H4z M12 4h3v16h-3z M18 4l3 15',
  plus: 'M12 5v14 M5 12h14', search: 'M21 21l-5-5 M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0',
  settings: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8 M9 3h6l1 3 3 1 2 5-2 5-3 1-1 3H9l-1-3-3-1-2-5 2-5 3-1z',
  disc: 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0 M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0',
  note: 'M9 18V5l11-2v13 M9 8l11-2 M9 18c0 4-7 5-7 1s7-5 7-1 M20 16c0 4-7 5-7 1s7-5 7-1',
  close: 'M6 6l12 12 M18 6L6 18', check: 'M4 12l5 5L20 6',
  download: 'M12 3v12 M7 10l5 5 5-5 M4 16v5h16v-5',
  external: 'M14 3h7v7 M21 3L10 14 M10 3H3v18h18v-7',
  logout: 'M9 4H3v16h6 M14 8l4 4-4 4 M7 12h11',
  lock: 'M6 10h12v11H6z M8 10V6a4 4 0 0 1 8 0v4',
  key: 'M14 10a6 6 0 1 1-12 0 6 6 0 0 1 12 0 M14 10h8 M18 10v4 M21 10v3',
  users: 'M9 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8 M2 21v-3a7 5 0 0 1 14 0v3 M17 4a4 4 0 0 1 0 8 M19 15q3 0 3 6',
  edit: 'M14 5l5 5 M3 21l5-1L21 7l-4-4L4 16z',
  trash: 'M3 6h18 M9 6V3h6v3 M5 6l1 15h12l1-15 M10 10v7 M14 10v7',
  text: 'M4 5h16 M4 10h16 M4 15h10 M4 20h7',
  grid: 'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
  list: 'M8 5h13 M8 12h13 M8 19h13 M3 5h.1 M3 12h.1 M3 19h.1',
  chevron: 'M9 5l7 7-7 7'
}
</script>
<template><svg :width="size || 20" :height="size || 20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path :d="paths[name] || paths.disc"/></svg></template>
