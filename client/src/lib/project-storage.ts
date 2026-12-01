import { v4 as uuidv4 } from 'uuid';
import { ELEMENT_LABELS, type SceneElement } from '@/lib/store';
import { validateObj } from '@/lib/scene-geometry';

export type StoredProject = {
  id: string;
  name: string;
  elements: Record<string, SceneElement>;
  createdAt: string;
  updatedAt: string;
};

export type ProjectExport = {
  version: 1;
  name: string;
  elements: Record<string, SceneElement>;
  createdAt?: string;
  updatedAt?: string;
};

const STORAGE_KEY = 'three-projects-cache-v1';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const normalizeProject = (value: unknown): StoredProject | null => {
  if (!isRecord(value)) return null;
  if (typeof value.id !== 'string' || typeof value.name !== 'string') return null;
  if (!isRecord(value.elements)) return null;
  if (typeof value.createdAt !== 'string' || typeof value.updatedAt !== 'string') return null;

  return {
    id: value.id,
    name: value.name,
    elements: value.elements as Record<string, SceneElement>,
    createdAt: value.createdAt,
    updatedAt: value.updatedAt,
  };
};

const readProjects = (): StoredProject[] => {
  if (typeof window === 'undefined') return [];
  const raw = window.localStorage.getItem(STORAGE_KEY);
  if (!raw) return [];
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed)) throw new Error('Повреждён список сохранённых проектов.');
  return parsed.map((entry) => {
    const project = normalizeProject(entry);
    if (!project) throw new Error('Повреждены данные сохранённого проекта.');
    return project;
  });
};

const writeProjects = (projects: StoredProject[]) => {
  if (typeof window === 'undefined') return;
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(projects));
};

export const getStoredProjects = () =>
  readProjects().reverse().sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

export const createStoredProject = (
  name: string,
  elements: Record<string, SceneElement>
): StoredProject => {
  const now = new Date().toISOString();
  const project: StoredProject = {
    id: uuidv4(),
    name: name.trim() || 'Безымянный проект',
    elements,
    createdAt: now,
    updatedAt: now,
  };
  const projects = readProjects();
  writeProjects([...projects, project]);
  return project;
};

export const updateStoredProject = (
  id: string,
  elements: Record<string, SceneElement>
): StoredProject | null => {
  const projects = readProjects();
  const index = projects.findIndex((project) => project.id === id);
  if (index === -1) return null;

  const updated: StoredProject = {
    ...projects[index],
    elements,
    updatedAt: new Date().toISOString(),
  };
  const next = [...projects];
  next[index] = updated;
  writeProjects(next);
  return updated;
};

export const updateStoredProjectName = (id: string, name: string): StoredProject | null => {
  const projects = readProjects();
  const index = projects.findIndex((project) => project.id === id);
  if (index === -1) return null;

  const updated: StoredProject = {
    ...projects[index],
    name: name.trim() || 'Безымянный проект',
    updatedAt: new Date().toISOString(),
  };
  const next = [...projects];
  next[index] = updated;
  writeProjects(next);
  return updated;
};

export const removeStoredProject = (id: string): boolean => {
  const projects = readProjects();
  const next = projects.filter((project) => project.id !== id);
  if (next.length === projects.length) return false;
  writeProjects(next);
  return true;
};

export const buildProjectExport = (project: {
  name: string;
  elements: Record<string, SceneElement>;
  createdAt?: string;
  updatedAt?: string;
}): ProjectExport => ({
  version: 1,
  name: project.name,
  elements: project.elements,
  createdAt: project.createdAt,
  updatedAt: project.updatedAt,
});

const isVector = (value: unknown) =>
  Array.isArray(value) && value.length === 3 && value.every(Number.isFinite);

export function validateProjectElements(value: unknown): asserts value is Record<string, SceneElement> {
  if (!isRecord(value)) throw new Error('Некорректный список объектов.');
  const parents = new Map<string, string | undefined>();

  for (const [id, element] of Object.entries(value)) {
    if (!isRecord(element) || !id || element.id !== id || typeof element.name !== 'string'
      || typeof element.type !== 'string' || !Object.prototype.hasOwnProperty.call(ELEMENT_LABELS, element.type)
      || !isVector(element.position) || !isVector(element.rotation) || !isVector(element.scale)
      || typeof element.color !== 'string'
      || [element.order, element.cornerRadius, element.torusThickness].some(
        (number) => number !== undefined && !Number.isFinite(number)
      )
      || (element.parentId !== undefined && typeof element.parentId !== 'string')
      || (element.children !== undefined && (!Array.isArray(element.children)
        || element.children.some((child) => typeof child !== 'string')))) {
      throw new Error(`Некорректные данные объекта «${id}».`);
    }
    if (element.type === 'mesh') {
      if (typeof element.objData !== 'string') throw new Error(`Для объекта «${id}» отсутствуют данные OBJ.`);
      validateObj(element.objData);
    }
    parents.set(id, element.parentId);
  }

  const visited = new Set<string>();
  for (const id of parents.keys()) {
    const path = new Set<string>();
    let current: string | undefined = id;
    while (current !== undefined && !visited.has(current)) {
      if (!parents.has(current)) throw new Error('В проекте отсутствует родительский объект.');
      if (path.has(current)) throw new Error('В проекте обнаружена циклическая иерархия.');
      path.add(current);
      current = parents.get(current);
    }
    path.forEach((child) => visited.add(child));
  }
}

export const parseProjectExport = (payload: string): ProjectExport => {
  const parsed = JSON.parse(payload);
  if (!isRecord(parsed)) {
    throw new Error('Неверный формат JSON');
  }
  if (parsed.version !== 1) {
    throw new Error('Неподдерживаемая версия проекта');
  }
  if (typeof parsed.name !== 'string' || !isRecord(parsed.elements)) {
    throw new Error('В файле не хватает данных проекта');
  }

  validateProjectElements(parsed.elements);
  return {
    version: 1,
    name: parsed.name,
    elements: parsed.elements,
    createdAt: typeof parsed.createdAt === 'string' ? parsed.createdAt : undefined,
    updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : undefined,
  };
};

export const importProjectExport = (exported: ProjectExport): StoredProject => {
  const now = new Date().toISOString();
  const project: StoredProject = {
    id: uuidv4(),
    name: exported.name,
    elements: exported.elements,
    createdAt: exported.createdAt ?? now,
    updatedAt: exported.updatedAt ?? now,
  };
  const projects = readProjects();
  writeProjects([...projects, project]);
  return project;
};

export const mergeProjectElements = (
  currentElements: Record<string, SceneElement>,
  importedElements: Record<string, SceneElement>
): Record<string, SceneElement> => {
  const merged = { ...currentElements };
  const idMap = new Map<string, string>();
  const nextOrderStart =
    Object.values(currentElements).reduce((max, element) => Math.max(max, element.order ?? -1), -1) + 1;

  Object.keys(importedElements).forEach((id) => {
    idMap.set(id, uuidv4());
  });

  const importedEntries = Object.values(importedElements)
    .slice()
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));

  importedEntries.forEach((element, index) => {
    const nextId = idMap.get(element.id);
    if (!nextId) return;

    merged[nextId] = {
      ...element,
      id: nextId,
      order: nextOrderStart + index,
      parentId: element.parentId ? idMap.get(element.parentId) : undefined,
      children: element.children?.map((childId) => idMap.get(childId)).filter((childId): childId is string => !!childId),
    };
  });

  return merged;
};
