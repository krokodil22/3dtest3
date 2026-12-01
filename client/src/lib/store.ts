import { create } from 'zustand';
import { v4 as uuidv4 } from 'uuid';
import * as THREE from 'three';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { createPrimitiveGeometry, disposeObj } from './scene-geometry';

export type ElementType =
  | 'box'
  | 'sphere'
  | 'cylinder'
  | 'torus'
  | 'cone'
  | 'pyramid'
  | 'heart'
  | 'star'
  | 'group'
  | 'subtraction'
  | 'mesh';
export type TransformMode = 'translate' | 'rotate' | 'scale';

export const ELEMENT_LABELS: Record<ElementType, string> = {
  box: 'Куб',
  sphere: 'Сфера',
  cylinder: 'Цилиндр',
  torus: 'Тор',
  cone: 'Конус',
  pyramid: 'Пирамида',
  heart: 'Сердце',
  star: 'Звезда',
  group: 'Группа',
  subtraction: 'Вычитание',
  mesh: 'Меш',
};

export interface SceneElement {
  id: string;
  name: string;
  type: ElementType;
  order: number;
  position: [number, number, number];
  rotation: [number, number, number];
  scale: [number, number, number];
  color: string;
  cornerRadius?: number;
  torusThickness?: number;
  objData?: string;
  parentId?: string;
  children?: string[]; // IDs of children
}

export type SelectionBounds = {
  min: [number, number, number];
  max: [number, number, number];
  center: [number, number, number];
};

interface EditorState {
  elements: Record<string, SceneElement>;
  selection: string[]; // IDs of selected elements
  transformMode: TransformMode;
  alignmentMode: boolean;
  history: Array<{
    elements: Record<string, SceneElement>;
    selection: string[];
  }>;
  redoHistory: Array<{
    elements: Record<string, SceneElement>;
    selection: string[];
  }>;
  clipboard: {
    elements: SceneElement[];
    selection: string[];
  } | null;
  
  // Actions
  addElement: (type: ElementType) => void;
  addObjElement: (name: string, objData: string) => void;
  updateElement: (id: string, updates: Partial<SceneElement>) => void;
  updateElements: (updates: Array<{ id: string; updates: Partial<SceneElement> }>) => void;
  removeElements: (ids: string[]) => void;
  setSelection: (ids: string[]) => void;
  clearSelection: () => void;
  setTransformMode: (mode: TransformMode) => void;
  toggleAlignmentMode: () => void;
  setAlignmentMode: (enabled: boolean) => void;
  alignSelection: (axis: 'x' | 'y' | 'z', anchor: 'min' | 'center' | 'max') => void;
  groupSelection: () => void;
  ungroupSelection: () => void;
  subtractSelection: () => void;
  reorderElements: (activeId: string, overId: string) => void;
  copySelection: () => void;
  pasteClipboard: () => void;
  duplicateSelection: () => void;
  importScene: (elements: Record<string, SceneElement>) => void;
  loadScene: (elements: Record<string, SceneElement>) => void;
  resetScene: () => void;
  undo: () => void;
  redo: () => void;
}

const DEFAULT_ELEMENT_PROPS = {
  position: [0, 0, 0] as [number, number, number],
  rotation: [0, 0, 0] as [number, number, number],
  scale: [1, 1, 1] as [number, number, number],
  color: '#3b82f6',
};

const MAX_HISTORY = 50;
const SUBTRACTION_PRIMITIVE_TYPES: ElementType[] = [
  'box',
  'sphere',
  'cylinder',
  'torus',
  'cone',
  'pyramid',
  'heart',
  'star',
];

const isSubtractionPrimitive = (element?: SceneElement) =>
  !!element && SUBTRACTION_PRIMITIVE_TYPES.includes(element.type);

const cloneElements = (elements: Record<string, SceneElement>) =>
  Object.fromEntries(
    Object.entries(elements).map(([id, element]) => [
      id,
      {
        ...element,
        position: [...element.position] as [number, number, number],
        rotation: [...element.rotation] as [number, number, number],
        scale: [...element.scale] as [number, number, number],
        children: element.children ? [...element.children] : undefined,
      },
    ])
  );

