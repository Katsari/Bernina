/**
 * Shared uniform: daylight share at the rider's eye, 0 deep in a tunnel to 1
 * in the open, eased so a portal passes over about a second. The interior
 * materials read it; nothing but `Tunnels.frame` writes it.
 */
export const tunnelLight = { value: 1 }

/** Adds `uTunnelLight` to a shader's uniforms, shared with every other interior material. */
export function addTunnelLightUniform(uniforms: Record<string, { value: unknown }>): void {
  uniforms.uTunnelLight = tunnelLight
}

export const TUNNEL_LIGHT_PARS = /* glsl */ `
  uniform float uTunnelLight;
`

/**
 * Before `opaque_fragment` in an interior material: in a tunnel the windows
 * let in no daylight, so the surfaces take only the warm white ceiling lamps.
 */
export const TUNNEL_INTERIOR_LIGHT = /* glsl */ `
  outgoingLight = mix(diffuseColor.rgb * vec3(0.46, 0.42, 0.36) + totalEmissiveRadiance, outgoingLight, uTunnelLight);
`

/** After the glass's own light: in a tunnel the panes show the dark walls and a faint reflection of the lit saloon. */
export const TUNNEL_INTERIOR_GLASS = /* glsl */ `
  totalEmissiveRadiance = totalEmissiveRadiance * mix(0.12, 1.0, uTunnelLight) + uGlassInterior * 0.05 * (1.0 - uTunnelLight);
`
