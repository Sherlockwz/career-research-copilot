// 两次构建：扩展页面 + service worker 用 ES module；页面脚本打成单个 IIFE，供 scripting.executeScript 按需注入。
import { build } from 'vite'
import react from '@vitejs/plugin-react'
import { cpSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const watch = process.argv.includes('--watch') ? {} : null
const common = { root, configFile: false, logLevel: 'warn' }

await build({
  ...common,
  base: './',
  plugins: [react()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'chrome120',
    modulePreload: false,
    chunkSizeWarningLimit: 1500,
    watch,
    rollupOptions: {
      input: { widget: 'widget.html', manage: 'manage.html', background: 'src/background.ts' },
      output: {
        entryFileNames: (c) => (c.name === 'background' ? 'background.js' : 'assets/[name]-[hash].js'),
      },
    },
  },
})
await build({
  ...common,
  publicDir: false,
  build: {
    outDir: 'dist',
    emptyOutDir: false,
    target: 'chrome120',
    watch,
    lib: { entry: 'src/content/index.ts', formats: ['iife'], name: 'zhitian', fileName: () => 'content.js' },
  },
})
// 中文 PDF 需要 CMap，扫描件常用的 JBIG2 / JPEG2000 需要 wasm 解码器
for (const d of ['cmaps', 'standard_fonts', 'wasm']) cpSync(`${root}/node_modules/pdfjs-dist/${d}`, `${root}/dist/pdfjs/${d}`, { recursive: true })

console.log(watch ? '监听中，产物在 dist/' : '构建完成：dist/')
