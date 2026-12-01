import type { ChangeEvent, KeyboardEvent } from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getSubtractionOperands, useEditorStore, type SceneElement } from '@/lib/store';
import {
  buildProjectExport,
  createStoredProject,
  getStoredProjects,
  mergeProjectElements,
  parseProjectExport,
  removeStoredProject,
  updateStoredProject,
  updateStoredProjectName,
  validateProjectElements,
  type StoredProject,
} from '@/lib/project-storage';
import { validateObj } from '@/lib/scene-geometry';
import { useToast } from '@/hooks/use-toast';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Download, FileJson, FolderOpen, Menu, Plus, Save, Trash2, Upload } from 'lucide-react';
import * as THREE from 'three';
import { OBJExporter } from 'three/examples/jsm/exporters/OBJExporter.js';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { Brush, Evaluator, SUBTRACTION } from 'three-bvh-csg';

const formatRelativeTime = (timestamp: string, now: Date) => {
  const updatedAt = new Date(timestamp);
  const diffMs = now.getTime() - updatedAt.getTime();
  if (Number.isNaN(diffMs)) return 'только что';
  const diffSeconds = Math.max(0, Math.floor(diffMs / 1000));
  if (diffSeconds < 60) return 'только что';
  const diffMinutes = Math.floor(diffSeconds / 60);
  if (diffMinutes < 60) return `${diffMinutes} мин назад`;
  const diffHours = Math.floor(diffMinutes / 60);
  if (diffHours < 24) return `${diffHours} ч назад`;
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays < 7) return `${diffDays} дн назад`;
  const diffWeeks = Math.floor(diffDays / 7);
  if (diffWeeks < 5) return `${diffWeeks} нед назад`;
  const diffMonths = Math.floor(diffDays / 30);
  if (diffMonths < 12) return `${diffMonths} мес назад`;
  const diffYears = Math.floor(diffDays / 365);
  return `${diffYears} г назад`;
};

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

const createExtrudedGeometry = (shape: THREE.Shape, scale = 0.5) => {
  const geometry = new THREE.ExtrudeGeometry(shape, {
    depth: 0.4,
    bevelEnabled: true,
    bevelThickness: 0.08,
    bevelSize: 0.06,
    bevelSegments: 2,
    steps: 1,
  });
  geometry.center();
  geometry.scale(scale, scale, scale);
  return geometry;
};

const toVertexColor = (value: THREE.ColorRepresentation) => {
  const color = new THREE.Color(value);
  const srgb = color.convertLinearToSRGB();
  return `${srgb.r} ${srgb.g} ${srgb.b}`;
};

const exportSceneToObjWithVertexColors = (scene: THREE.Object3D) => {
  scene.updateMatrixWorld(true);
  let output = '';
  let vertexOffset = 0;
  let normalOffset = 0;

  scene.traverse((child) => {
    if (!(child as THREE.Mesh).isMesh) return;
    const mesh = child as THREE.Mesh;
    const sourceGeometry = mesh.geometry;
    if (!sourceGeometry) return;

    const geometry = sourceGeometry.clone();
    geometry.applyMatrix4(mesh.matrixWorld);
    if (!geometry.getAttribute('normal')) {
      geometry.computeVertexNormals();
    }

    const position = geometry.getAttribute('position');
    const normal = geometry.getAttribute('normal');
    if (!position || !normal) return;

    output += `o ${mesh.name || 'mesh'}\n`;
    const color = toVertexColor((mesh.material as THREE.MeshStandardMaterial)?.color ?? '#ffffff');
    for (let i = 0; i < position.count; i += 1) {
      output += `v ${position.getX(i)} ${position.getY(i)} ${position.getZ(i)} ${color}\n`;
    }

    for (let i = 0; i < normal.count; i += 1) {
      output += `vn ${normal.getX(i)} ${normal.getY(i)} ${normal.getZ(i)}\n`;
    }

    const index = geometry.getIndex();
    if (index) {
      for (let i = 0; i < index.count; i += 3) {
        const a = index.getX(i) + vertexOffset + 1;
        const b = index.getX(i + 1) + vertexOffset + 1;
        const c = index.getX(i + 2) + vertexOffset + 1;
        const na = index.getX(i) + normalOffset + 1;
        const nb = index.getX(i + 1) + normalOffset + 1;
        const nc = index.getX(i + 2) + normalOffset + 1;
        output += `f ${a}//${na} ${b}//${nb} ${c}//${nc}\n`;
      }
    } else {
      for (let i = 0; i < position.count; i += 3) {
        const a = vertexOffset + i + 1;
        const b = vertexOffset + i + 2;
        const c = vertexOffset + i + 3;
        const na = normalOffset + i + 1;
        const nb = normalOffset + i + 2;
        const nc = normalOffset + i + 3;
        output += `f ${a}//${na} ${b}//${nb} ${c}//${nc}\n`;
      }
    }

    vertexOffset += position.count;
    normalOffset += normal.count;
  });

  return output;
};

