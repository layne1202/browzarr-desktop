import { Discard, Fn, If, positionGeometry, uniform, vec2, vec4 } from 'three/tsl'
import * as THREE from 'three/webgpu'
import * as u from './utils/uniforms'
const colorShader = (fixedColor?: THREE.Color) => Fn(() =>{
    const p = positionGeometry.xy.mul(vec2(1, u.borderYScale));
    const outOfBounds = p.x.greaterThan(u.flatBounds.x.negate())
        .or(p.x.lessThan(u.flatBounds.y.negate()))
        .or(p.y.lessThan(u.vertBounds.x))
        .or(p.y.greaterThan(u.vertBounds.y));
	If( u.trim.and(outOfBounds), () => {
	    Discard();
    });
    return vec4(fixedColor ? uniform(fixedColor) : u.borderColor, 1);
})
export function createBorderMaterial(colorHex?: string){
    const material = new THREE.NodeMaterial()
    const fixedColor = colorHex ? new THREE.Color(colorHex).convertLinearToSRGB() : undefined;
    material.colorNode = colorShader(fixedColor)();
    return material
}