const getNextOrder = (elements: Record<string, SceneElement>) =>
  Object.values(elements).reduce((max, element) => Math.max(max, element.order ?? -1), -1) + 1;

const sortElementsByOrder = (elements: Record<string, SceneElement>) =>
  Object.values(elements).sort((a, b) => (a.order ?? 0) - (b.order ?? 0));

const ensureElementOrder = (elements: Record<string, SceneElement>) => {
  let nextOrder = getNextOrder(elements);

  return Object.fromEntries(
    Object.entries(elements).map(([id, element]) => {
      const order = typeof element.order === 'number' ? element.order : nextOrder++;
      return [
        id,
        {
          ...element,
          order,
        },
      ];
    })
  );
};

const collectDescendantIds = (elements: Record<string, SceneElement>, rootIds: string[]) => {
  const collected = new Set(rootIds);
  let added = true;

  while (added) {
    added = false;
    Object.values(elements).forEach((element) => {
      if (element.parentId && collected.has(element.parentId) && !collected.has(element.id)) {
        collected.add(element.id);
        added = true;
      }
    });
  }

  return [...collected];
};

const getWorldTransform = (elements: Record<string, SceneElement>, element: SceneElement) => {
  if (element.parentId) {
    const matrix = worldMatrix(elements, element);
    if (matrix.determinant() !== 0) {
      const position = new THREE.Vector3();
      const quaternion = new THREE.Quaternion();
      const scale = new THREE.Vector3();
      matrix.decompose(position, quaternion, scale);
      const { x, y, z } = new THREE.Euler().setFromQuaternion(quaternion.normalize());
      return { position: position.toArray(), rotation: [x, y, z] as SceneElement['rotation'], scale: scale.toArray() };
    }
  }

  // A zero scale makes matrix decomposition undefined.
  const position = new THREE.Vector3(...element.position);
  const rotation = new THREE.Euler(...element.rotation);
  const scale = new THREE.Vector3(...element.scale);
  const quaternion = new THREE.Quaternion().setFromEuler(rotation);
  let currentParentId = element.parentId;

  while (currentParentId) {
    const parent = elements[currentParentId];
    if (!parent) break;
    const parentScale = new THREE.Vector3(...parent.scale);
    const parentRotation = new THREE.Euler(...parent.rotation);
    const parentQuaternion = new THREE.Quaternion().setFromEuler(parentRotation);
    const parentPosition = new THREE.Vector3(...parent.position);

    position.multiply(parentScale).applyQuaternion(parentQuaternion).add(parentPosition);
    scale.multiply(parentScale);
    quaternion.premultiply(parentQuaternion);
    rotation.setFromQuaternion(quaternion);

    currentParentId = parent.parentId;
  }

  return {
    position: [position.x, position.y, position.z] as [number, number, number],
    rotation: [rotation.x, rotation.y, rotation.z] as [number, number, number],
    scale: [scale.x, scale.y, scale.z] as [number, number, number],
  };
};

// Legacy projects may have only parent links for subtraction operands.
export const getSubtractionOperands = (elements: Record<string, SceneElement>, subtraction: SceneElement) => {
  const ordered = subtraction.children ?? sortElementsByOrder(elements).map(({ id }) => id);
  return Array.from(new Set(ordered))
    .map((id) => elements[id])
    .filter((element) => element?.parentId === subtraction.id);
};

const detachChildren = (elements: Record<string, SceneElement>, ids: string[]) => {
  const parents = new Set(ids.map((id) => elements[id]?.parentId));
  parents.forEach((id) => {
    if (!id || !elements[id]?.children) return;
    const parent = elements[id];
    elements[id] = { ...parent, children: parent.children?.filter((childId) => !ids.includes(childId)) };
  });
};

