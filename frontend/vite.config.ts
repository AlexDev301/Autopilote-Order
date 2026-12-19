import react from '@vitejs/plugin-react';
import { fileURLToPath, URL } from 'node:url';
import { defineConfig, loadEnv } from 'vite';

// Dev: запросы /api проксируются на бэкенд - фронт и API на одном origin,
// поэтому httpOnly-cookie с refresh-токеном (путь /api/auth) работает без CORS.
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  return {
    plugins: [react()],
    resolve: {
      alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) }
    },
    server: {
      port: 5173,
      proxy: {
        // Именно '/api/' со слешем: иначе прокси перехватит и страницу панели /api-keys
        '/api/': { target: env.VITE_PROXY_TARGET || 'http://localhost:3000', changeOrigin: false }
      }
    },
    build: {
      sourcemap: true,
      rollupOptions: {
        output: {
          // Крупные библиотеки - отдельными чанками: лучше кэшируются между релизами
          manualChunks(id) {
            if (!id.includes('node_modules')) return undefined;
            // Даты и таблица нужны не на всех страницах - отдельные чанки, грузятся по требованию
            if (id.includes('@mantine/dates')) return 'mantine-dates';
            if (id.includes('mantine-datatable')) return 'datatable';
            if (id.includes('@mantine')) return 'mantine';
            if (id.includes('@tabler/icons-react')) return 'icons';
            if (id.includes('react-router') || id.includes('react-dom') || /node_modules\/react\//.test(id)) return 'react';
            return 'vendor';
          }
        }
      }
    },
    test: {
      environment: 'node',
      include: ['src/**/*.test.ts']
    }
  };
});
