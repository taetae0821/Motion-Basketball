// Copies MediaPipe WASM files from node_modules into public/ and downloads the pretrained
// models once, so the game runs from local files. Failures are non-fatal: the app falls
// back to the official CDN URLs at runtime.
import { copyFile, mkdir, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const wasmSrc = join(root, 'node_modules', '@mediapipe', 'tasks-vision', 'wasm')
const outDir = join(root, 'public', 'mediapipe')

const WASM_FILES = [
  'vision_wasm_internal.js',
  'vision_wasm_internal.wasm',
  'vision_wasm_module_internal.js',
  'vision_wasm_module_internal.wasm',
]

export const MODELS = {
  'pose_landmarker_lite.task':
    'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/latest/pose_landmarker_lite.task',
  'hand_landmarker.task':
    'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/latest/hand_landmarker.task',
}

const exists = async (p) => {
  try {
    return (await stat(p)).size > 0
  } catch {
    return false
  }
}

async function copyWasm() {
  await mkdir(join(outDir, 'wasm'), { recursive: true })
  for (const f of WASM_FILES) {
    const src = join(wasmSrc, f)
    if (!(await exists(src))) {
      console.warn(`[mediapipe] ${f} not found in node_modules (skipped)`)
      continue
    }
    await copyFile(src, join(outDir, 'wasm', f))
  }
  console.log('[mediapipe] wasm files ready in public/mediapipe/wasm')
}

async function downloadModels() {
  await mkdir(join(outDir, 'models'), { recursive: true })
  for (const [name, url] of Object.entries(MODELS)) {
    const dest = join(outDir, 'models', name)
    if (await exists(dest)) continue
    try {
      const res = await fetch(url)
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      await writeFile(dest, Buffer.from(await res.arrayBuffer()))
      console.log(`[mediapipe] downloaded ${name}`)
    } catch (e) {
      console.warn(`[mediapipe] could not download ${name} (${e.message}); the app will use the CDN instead`)
    }
  }
}

await copyWasm()
if (!process.argv.includes('--no-download')) await downloadModels()
