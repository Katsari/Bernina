/**
 * Per vertex `aMasonry` (kind, u, v, w):
 * - kind 0: plain, the vertex colour only.
 * - kind 1: ballast. u, v unused; the speckle reads the world x and z.
 * - kind 2: coursed stone. u runs along the face and v up it, in metres.
 * - kind 3: arch ring. u is the arc length along the intrados and v the
 *   distance out from it, in metres; w is the ring's thickness.
 */

export const MASONRY_ATTRIBUTE = 'aMasonry'

export const SURFACE_PLAIN = 0
export const SURFACE_BALLAST = 1
export const SURFACE_STONE = 2
export const SURFACE_RING = 3

/** Metres. Brusio's granite blocks, measured from photos. */
export const COURSE_HEIGHT = 0.45
export const BLOCK_LENGTH = 0.75
/** Width of a wedge stone at the intrados, in metres. */
export const VOUSSOIR_WIDTH = 0.42

export const MASONRY_VERTEX_PARS = /* glsl */ `
  attribute vec4 ${MASONRY_ATTRIBUTE};
  varying vec4 vMasonry;
`

export const MASONRY_VERTEX = /* glsl */ `
  vMasonry = ${MASONRY_ATTRIBUTE};
`

export const MASONRY_FRAGMENT_PARS = /* glsl */ `
  varying vec4 vMasonry;
  float masonryHash(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }
`

/**
 * Derivatives are taken before any branch: a 2 by 2 pixel quad can straddle
 * two kinds, and derivatives in a non-uniform branch are undefined.
 */
export const MASONRY_FRAGMENT = /* glsl */ `
  {
    float mKind = floor(vMasonry.x + 0.5);
    vec2 mUv = vMasonry.yz;
    vec2 mFw = max(fwidth(mUv), vec2(1e-4));
    float mWorldFw = max(length(fwidth(vLookWorld.xz)), 1e-4);
    if (mKind > 0.5 && mKind < 1.5) {
      // Crushed stone of 3 to 6 cm.
      vec2 mCell = vLookWorld.xz * 22.0;
      float mFade = 1.0 - smoothstep(0.6, 1.6, mWorldFw * 22.0);
      float mA = masonryHash(floor(mCell));
      float mB = masonryHash(floor(mCell * 0.53 + 17.3));
      float mSpeck = (mA - 0.5) * 0.26 + (mB - 0.5) * 0.16 - step(0.93, mA) * 0.22 + step(mA, 0.05) * 0.12;
      diffuseColor.rgb *= 1.0 + mSpeck * mFade;
    } else if (mKind > 1.5) {
      bool mRing = mKind > 2.5;
      float mRowH = mRing ? max(vMasonry.w, 0.2) : ${COURSE_HEIGHT.toFixed(3)};
      float mRow = floor(mUv.y / mRowH);
      float mRowHash = masonryHash(vec2(mRow, 3.7));
      float mLen = mRing ? ${VOUSSOIR_WIDTH.toFixed(3)} : ${BLOCK_LENGTH.toFixed(3)} * (0.75 + 0.5 * mRowHash);
      float mX = mUv.x / mLen + (mRing ? 0.0 : mRowHash * 5.0 + mRow * 0.5);
      float mCol = floor(mX);
      float mId = masonryHash(vec2(mCol, mRow) + 0.37);
      float mId2 = masonryHash(vec2(mRow, mCol) + 11.1);
      float mFy = fract(mUv.y / mRowH);
      float mFx = fract(mX);
      float mDy = min(mFy, 1.0 - mFy) * mRowH;
      float mDx = min(mFx, 1.0 - mFx) * mLen;
      // Joint width in metres, widened to a pixel so the line never breaks up.
      float mJointX = 1.0 - smoothstep(0.022, 0.022 + mFw.x, mDx);
      float mJointY = 1.0 - smoothstep(0.022, 0.022 + mFw.y, mDy);
      if (mRing) mJointY = 0.0;
      float mJoint = max(mJointX, mJointY);
      float mBevel = smoothstep(0.0, 0.09, min(mDx, mDy));
      float mDetail = 1.0 - smoothstep(0.05, 0.16, max(mFw.x, mFw.y));
      vec3 mTint = vec3(1.0 + (mId2 - 0.5) * 0.08, 1.0, 1.0 - (mId2 - 0.5) * 0.08) * (1.0 + (mId - 0.5) * (mRing ? 0.12 : 0.2));
      vec3 mStone = diffuseColor.rgb * mTint * (0.93 + 0.07 * mBevel);
      mStone = mix(mStone, diffuseColor.rgb * 0.68, mJoint);
      diffuseColor.rgb = mix(diffuseColor.rgb * 0.94, mStone, mDetail);
    }
  }
`