const ACTIVE_PROJECT_KEY = 'three-active-project';

function rememberActiveProject(id: string | null) {
  try {
    if (id) window.sessionStorage.setItem(ACTIVE_PROJECT_KEY, id);
    else window.sessionStorage.removeItem(ACTIVE_PROJECT_KEY);
  } catch {
    // Projects can still be saved when session storage is unavailable.
  }
}

function getRememberedProject() {
  try {
    return window.sessionStorage.getItem(ACTIVE_PROJECT_KEY);
  } catch {
    return null;
  }
}

export function ProjectManager() {
  const [isOpen, setIsOpen] = useState(false);
  const [newProjectName, setNewProjectName] = useState('');
  const [activeProjectId, setActiveProjectId] = useState<string | null>(null);
  const [projects, setProjects] = useState<StoredProject[]>([]);
  const [projectName, setProjectName] = useState('');
  const [now, setNow] = useState(() => new Date());
  
  const elements = useEditorStore(state => state.elements);
  const importInputRef = useRef<HTMLInputElement | null>(null);
  const activeProjectIdRef = useRef<string | null>(null);
  const savedElements = useRef<Record<string, SceneElement> | null>(null);
  const { toast } = useToast();

  const showStorageError = useCallback(() => {
    toast({
      title: 'Проект не сохранён',
      description: 'Хранилище браузера недоступно или переполнено. Можно сохранить сцену через экспорт JSON.',
      variant: 'destructive',
    });
  }, [toast]);

  const openProject = useCallback((project: StoredProject) => {
    validateProjectElements(project.elements);
    useEditorStore.getState().loadScene(project.elements);
    savedElements.current = useEditorStore.getState().elements;
    activeProjectIdRef.current = project.id;
    setActiveProjectId(project.id);
    setProjectName(project.name);
    rememberActiveProject(project.id);
  }, []);

  useEffect(() => {
    try {
      let stored = getStoredProjects();
      if (!stored.length) stored = [createStoredProject('Новый проект', {})];
      setProjects(stored);
      openProject(stored.find(({ id }) => id === getRememberedProject()) ?? stored[0]);
    } catch (error) {
      toast({
        title: 'Не удалось открыть проект',
        description: error instanceof Error ? error.message : 'Ошибка хранилища браузера.',
        variant: 'destructive',
      });
    }
  }, [openProject, toast]);

  const activeProject = projects.find((project) => project.id === activeProjectId) ?? null;

  const saveCurrentScene = useCallback(() => {
    const id = activeProjectIdRef.current;
    const current = useEditorStore.getState().elements;
    if (current === savedElements.current) return true;
    if (!id && !Object.keys(current).length) return true;
    if (!id) return false;

    try {
      const saved = updateStoredProject(id, current);
      if (!saved) {
        toast({ title: 'Проект не найден', description: 'Сцену можно сохранить через экспорт JSON.', variant: 'destructive' });
        return false;
      }
      savedElements.current = current;
      setProjects(getStoredProjects());
      return true;
    } catch {
      showStorageError();
      return false;
    }
  }, [showStorageError, toast]);

  useEffect(() => {
    const clock = window.setInterval(() => setNow(new Date()), 60000);
    const autosave = window.setInterval(() => {
      if (activeProjectIdRef.current) saveCurrentScene();
    }, 20000);
    const flushBeforeLeaving = (event: BeforeUnloadEvent) => {
      if (saveCurrentScene()) return;
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', flushBeforeLeaving);
    return () => {
      window.clearInterval(clock);
      window.clearInterval(autosave);
      window.removeEventListener('beforeunload', flushBeforeLeaving);
    };
  }, [saveCurrentScene]);

  const buildExportScene = () => {
    const scene = new THREE.Scene();
    const evaluator = new Evaluator();
    const rootKey = '__root__';
    const orderedElements = Object.values(elements).sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    const childrenByParent = new Map<string, SceneElement[]>();

    orderedElements.forEach((element) => {
      const key = element.parentId ?? rootKey;
      if (!childrenByParent.has(key)) {
        childrenByParent.set(key, []);
      }
      childrenByParent.get(key)?.push(element);
    });

    const extractMergedGeometry = (object: THREE.Object3D) => {
      object.updateMatrixWorld(true);
      const geometries: THREE.BufferGeometry[] = [];
      object.traverse((child) => {
        if (!(child as THREE.Mesh).isMesh) return;
        const mesh = child as THREE.Mesh;
        if (!mesh.geometry) return;
        const geometry = mesh.geometry.clone();
        geometry.applyMatrix4(mesh.matrixWorld);
        geometries.push(geometry.toNonIndexed() ?? geometry);
      });
      if (geometries.length === 0) return null;
      return mergeGeometries(geometries, false);
    };

    const buildObjectForElement = (element: SceneElement) => {
      let object: THREE.Object3D;
      const material = new THREE.MeshStandardMaterial({
        color: element.color,
        roughness: 0.3,
        metalness: 0.2,
      });

      switch (element.type) {
        case 'box':
          if (element.cornerRadius && element.cornerRadius > 0) {
            const radius = Math.max(0, Math.min(element.cornerRadius, 0.5));
            object = new THREE.Mesh(new RoundedBoxGeometry(1, 1, 1, 2, radius), material);
          } else {
            object = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), material);
          }
          break;
        case 'sphere':
          object = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 32), material);
          break;
        case 'cylinder':
          object = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 1, 32), material);
          break;
        case 'torus':
          object = new THREE.Mesh(
            new THREE.TorusGeometry(
              1,
              Math.max(0.05, Math.min(element.torusThickness ?? 0.3, 0.95)),
              16,
              100
            ),
            material
          );
          break;
        case 'cone':
          object = new THREE.Mesh(new THREE.ConeGeometry(1, 1.4, 32), material);
          break;
        case 'pyramid':
          object = new THREE.Mesh(new THREE.ConeGeometry(1, 1.4, 4), material);
          break;
        case 'heart':
          object = new THREE.Mesh(createExtrudedGeometry(createHeartShape()), material);
          break;
        case 'star':
          object = new THREE.Mesh(createExtrudedGeometry(createStarShape()), material);
          break;
        case 'mesh': {
          if (!element.objData) {
            object = new THREE.Group();
            break;
          }
          const loader = new OBJLoader();
          object = loader.parse(element.objData);
          object.traverse((child) => {
            if ((child as THREE.Mesh).isMesh) {
              const mesh = child as THREE.Mesh;
              mesh.material = material;
            }
          });
          break;
        }
        case 'subtraction': {
          const operands = getSubtractionOperands(elements, element);
          const [baseOperand, ...subtractOperands] = operands;
          if (!baseOperand || subtractOperands.length === 0) {
            object = new THREE.Group();
            break;
          }

          const baseObject = buildObjectForElement(baseOperand);
          baseObject.position.set(...baseOperand.position);
          baseObject.rotation.set(...baseOperand.rotation);
          baseObject.scale.set(...baseOperand.scale);
          const baseGeometry = extractMergedGeometry(baseObject);
          if (!baseGeometry) {
            object = new THREE.Group();
            break;
          }

          let resultBrush = new Brush(baseGeometry, material);
          subtractOperands.forEach((operand) => {
            const subtractionObject = buildObjectForElement(operand);
            subtractionObject.position.set(...operand.position);
            subtractionObject.rotation.set(...operand.rotation);
            subtractionObject.scale.set(...operand.scale);
            const subtractionGeometry = extractMergedGeometry(subtractionObject);
            if (!subtractionGeometry) return;
            const subtractionBrush = new Brush(subtractionGeometry, material);
            resultBrush = evaluator.evaluate(resultBrush, subtractionBrush, SUBTRACTION) as Brush;
          });

          resultBrush.geometry.computeVertexNormals();
          object = new THREE.Mesh(resultBrush.geometry, material);
          break;
        }
        case 'group':
        default:
          object = new THREE.Group();
      }

      object.name = element.name;
      object.position.set(...element.position);
      object.rotation.set(...element.rotation);
      object.scale.set(...element.scale);

      const childElements = childrenByParent.get(element.id) ?? [];
      childElements.forEach((child) => {
        object.add(buildObjectForElement(child));
      });

      return object;
    };

    const rootElements = childrenByParent.get(rootKey) ?? [];
    rootElements.forEach((element) => {
      scene.add(buildObjectForElement(element));
    });

    scene.updateMatrixWorld(true);
    return scene;
  };

  const handleCreate = () => {
    if (!newProjectName.trim()) return;
    const hasActiveProject = Boolean(activeProjectIdRef.current);
    if (hasActiveProject && !saveCurrentScene()) return;
    try {
      const project = createStoredProject(newProjectName, hasActiveProject ? {} : elements);
      openProject(project);
      setProjects(getStoredProjects());
      setNewProjectName('');
      setIsOpen(false);
      toast({ title: 'Проект создан', description: 'Сохранён в кэше браузера.' });
    } catch {
      showStorageError();
    }
  };

  const handleSave = () => {
    if (!activeProjectIdRef.current) {
      setIsOpen(true);
      return;
    }
    if (saveCurrentScene()) {
      toast({ title: 'Сохранено', description: 'Проект сохранён в кэше браузера.' });
    }
  };

  const handleDeleteProject = (project: StoredProject) => {
    if (!window.confirm(`Удалить проект "${project.name}"?`)) return;
    try {
      if (!removeStoredProject(project.id)) {
        toast({ title: 'Ошибка', description: 'Проект не найден.', variant: 'destructive' });
        return;
      }
      setProjects(getStoredProjects());
      if (activeProjectIdRef.current === project.id) {
        activeProjectIdRef.current = null;
        setActiveProjectId(null);
        rememberActiveProject(null);
        useEditorStore.getState().resetScene();
        savedElements.current = useEditorStore.getState().elements;
      }
      toast({ title: 'Проект удалён', description: 'Проект удалён из кэша браузера.' });
    } catch {
      showStorageError();
    }
  };

  const handleLoad = (project: StoredProject) => {
    if (activeProjectIdRef.current === project.id) {
      setIsOpen(false);
      return;
    }
    if (!saveCurrentScene()) {
      if (!activeProjectIdRef.current) {
        toast({ title: 'Сохраните текущую сцену', description: 'Создайте проект для текущей сцены перед переключением.', variant: 'destructive' });
      }
      return;
    }
    try {
      openProject(project);
      setIsOpen(false);
    } catch (error) {
      toast({
        title: 'Не удалось открыть проект',
        description: error instanceof Error ? error.message : 'Данные проекта повреждены.',
        variant: 'destructive',
      });
    }
  };

  const handleProjectNameCommit = () => {
    if (!activeProjectId || projectName === activeProject?.name) return;
    try {
      const updated = updateStoredProjectName(activeProjectId, projectName);
      if (!updated) {
        toast({ title: 'Проект не найден', variant: 'destructive' });
        return;
      }
      setProjectName(updated.name);
      setProjects(getStoredProjects());
    } catch {
      showStorageError();
    }
  };

  const handleProjectNameKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.currentTarget.blur();
    }
  };

  const handleExportObj = () => {
    const scene = buildExportScene();
    const exporter = new OBJExporter();
    const standardObj = exporter.parse(scene);
    const coloredObj = exportSceneToObjWithVertexColors(scene);
    const objText = coloredObj.trim().length > 0 ? coloredObj : standardObj;
    const blob = new Blob([objText], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${activeProjectId ? `project-${activeProjectId}` : 'scene'}.obj`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const handleImportFile = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    const filename = file.name.toLowerCase();
    const projectId = activeProjectIdRef.current;
    const reader = new FileReader();
    const showImportError = (description: string) => toast({
      title: 'Ошибка импорта',
      description,
      variant: 'destructive',
    });
    reader.onerror = () => showImportError('Не удалось прочитать файл.');
    reader.onload = () => {
      try {
        if (projectId !== activeProjectIdRef.current) throw new Error('Текущий проект изменился во время чтения файла.');
        const text = typeof reader.result === 'string' ? reader.result.trim() : '';
        if (!text) throw new Error('Файл пуст.');
        const state = useEditorStore.getState();
        if (filename.endsWith('.obj')) {
          validateObj(text);
          state.addObjElement(file.name.replace(/\.obj$/i, '') || 'Импорт OBJ', text);
        } else if (filename.endsWith('.json')) {
          const parsed = parseProjectExport(text);
          state.importScene(mergeProjectElements(state.elements, parsed.elements));
          toast({
            title: 'Проект объединен',
            description: 'Объекты из JSON добавлены в текущий проект.',
          });
        } else {
          throw new Error('Поддерживаются только файлы JSON или OBJ.');
        }
      } catch (error) {
        showImportError(error instanceof Error ? error.message : 'Не удалось импортировать файл.');
      }
    };
    reader.readAsText(file);
    event.target.value = '';
  };

  const handleExportJson = () => {
    const exportPayload = buildProjectExport({
      name: activeProject?.name ?? 'Сцена',
      elements,
      createdAt: activeProject?.createdAt,
      updatedAt: activeProject?.updatedAt,
    });
    const blob = new Blob([JSON.stringify(exportPayload, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${activeProject?.name ?? 'scene'}.json`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const lastSavedLabel = useMemo(() => {
    if (!activeProject?.updatedAt) return null;
    return `Последнее сохранение: ${formatRelativeTime(activeProject.updatedAt, now)}`;
  }, [activeProject?.updatedAt, now]);

  return (
    <>
      <div className="absolute top-4 right-4 z-20 flex flex-col items-end gap-1">
        <div className="flex flex-wrap items-center gap-2">
          {activeProject ? (
            <Input
              value={projectName}
              onChange={(event) => setProjectName(event.target.value)}
              onBlur={handleProjectNameCommit}
              onKeyDown={handleProjectNameKeyDown}
              className="h-9 w-48 bg-background/80 shadow-lg"
              aria-label="Название проекта"
            />
          ) : null}
          <Button 
            size="sm" 
            onClick={handleSave}
            className="shadow-lg"
          >
            <Save className="w-4 h-4 mr-2" />
            Сохранить
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                size="sm"
                variant="secondary"
                className="shadow-lg"
                aria-label="Меню проектов"
              >
                <Menu className="w-4 h-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onClick={() => setIsOpen(true)}>
                <FolderOpen className="w-4 h-4 mr-2" />
                Проекты
              </DropdownMenuItem>
              <DropdownMenuItem onClick={handleExportJson}>
                <FileJson className="w-4 h-4 mr-2" />
                Экспорт JSON
              </DropdownMenuItem>
              <DropdownMenuItem onClick={handleExportObj}>
                <Download className="w-4 h-4 mr-2" />
                Экспорт OBJ
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => importInputRef.current?.click()}>
                <Upload className="w-4 h-4 mr-2" />
                Импорт
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <input
            ref={importInputRef}
            type="file"
            accept=".obj,application/json,.json"
            className="hidden"
            onChange={handleImportFile}
          />
        </div>
        {activeProject && lastSavedLabel ? (
          <span className="text-xs text-muted-foreground">{lastSavedLabel}</span>
        ) : null}
      </div>

      <Dialog open={isOpen} onOpenChange={setIsOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Проекты</DialogTitle>
          </DialogHeader>
          
          <div className="flex gap-2 my-2">
            <Input 
              placeholder="Название проекта..." 
              value={newProjectName}
              onChange={(e) => setNewProjectName(e.target.value)}
            />
            <Button onClick={handleCreate}>
              <Plus className="w-4 h-4" />
            </Button>
          </div>
          
          <ScrollArea className="h-[300px] border rounded-md p-4 bg-muted/20">
            {projects.length === 0 ? (
               <div className="text-center text-muted-foreground p-4">
                 Проектов пока нет. Создайте первый!
               </div>
            ) : (
              <div className="space-y-2">
                {projects.map((project) => (
                  <div 
                    key={project.id}
                    onClick={() => handleLoad(project)}
                    className="flex items-center justify-between p-3 rounded-lg hover:bg-muted cursor-pointer transition-colors border border-transparent hover:border-border"
                  >
                    <div className="flex flex-col">
                      <span className="font-medium">{project.name}</span>
                      <span className="text-xs text-muted-foreground">
                        {new Date(project.createdAt).toLocaleDateString()}
                      </span>
                    </div>
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      className="h-8 w-8"
                      onClick={(event) => {
                        event.stopPropagation();
                        handleDeleteProject(project);
                      }}
                      aria-label={`Удалить проект ${project.name}`}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </ScrollArea>
        </DialogContent>
      </Dialog>
    </>
  );
}
