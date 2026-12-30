/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import react, { reactCompilerPreset } from '@vitejs/plugin-react';
import babel from '@rolldown/plugin-babel';
import tailwindcss from '@tailwindcss/vite';

// The build output is written to web/static/ui/ (fixed app.js/app.css entry names;
// hashed split chunks under chunks/ and font assets under fonts/) during local builds
// and the multi-stage Docker build. See AGENTS.md ("web/ui/").
export default defineConfig({
  base: './',
  plugins: [tailwindcss(), react(), babel({ presets: [reactCompilerPreset()] })],
  // Tests read the e-ink settle predicate from sidecars/ (raw import), outside this root.
  server: { fs: { allow: ['../..'] } },
  build: {
    outDir: '../static/ui',
    emptyOutDir: true,
    rolldownOptions: {
      // The JS entry, not index.html: index.html is only the dev-server shell.
      input: 'src/main.tsx',
      output: {
        entryFileNames: 'app.js',
        chunkFileNames: 'chunks/[name]-[hash].js',
        assetFileNames: (assetInfo) => {
          const name = assetInfo.names[0] ?? '';
          if (/\.(woff2?|ttf|otf)$/i.test(name)) {
            return 'fonts/[name]-[hash][extname]';
          }
          if (name === 'main.css') {
            return 'app[extname]';
          }
          return 'chunks/[name]-[hash][extname]';
        },
      },
    },
  },
  test: {
    environment: 'jsdom',
    css: true,
    setupFiles: ['src/test-utils/setup.ts'],
    restoreMocks: true,
    unstubGlobals: true,
    include: ['src/**/*.test.{ts,tsx}'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'json-summary'],
      include: ['src/**/*.{ts,tsx}'],
      exclude: ['src/**/*.test.{ts,tsx}', 'src/**/types.ts', 'src/test-utils/**'],
      thresholds: {
        statements: 95,
        branches: 90,
        functions: 95,
        lines: 95,
      },
    },
  },
});
