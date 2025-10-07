import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  // Use relative base in production so bundled assets load correctly in Tauri
  // (fixes missing CSS/background when running the packaged app)
  base: process.env.TAURI_DEBUG ? '/' : './',
  plugins: [react()],
  server: {
    port: 5173,
    strictPort: true,
  },
  clearScreen: false,
}); 