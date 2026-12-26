/**
 * `draco3dgltf` ships no types. The pipeline only ever asks it for the two
 * factory functions, which it hands straight to gltf-transform as opaque
 * dependencies, so the modules themselves need no shape here.
 */
declare module 'draco3dgltf' {
  export type DracoModule = object

  export function createDecoderModule(options?: object): Promise<DracoModule>
  export function createEncoderModule(options?: object): Promise<DracoModule>

  const draco3d: {
    createDecoderModule: typeof createDecoderModule
    createEncoderModule: typeof createEncoderModule
  }
  export default draco3d
}
