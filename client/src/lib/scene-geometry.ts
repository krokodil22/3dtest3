import * as THREE from 'three';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import type { SceneElement } from './store';

const createHeartShape = () => {
  const shape = new THREE.Shape();
  const x = 0;
  const y = 0;
  shape.moveTo(x + 0.5, y + 0.5);
  shape.bezierCurveTo(x + 0.5, y + 0.5, x + 0.4, y, x, y);
  shape.bezierCurveTo(x - 0.6, y, x - 0.6, y + 0.7, x - 0.6, y + 0.7);
  shape.bezierCurveTo(x - 0.6, y + 1.1, x - 0.3, y + 1.4, x + 0.5, y + 1.8);
  shape.bezierCurveTo(x + 1.2, y + 1.4, x + 1.6, y + 1.1, x + 1.6, y + 0.7);
  shape.bezierCurveTo(x + 1.6, y + 0.7, x + 1.6, y, x + 1.0, y);
  shape.bezierCurveTo(x + 0.7, y, x + 0.5, y + 0.5, x + 0.5, y + 0.5);
  return shape;
};

const createStarShape = (points = 5, outerRadius = 1, innerRadius = 0.5) => {
  const shape = new THREE.Shape();
  const step = Math.PI / points;

  for (let i = 0; i < points * 2; i += 1) {
    const radius = i % 2 === 0 ? outerRadius : innerRadius;
    const angle = i * step - Math.PI / 2;
    const x = Math.cos(angle) * radius;
    const y = Math.sin(angle) * radius;
    if (i === 0) {
      shape.moveTo(x, y);
    } else {
      shape.lineTo(x, y);
    }
  }

  shape.closePath();
  return shape;
};

export function createExtrudedShape(type: 'heart' | 'star') {
  const geometry = new THREE.ExtrudeGeometry(type === 'heart' ? createHeartShape() : createStarShape(), {
    depth: 0.4,
    bevelEnabled: true,
    bevelThickness: 0.08,
    bevelSize: 0.06,
    bevelSegments: 2,
    steps: 1,
  });
  geometry.center();
  const size = type === 'heart' ? 0.8 : 0.9;
  return geometry.scale(size, size, 1);
}

export function createPrimitiveGeometry(element: SceneElement): THREE.BufferGeometry | null {
  switch (element.type) {
    case 'box': {
      const radius = Math.max(0, Math.min(element.cornerRadius ?? 0, 0.5));
      return radius ? new RoundedBoxGeometry(1, 1, 1, 2, radius) : new THREE.BoxGeometry();
    }
    case 'sphere': return new THREE.SphereGeometry();
    case 'cylinder': return new THREE.CylinderGeometry();
    case 'torus': return new THREE.TorusGeometry(1, Math.max(0.05, Math.min(element.torusThickness ?? 0.3, 0.95)), 16, 32);
    case 'cone': return new THREE.ConeGeometry(1, 1.4, 32);
    case 'pyramid': return new THREE.ConeGeometry(1, 1.4, 4);
    case 'heart':
    case 'star': return createExtrudedShape(element.type);
    default: return null;
  }
}

export function disposeObj(object: THREE.Object3D) {
  object.traverse((child) => {
    const mesh = child as THREE.Mesh;
    mesh.geometry?.dispose();
    const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    materials.forEach((material) => material?.dispose());
  });
}

export function validateObj(text: string) {
  const object = new OBJLoader().parse(text);
  try {
    let hasGeometry = false;
    object.traverse((child) => {
      const mesh = child as THREE.Mesh;
      const positions = mesh.geometry?.getAttribute('position');
      if (!positions) return;
      if (positions.count > 0) hasGeometry = true;
      for (let i = 0; i < positions.count; i++) {
        if (![positions.getX(i), positions.getY(i), positions.getZ(i)].every(Number.isFinite)) {
          throw new Error('OBJ содержит некорректные координаты.');
        }
      }
    });
    if (!hasGeometry) throw new Error('Файл OBJ не содержит геометрии.');
  } finally {
    disposeObj(object);
  }
}
