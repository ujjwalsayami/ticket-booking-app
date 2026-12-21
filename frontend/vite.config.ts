/// <reference types="vitest/config" />
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],
  test: { environment: 'jsdom', include: ['src/**/*.test.{ts,tsx}'] },
  server: {
    port: 5173,
    // Same-origin /api in dev, exactly like nginx does in the container: no CORS needed anywhere.
    proxy: { '/api': 'http://localhost:4000' },
  },
});
