import { db } from '../db';
import type { Project } from '../types';
import { cloudUpdateProjectOrders, PROJECT_ORDER_STORAGE_KEY } from '../lib/supabase';

function readOrderMap(): Record<string, number> {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return {};
    const raw = window.localStorage.getItem(PROJECT_ORDER_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeOrderMap(map: Record<string, number>): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(PROJECT_ORDER_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Abaikan error penyimpanan localStorage (misal kuota penuh / mode privat)
  }
}

function getEffectiveOrder(project: Project, storedMap: Record<string, number>): number {
  if (typeof project.sortOrder === 'number') return project.sortOrder;
  if (typeof storedMap[project.id] === 'number') return storedMap[project.id];
  return Number.MAX_SAFE_INTEGER;
}

/**
 * Mengurutkan daftar proyek sesuai urutan kustom (sortOrder) yang disusun pengguna.
 * Proyek baru tanpa sortOrder ditempatkan di urutan akhir berdasarkan waktu pembuatan.
 */
export function sortProjects(projects: Project[]): Project[] {
  if (projects.length <= 1) return [...projects];
  const storedMap = readOrderMap();

  return [...projects].sort((a, b) => {
    const orderA = getEffectiveOrder(a, storedMap);
    const orderB = getEffectiveOrder(b, storedMap);
    if (orderA !== orderB) return orderA - orderB;

    const createdCmp = (a.createdAt || '').localeCompare(b.createdAt || '');
    if (createdCmp !== 0) return createdCmp;

    return a.id.localeCompare(b.id);
  });
}

/**
 * Menghasilkan nilai sortOrder berikutnya untuk proyek baru agar ditempatkan di bagian akhir daftar.
 */
export function getNextProjectSortOrder(projects: Project[]): number {
  if (projects.length === 0) return 0;
  const storedMap = readOrderMap();
  let maxOrder = -1;
  for (const p of projects) {
    const val = getEffectiveOrder(p, storedMap);
    if (val !== Number.MAX_SAFE_INTEGER && val > maxOrder) {
      maxOrder = val;
    }
  }
  return maxOrder >= 0 ? maxOrder + 1 : projects.length;
}

/**
 * Menyimpan urutan proyek terbaru ke localStorage, Dexie IndexedDB (memicu update live semua dropdown),
 * dan menyinkronkannya ke Supabase Cloud jika tersedia.
 */
export async function persistProjectOrder(orderedProjects: Project[]): Promise<void> {
  const nowIso = new Date().toISOString();
  const nextMap: Record<string, number> = {};

  const updatedProjects: Project[] = orderedProjects.map((proj, index) => {
    nextMap[proj.id] = index;
    return {
      ...proj,
      sortOrder: index,
      updatedAt: proj.sortOrder === index ? proj.updatedAt : nowIso
    };
  });

  // 1. Simpan ke localStorage sebagai cadangan urutan lokal
  writeOrderMap(nextMap);

  // 2. Simpan ke Dexie agar seluruh tampilan & dropdown langsung bereaksi seketika
  await db.projects.bulkPut(updatedProjects);

  // 3. Sinkronkan ke Supabase Cloud di latar belakang
  await cloudUpdateProjectOrders(updatedProjects);
}

/**
 * Memindahkan proyek dari posisi sourceId ke posisi targetId (untuk Drag & Drop).
 */
export async function moveProjectInOrder(
  allOrderedProjects: Project[],
  sourceId: string,
  targetId: string
): Promise<void> {
  if (!sourceId || !targetId || sourceId === targetId) return;

  const list = [...allOrderedProjects];
  const fromIndex = list.findIndex(p => p.id === sourceId);
  const toIndex = list.findIndex(p => p.id === targetId);
  if (fromIndex === -1 || toIndex === -1) return;

  const [moved] = list.splice(fromIndex, 1);
  list.splice(toIndex, 0, moved);

  await persistProjectOrder(list);
}

/**
 * Menggeser proyek 1 langkah ke atas atau ke bawah (bekerja baik saat filter aktif maupun tidak).
 */
export async function stepProjectOrder(
  allOrderedProjects: Project[],
  visibleOrderedProjects: Project[],
  projectId: string,
  direction: 'up' | 'down'
): Promise<void> {
  const visibleIdx = visibleOrderedProjects.findIndex(p => p.id === projectId);
  if (visibleIdx === -1) return;

  const targetVisibleIdx = direction === 'up' ? visibleIdx - 1 : visibleIdx + 1;
  if (targetVisibleIdx < 0 || targetVisibleIdx >= visibleOrderedProjects.length) return;

  const targetProject = visibleOrderedProjects[targetVisibleIdx];
  await moveProjectInOrder(allOrderedProjects, projectId, targetProject.id);
}
