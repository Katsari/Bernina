/**
 * Chromium flags that pick the renderer for headless shots and flights.
 *
 * Default is SwiftShader, which draws on the CPU so any box gives the same
 * picture. `SHOTS_GPU=1` renders on the machine's GPU through ANGLE and
 * OpenGL instead: many times faster, but pixels can differ between drivers,
 * so gate renders stay on SwiftShader.
 */
export function glArgs(): string[] {
  if (process.env.SHOTS_GPU === '1') {
    return ['--use-angle=gl', '--ignore-gpu-blocklist', '--enable-gpu']
  }
  return ['--use-angle=swiftshader', '--enable-unsafe-swiftshader']
}

/**
 * WebGPU on the machine's GPU. Linux Chromium hides `navigator.gpu` behind
 * the unsafe flag and needs Vulkan for a hardware adapter; without it the
 * only adapter is SwiftShader.
 */
export function webgpuArgs(): string[] {
  return ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-angle=gl', '--ignore-gpu-blocklist', '--enable-gpu']
}