const worldMatrix = (elements: Record<string, SceneElement>, element: SceneElement) => {
  const matrix = new THREE.Matrix4();
  const local = new THREE.Matrix4();
  const rotation = new THREE.Quaternion();
  let current: SceneElement | undefined = element;
  while (current) {
    local.compose(
      new THREE.Vector3(...current.position),
      rotation.setFromEuler(new THREE.Euler(...current.rotation)),
      new THREE.Vector3(...current.scale)
    );
    matrix.premultiply(local);
    current = current.parentId ? elements[current.parentId] : undefined;
  }
  return matrix;
};

const getSelectionCenter = (
  elements: Record<string, SceneElement>,
  ids: string[],
  includeDescendants: boolean
): SceneElement['position'] => getSelectionBounds(elements, ids, includeDescendants)?.center ?? [0, 0, 0];

export const getSelectionBounds = (
  elements: Record<string, SceneElement>,
  ids: string[],
  includeDescendants: boolean
): SelectionBounds | null => {
  const bounds = new THREE.Box3();
  const vertex = new THREE.Vector3();
  const includeGeometry = (geometry: THREE.BufferGeometry, matrix: THREE.Matrix4) => {
    const positions = geometry.getAttribute('position');
    for (let i = 0; positions && i < positions.count; i++) {
      bounds.expandByPoint(vertex.fromBufferAttribute(positions, i).applyMatrix4(matrix));
    }
  };

  const elementIds = includeDescendants ? collectDescendantIds(elements, ids) : ids;
  elementIds.forEach((id) => {
    const element = elements[id];
    if (!element || element.type === 'group' || element.type === 'subtraction') return;
    const matrix = worldMatrix(elements, element);
    if (element.type === 'mesh' && element.objData) {
      const object = new OBJLoader().parse(element.objData);
      try {
        object.updateMatrixWorld(true);
        object.traverse((child) => {
          const mesh = child as THREE.Mesh;
          if (mesh.geometry) includeGeometry(mesh.geometry, matrix.clone().multiply(mesh.matrixWorld));
        });
      } finally {
        disposeObj(object);
      }
      return;
    }
    const geometry = createPrimitiveGeometry(element);
    if (!geometry) return;
    includeGeometry(geometry, matrix);
    geometry.dispose();
  });

  if (bounds.isEmpty()) return null;
  return { min: bounds.min.toArray(), max: bounds.max.toArray(), center: bounds.getCenter(vertex).toArray() };
};

const cloneElement = (element: SceneElement): SceneElement => ({
  ...element,
  position: [...element.position] as [number, number, number],
  rotation: [...element.rotation] as [number, number, number],
  scale: [...element.scale] as [number, number, number],
  children: element.children ? [...element.children] : undefined,
});

const cloneSelection = (elements: Record<string, SceneElement>, selection: string[]) => {
  const ids = new Set(collectDescendantIds(elements, selection));
  return sortElementsByOrder(elements)
    .filter(({ id }) => ids.has(id))
    .map((element) => {
      const clone = cloneElement(element);
      if (clone.type === 'subtraction') {
        clone.children = getSubtractionOperands(elements, element).map(({ id }) => id);
      }
      if (!clone.parentId || ids.has(clone.parentId)) return clone;
      return { ...clone, ...getWorldTransform(elements, element), parentId: undefined };
    });
};

const buildClonedElements = (
  sourceElements: SceneElement[],
  selection: string[],
  offset: [number, number, number],
  orderStart: number
) => {
  const idMap = new Map<string, string>();
  sourceElements.forEach((element) => {
    idMap.set(element.id, uuidv4());
  });

  let currentOrder = orderStart;
  const clonedElements: SceneElement[] = sourceElements.map((element) => {
    const [x, y, z] = element.position;
    const newId = idMap.get(element.id) ?? uuidv4();
    const newParentId = element.parentId ? idMap.get(element.parentId) : undefined;
    const clonedPosition: [number, number, number] = newParentId
      ? [x, y, z]
      : [x + offset[0], y + offset[1], z + offset[2]];
    return {
      ...cloneElement(element),
      id: newId,
      order: currentOrder++,
      parentId: newParentId,
      children: element.children?.flatMap((childId) => {
        const clonedId = idMap.get(childId);
        return clonedId ? [clonedId] : [];
      }),
      position: clonedPosition,
    };
  });

  const newSelection = selection
    .map((id) => idMap.get(id))
    .filter((id): id is string => Boolean(id));

  return { clonedElements, newSelection };
};

