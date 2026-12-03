import { defineConfig } from 'vite';
import { galleryApi } from './server/gallery-api.js';

export default defineConfig({
  plugins: [galleryApi()],
  server: {
    host: '127.0.0.1',
    cors: false,
    fs: {
      deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', '**/.gallery-data/**', '**/projects/**'],
    },
    watch: {
      ignored: ['**/.gallery-data/**', '**/exports/**', '**/projects/**', '**/galleries/**', '**/vids/**'],
    },
  },
});
