import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// Served from https://scribble-solutions.github.io/shopping-list/
export default defineConfig({
  base: '/shopping-list/',
  plugins: [react()],
})
