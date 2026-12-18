import { defineConfig } from 'vite';
import tailwindcss from '@tailwindcss/vite';
export default defineConfig({
  plugins: [tailwindcss()],
  server: {
    port: 5180,
    strictPort: true,
    proxy: { '/api': process.env.JEV_API_ORIGIN || 'http://127.0.0.1:8765' },
  },
  preview: { port: 5180, strictPort: true },
});