const pushHistory = (state: EditorState) =>
  [...state.history, { elements: cloneElements(state.elements), selection: [...state.selection] }].slice(
    -MAX_HISTORY
  );

const buildSnapshot = (state: EditorState) => ({
  elements: cloneElements(state.elements),
  selection: [...state.selection],
});

const applyWorldDeltaToElement = (
  elements: Record<string, SceneElement>,
  element: SceneElement,
  delta: THREE.Vector3
) => {
  if (!element.parentId) {
    return {
      ...element,
      position: [
        element.position[0] + delta.x,
        element.position[1] + delta.y,
        element.position[2] + delta.z,
      ] as [number, number, number],
    };
  }

  const parent = elements[element.parentId];
  if (!parent) {
    return {
      ...element,
      position: [
        element.position[0] + delta.x,
        element.position[1] + delta.y,
        element.position[2] + delta.z,
      ] as [number, number, number],
    };
  }

  const parentMatrix = worldMatrix(elements, parent);
  if (parentMatrix.determinant() === 0) return element;
  const inverse = parentMatrix.invert();
  const deltaLocal = delta.clone().applyMatrix4(inverse).sub(new THREE.Vector3().applyMatrix4(inverse));

  return {
    ...element,
    position: [
      element.position[0] + deltaLocal.x,
      element.position[1] + deltaLocal.y,
      element.position[2] + deltaLocal.z,
    ] as [number, number, number],
  };
};

