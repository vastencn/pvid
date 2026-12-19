import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import { galleryApi } from './server/gallery-api.js';

const rootDir = path.dirname(fileURLToPath(import.meta.url));
const localProjectsDir = path.join(rootDir, 'projects').replace(/\\/g, '/');

export default defineConfig({
  plugins: [galleryApi()],
  server: {
    host: '127.0.0.1',
    cors: false,
    fs: {
      deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', '**/.gallery-data/**', localProjectsDir, `${localProjectsDir}/**`],
    },
    watch: {
      ignored: ['**/.gallery-data/**', '**/exports/**', `${localProjectsDir}/**`, '**/galleries/**', '**/vids/**'],
    },
  },
});
