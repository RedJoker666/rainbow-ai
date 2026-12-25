import classic from '../../../node_modules/three/build/three.min.js?raw'
/* oxlint-disable import/default -- Rsbuild's ?raw loader supplies a default string export for these ES modules. */
import three from '../../../node_modules/three/build/three.module.min.js?raw'
import controls from '../../../node_modules/three/examples/jsm/controls/OrbitControls.js?raw'
import roundedBox from '../../../node_modules/three/examples/jsm/geometries/RoundedBoxGeometry.js?raw'
/* oxlint-enable import/default */

// All imports in one scene must resolve to the same local Three.js instance.
const url = (source: string) =>
  `data:text/javascript;charset=utf-8,${encodeURIComponent(source)}`
let importMap: string | undefined
export function threeRuntime(modules: boolean) {
  if (!modules) return `<script>${classic}</script>`
  if (!importMap) {
    const imports = {
      three: url(three),
      'three/addons/controls/OrbitControls.js': url(controls),
      'three/addons/geometries/RoundedBoxGeometry.js': url(roundedBox),
    }
    importMap = `<script type="importmap">${JSON.stringify({ imports })}</script>`
  }
  return importMap
}