export const useEditorStore = create<EditorState>((set, get) => ({
  elements: {},
  selection: [],
  transformMode: 'translate',
  alignmentMode: false,
  history: [],
  redoHistory: [],
  clipboard: null,

  addElement: (type) => {
    const id = uuidv4();
    const newElement: SceneElement = {
      id,
      name: `${ELEMENT_LABELS[type]} ${Object.keys(get().elements).length + 1}`,
      type,
      order: getNextOrder(get().elements),
      ...DEFAULT_ELEMENT_PROPS,
      ...(type === 'box' ? { cornerRadius: 0 } : {}),
      ...(type === 'torus' ? { torusThickness: 0.3 } : {}),
      // Offset slightly so they don't overlap perfectly
      position: [Math.random() * 2 - 1, Math.random() * 2, Math.random() * 2 - 1],
    };

    set((state) => ({
      history: pushHistory(state),
      redoHistory: [],
      elements: { ...state.elements, [id]: newElement },
      selection: [id], // Auto-select new item
    }));
  },

  addObjElement: (name, objData) => {
    const id = uuidv4();
    const newElement: SceneElement = {
      id,
      name,
      type: 'mesh',
      order: getNextOrder(get().elements),
      ...DEFAULT_ELEMENT_PROPS,
      objData,
      position: [0, 0, 0],
    };

    set((state) => ({
      history: pushHistory(state),
      redoHistory: [],
      elements: { ...state.elements, [id]: newElement },
      selection: [id],
    }));
  },

  updateElement: (id, updates) => {
    set((state) => ({
      history: pushHistory(state),
      redoHistory: [],
      elements: {
        ...state.elements,
        [id]: { ...state.elements[id], ...updates },
      },
    }));
  },

  updateElements: (updates) => {
    if (updates.length === 0) return;
    set((state) => {
      const nextElements = { ...state.elements };
      updates.forEach(({ id, updates: elementUpdates }) => {
        const element = nextElements[id];
        if (!element) return;
        nextElements[id] = { ...element, ...elementUpdates };
      });

      return {
        history: pushHistory(state),
        redoHistory: [],
        elements: nextElements,
      };
    });
  },

  removeElements: (ids) => {
    set((state) => {
      const idsToRemove = collectDescendantIds(state.elements, ids);
      const newElements = { ...state.elements };
      detachChildren(newElements, idsToRemove);
      idsToRemove.forEach((id) => delete newElements[id]);
      return {
        history: pushHistory(state),
        redoHistory: [],
        elements: newElements,
        selection: state.selection.filter((selId) => !idsToRemove.includes(selId)),
      };
    });
  },

  setSelection: (ids) =>
    set((state) => ({
      selection: ids,
      alignmentMode: ids.length > 1 ? state.alignmentMode : false,
    })),
  
  clearSelection: () => set({ selection: [], alignmentMode: false }),

  setTransformMode: (mode) => set({ transformMode: mode }),

  toggleAlignmentMode: () =>
    set((state) => ({
      alignmentMode: state.selection.length > 1 ? !state.alignmentMode : false,
    })),

  setAlignmentMode: (enabled) =>
    set((state) => ({
      alignmentMode: state.selection.length > 1 ? enabled : false,
    })),

  alignSelection: (axis, anchor) => {
    const state = get();
    if (state.selection.length < 2) return;
    const selected = new Set(state.selection);
    const roots = state.selection.filter((id) => {
      let parentId = state.elements[id]?.parentId;
      while (parentId) {
        if (selected.has(parentId)) return false;
        parentId = state.elements[parentId]?.parentId;
      }
      return true;
    });
    if (roots.length < 2) return;
    const bounds = getSelectionBounds(state.elements, roots, true);
    if (!bounds) return;
    const axisIndex = axis === 'x' ? 0 : axis === 'y' ? 1 : 2;
    const target = anchor === 'min'
      ? bounds.min[axisIndex]
      : anchor === 'max'
        ? bounds.max[axisIndex]
        : bounds.center[axisIndex];

    set((state) => {
      const updatedElements = { ...state.elements };
      roots.forEach((id) => {
        const element = updatedElements[id];
        if (!element) return;
        const elementBounds = getSelectionBounds(state.elements, [id], true);
        if (!elementBounds) return;
        const sourceValue =
          anchor === 'min'
            ? elementBounds.min[axisIndex]
            : anchor === 'max'
              ? elementBounds.max[axisIndex]
              : elementBounds.center[axisIndex];
        const deltaValue = target - sourceValue;
        const delta = new THREE.Vector3(
          axisIndex === 0 ? deltaValue : 0,
          axisIndex === 1 ? deltaValue : 0,
          axisIndex === 2 ? deltaValue : 0
        );
        updatedElements[id] = applyWorldDeltaToElement(state.elements, element, delta);
      });

      return {
        history: pushHistory(state),
        redoHistory: [],
        elements: updatedElements,
      };
    });
  },

  groupSelection: () => {
    const state = get();
    const selectedIds = state.selection;
    if (selectedIds.length < 2) return;

    const center = getSelectionCenter(state.elements, selectedIds, true);
    const groupId = uuidv4();
    const group: SceneElement = {
      id: groupId,
      name: `${ELEMENT_LABELS.group} ${Object.keys(state.elements).length + 1}`,
      type: 'group',
      order: getNextOrder(state.elements),
      ...DEFAULT_ELEMENT_PROPS,
      position: center,
      children: selectedIds,
    };

    set((state) => {
      const updatedElements = { ...state.elements };
      
      detachChildren(updatedElements, selectedIds);
      // Update children to point to parent
      selectedIds.forEach(id => {
        const element = updatedElements[id];
        if (element) {
          const { position, rotation, scale } = getWorldTransform(state.elements, element);
          updatedElements[id] = {
            ...element,
            parentId: groupId,
            position: [
              position[0] - center[0],
              position[1] - center[1],
              position[2] - center[2],
            ],
            rotation,
            scale,
          };
        }
      });
      
      return {
        history: pushHistory(state),
        redoHistory: [],
        elements: { ...updatedElements, [groupId]: group },
        selection: [groupId],
      };
    });
  },

  ungroupSelection: () => {
    // Simplified ungroup logic
    const state = get();
    const selectedIds = state.selection;

    set((state) => {
      const updatedElements = { ...state.elements };
      const newSelection: string[] = [];

      selectedIds.forEach(groupId => {
        const group = updatedElements[groupId];
        if (group?.type === 'group') {
          Object.values(updatedElements).filter((child) => child.parentId === groupId).forEach(({ id: childId }) => {
            const child = updatedElements[childId];
            if (child) {
              const { position, rotation, scale } = getWorldTransform(state.elements, child);
              updatedElements[childId] = {
                ...child,
                parentId: undefined,
                position,
                rotation,
                scale,
              };
              newSelection.push(childId);
            }
          });
          detachChildren(updatedElements, [groupId]);
          delete updatedElements[groupId];
        } else {
          // keep non-groups selected
          newSelection.push(groupId);
        }
      });

      return {
        history: pushHistory(state),
        redoHistory: [],
        elements: updatedElements,
        selection: newSelection,
      };
    });
  },
  
  subtractSelection: () => {
    const state = get();
    // Needs exactly 2 meshes
    if (state.selection.length !== 2) return;
    const [firstId, secondId] = state.selection;
    const firstElement = state.elements[firstId];
    const secondElement = state.elements[secondId];

    const existingSubtractionId = firstElement?.type === 'subtraction'
      ? firstId
      : secondElement?.type === 'subtraction'
        ? secondId
        : null;
    const cutterId = existingSubtractionId === firstId ? secondId : firstId;
    const cutterElement = state.elements[cutterId];

    if (existingSubtractionId && isSubtractionPrimitive(cutterElement)) {
      const subtractionElement = state.elements[existingSubtractionId];
      if (!subtractionElement) return;
      if (cutterElement.parentId === existingSubtractionId) return;
      const subtractionMatrix = worldMatrix(state.elements, subtractionElement);
      if (subtractionMatrix.determinant() === 0) return;
      const cutterLocal = subtractionMatrix.invert().multiply(worldMatrix(state.elements, cutterElement));
      if (cutterLocal.determinant() === 0) return;
      const position = new THREE.Vector3();
      const rotation = new THREE.Quaternion();
      const scale = new THREE.Vector3();
      cutterLocal.decompose(position, rotation, scale);
      const euler = new THREE.Euler().setFromQuaternion(rotation.normalize());

      set((state) => {
        const updatedElements = { ...state.elements };
        const currentSubtraction = updatedElements[existingSubtractionId];
        const currentCutter = updatedElements[cutterId];
        if (!currentSubtraction || !currentCutter) return state;

        detachChildren(updatedElements, [cutterId]);
        updatedElements[existingSubtractionId] = {
          ...currentSubtraction,
          children: [...getSubtractionOperands(state.elements, currentSubtraction).map(({ id }) => id), cutterId],
        };

        updatedElements[cutterId] = {
          ...currentCutter,
          parentId: existingSubtractionId,
          position: position.toArray(),
          rotation: [euler.x, euler.y, euler.z],
          scale: scale.toArray(),
        };

        return {
          history: pushHistory(state),
          redoHistory: [],
          elements: updatedElements,
          selection: [existingSubtractionId],
        };
      });
      return;
    }

    const canSubtract = [firstElement, secondElement].every((element) => isSubtractionPrimitive(element));
    if (!canSubtract) return;
    
    const orderedSelection = [...state.selection].sort((a, b) => {
      const orderA = state.elements[a]?.order ?? 0;
      const orderB = state.elements[b]?.order ?? 0;
      return orderA - orderB;
    });
    const [idA, idB] = orderedSelection;
    const center = getSelectionCenter(state.elements, [idA, idB], false);
    const csgId = uuidv4();
    
    // CSG Element acts as a container that tells the renderer to subtract B from A
    const csgElement: SceneElement = {
      id: csgId,
      name: `${ELEMENT_LABELS.subtraction} ${Object.keys(state.elements).length + 1}`,
      type: 'subtraction',
      order: getNextOrder(state.elements),
      ...DEFAULT_ELEMENT_PROPS,
      position: center,
      children: [idA, idB], // Order matters: A - B
    };
    
    set((state) => {
       const updatedElements = { ...state.elements };
       
       detachChildren(updatedElements, [idA, idB]);
       // Parent the operands to the CSG object
       [idA, idB].forEach(id => {
         const element = updatedElements[id];
         if (element) {
           const { position, rotation, scale } = getWorldTransform(state.elements, element);
           updatedElements[id] = {
             ...element,
             parentId: csgId,
             position: [
               position[0] - center[0],
               position[1] - center[1],
               position[2] - center[2],
             ],
             rotation,
             scale,
           };
         }
       });
       
       return {
         history: pushHistory(state),
         redoHistory: [],
         elements: { ...updatedElements, [csgId]: csgElement },
         selection: [csgId],
       };
    });
  },

  reorderElements: (activeId, overId) => {
    set((state) => {
      if (activeId === overId) return state;
      const ordered = sortElementsByOrder(state.elements);
      const activeIndex = ordered.findIndex((element) => element.id === activeId);
      const overIndex = ordered.findIndex((element) => element.id === overId);
      if (activeIndex === -1 || overIndex === -1) return state;

      const updatedOrder = [...ordered];
      const [moved] = updatedOrder.splice(activeIndex, 1);
      updatedOrder.splice(overIndex, 0, moved);

      const updatedElements = { ...state.elements };
      updatedOrder.forEach((element, index) => {
        const children = element.type === 'subtraction'
          ? getSubtractionOperands(state.elements, element).map(({ id }) => id)
          : element.children;
        updatedElements[element.id] = { ...element, order: index, children };
      });

      return {
        history: pushHistory(state),
        redoHistory: [],
        elements: updatedElements,
      };
    });
  },

  copySelection: () => {
    const state = get();
    if (state.selection.length === 0) return;
    const elementsToCopy = cloneSelection(state.elements, state.selection);
    set({
      clipboard: {
        elements: elementsToCopy,
        selection: [...state.selection],
      },
    });
  },

  pasteClipboard: () => {
    const state = get();
    if (!state.clipboard || state.clipboard.elements.length === 0) return;

    const orderStart = getNextOrder(state.elements);
    const { clonedElements, newSelection } = buildClonedElements(
      state.clipboard.elements,
      state.clipboard.selection,
      [0.5, 0.5, 0.5],
      orderStart
    );

    const updatedElements = { ...state.elements };
    clonedElements.forEach((element) => {
      updatedElements[element.id] = element;
    });

    set({
      history: pushHistory(state),
      redoHistory: [],
      elements: updatedElements,
      selection: newSelection,
    });
  },

  duplicateSelection: () => {
    const state = get();
    if (state.selection.length === 0) return;
    const elementsToCopy = cloneSelection(state.elements, state.selection);
    const orderStart = getNextOrder(state.elements);
    const { clonedElements, newSelection } = buildClonedElements(
      elementsToCopy,
      state.selection,
      [0.5, 0.5, 0.5],
      orderStart
    );

    const updatedElements = { ...state.elements };
    clonedElements.forEach((element) => {
      updatedElements[element.id] = element;
    });

    set({
      history: pushHistory(state),
      redoHistory: [],
      elements: updatedElements,
      selection: newSelection,
    });
  },

  importScene: (elements) => set((state) => ({
    elements,
    history: pushHistory(state),
    redoHistory: [],
  })),

  loadScene: (elements) =>
    set({
      elements: ensureElementOrder(elements),
      selection: [],
      alignmentMode: false,
      history: [],
      redoHistory: [],
      clipboard: null,
    }),
  
  resetScene: () =>
    set({ elements: {}, selection: [], alignmentMode: false, history: [], redoHistory: [], clipboard: null }),

  undo: () =>
    set((state) => {
      if (state.history.length === 0) return state;
      const previous = state.history[state.history.length - 1];
      return {
        elements: previous.elements,
        selection: previous.selection,
        history: state.history.slice(0, -1),
        redoHistory: [...state.redoHistory, buildSnapshot(state)].slice(-MAX_HISTORY),
      };
    }),

  redo: () =>
    set((state) => {
      if (state.redoHistory.length === 0) return state;
      const next = state.redoHistory[state.redoHistory.length - 1];
      return {
        elements: next.elements,
        selection: next.selection,
        history: pushHistory(state),
        redoHistory: state.redoHistory.slice(0, -1),
      };
    }),
}));
