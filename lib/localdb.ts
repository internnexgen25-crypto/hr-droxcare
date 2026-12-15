/**
 * lib/localdb.ts
 * Firestore-backed document helper API with read-through TTL caching,
 * in-flight deduplication, and local snapshot fallback during quota bursts.
 *
 * Keeps the same helper names used across route handlers.
 */

import fs from "fs";
import path from "path";
import { getDb } from "@/lib/firebase";
import { FieldValue } from "firebase-admin/firestore";

type DocData = object;
type RawDoc = Record<string, unknown>;

interface CollectionEntry {
  docs: Map<string, RawDoc>;
  /** Timestamp when the full collection was last fetched from Firestore (0 if only seeded/disk fallback) */
  fullFetchedAt: number;
  /** Timestamp per document ID for single-doc reads */
  docFetchedAt: Map<string, number>;
}

interface CacheState {
  collections: Map<string, CollectionEntry>;
  inflightCollections: Map<string, Promise<Array<RawDoc & { id: string }>>>;
  inflightDocs: Map<string, Promise<(RawDoc & { id: string }) | null>>;
  diskLoaded: boolean;
  persistTimer: ReturnType<typeof setTimeout> | null;
  quotaBackoffUntil: number;
  warnedCollections: Set<string>;
}

const COLLECTION_TTL_MS = 5 * 60_000;
const DOC_TTL_MS = 5 * 60_000;
const QUOTA_BACKOFF_MS = 5 * 60_000;
const DISK_CACHE_PATH = path.join(process.cwd(), "data", "firestore-cache.json");

const globalForCache = globalThis as unknown as {
  __hrFirestoreCache?: CacheState;
};

function getCacheState(): CacheState {
  if (!globalForCache.__hrFirestoreCache) {
    globalForCache.__hrFirestoreCache = {
      collections: new Map(),
      inflightCollections: new Map(),
      inflightDocs: new Map(),
      diskLoaded: false,
      persistTimer: null,
      quotaBackoffUntil: 0,
      warnedCollections: new Set(),
    };
  }
  const state = globalForCache.__hrFirestoreCache;
  if (!state.diskLoaded) {
    state.diskLoaded = true;
    loadDiskFallback(state);
  }
  return state;
}

function getOrCreateCollectionEntry(state: CacheState, collectionName: string): CollectionEntry {
  let entry = state.collections.get(collectionName);
  if (!entry) {
    entry = {
      docs: new Map(),
      fullFetchedAt: 0,
      docFetchedAt: new Map(),
    };
    state.collections.set(collectionName, entry);
  }
  return entry;
}

function clonePlain<T>(value: T): T {
  if (value === undefined || value === null) return value;
  return JSON.parse(JSON.stringify(value)) as T;
}

/** Recursively remove keys with `undefined` values so Firestore never rejects documents. */
export function stripUndefinedDeep<T>(value: T): T {
  if (value === undefined || value === null) return value;
  if (value instanceof Date) return value;
  if (Array.isArray(value)) {
    return value
      .filter((item) => item !== undefined)
      .map((item) => stripUndefinedDeep(item)) as unknown as T;
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) {
        out[k] = stripUndefinedDeep(v);
      }
    }
    return out as T;
  }
  return value;
}

/** Return true if a Firestore error is a quota/rate-limit or transient backend failure */
export function isFirestoreQuotaError(err: unknown): boolean {
  const e = err as { code?: number | string; details?: string; message?: string };
  const code = e?.code;
  if (code === 8 || code === 14 || code === 4 || code === "RESOURCE_EXHAUSTED" || code === "UNAVAILABLE") {
    return true;
  }
  const msg = `${e?.details ?? ""} ${e?.message ?? ""}`;
  return /quota exceeded|resource_exhausted|unavailable|deadline exceeded/i.test(msg);
}

function loadDiskFallback(state: CacheState): void {
  if (process.env.VERCEL || !fs.existsSync(DISK_CACHE_PATH)) return;
  try {
    const raw = fs.readFileSync(DISK_CACHE_PATH, "utf8");
    if (!raw.trim()) return;
    const parsed = JSON.parse(raw) as Record<string, Record<string, RawDoc>>;
    for (const [colName, docsObj] of Object.entries(parsed)) {
      if (!docsObj || typeof docsObj !== "object") continue;
      const entry = getOrCreateCollectionEntry(state, colName);
      for (const [docId, docData] of Object.entries(docsObj)) {
        if (docData && typeof docData === "object") {
          entry.docs.set(docId, clonePlain(docData));
        }
      }
    }
  } catch {
    // Ignore corrupt disk cache; Firestore remains authoritative
  }
}

function writeDiskSnapshot(state: CacheState): void {
  if (process.env.VERCEL || process.env.NODE_ENV === "test") return;
  try {
    const serializable: Record<string, Record<string, RawDoc>> = {};
    for (const [colName, entry] of state.collections.entries()) {
      const obj: Record<string, RawDoc> = {};
      for (const [id, data] of entry.docs.entries()) {
        obj[id] = data;
      }
      serializable[colName] = obj;
    }
    fs.mkdirSync(path.dirname(DISK_CACHE_PATH), { recursive: true });
    const tmpPath = `${DISK_CACHE_PATH}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(serializable), "utf8");
    fs.renameSync(tmpPath, DISK_CACHE_PATH);
  } catch {
    // Non-fatal: disk fallback persistence is best-effort
  }
}

function scheduleDiskPersist(state: CacheState): void {
  if (process.env.VERCEL || process.env.NODE_ENV === "test") return;
  if (state.persistTimer) return;
  state.persistTimer = setTimeout(() => {
    state.persistTimer = null;
    writeDiskSnapshot(state);
  }, 250);
  if (typeof state.persistTimer.unref === "function") {
    state.persistTimer.unref();
  }
}

function sortDocs<T extends DocData>(docs: Array<T & { id: string }>, orderByField?: string) {
  if (!orderByField) return docs;

  const desc = orderByField.startsWith("-");
  const field = desc ? orderByField.slice(1) : orderByField;

  return docs.sort((a, b) => {
    const av = (a as Record<string, unknown>)[field] ?? "";
    const bv = (b as Record<string, unknown>)[field] ?? "";
    if (av < bv) return desc ? 1 : -1;
    if (av > bv) return desc ? -1 : 1;
    return 0;
  });
}

function buildCollectionArray<T extends DocData>(entry: CollectionEntry): Array<T & { id: string }> {
  const result: Array<T & { id: string }> = [];
  for (const [id, data] of entry.docs.entries()) {
    result.push({ id, ...clonePlain(data) } as T & { id: string });
  }
  return result;
}

/** Return all documents in a collection, sorted by a field (desc if prefixed with "-") */
export async function getCollection<T extends DocData>(
  collectionName: string,
  orderByField?: string,
  forceRefresh = false
): Promise<Array<T & { id: string }>> {
  const state = getCacheState();
  const entry = getOrCreateCollectionEntry(state, collectionName);
  const now = Date.now();

  if (!forceRefresh && entry.fullFetchedAt > 0 && now - entry.fullFetchedAt < COLLECTION_TTL_MS) {
    return sortDocs(buildCollectionArray<T>(entry), orderByField);
  }

  // If Firestore recently threw quota exceeded, serve local/disk snapshot (even if empty) during backoff
  if (now < state.quotaBackoffUntil) {
    return sortDocs(buildCollectionArray<T>(entry), orderByField);
  }

  const inflight = state.inflightCollections.get(collectionName);
  if (inflight) {
    const shared = await inflight;
    return sortDocs(clonePlain(shared) as Array<T & { id: string }>, orderByField);
  }

  const fetchPromise = (async (): Promise<Array<RawDoc & { id: string }>> => {
    try {
      const snapshot = await getDb().collection(collectionName).get();
      const freshMap = new Map<string, RawDoc>();
      const docTimes = new Map<string, number>();
      const fetchedAt = Date.now();
      for (const doc of snapshot.docs) {
        freshMap.set(doc.id, clonePlain(doc.data() as RawDoc));
        docTimes.set(doc.id, fetchedAt);
      }
      entry.docs = freshMap;
      entry.fullFetchedAt = fetchedAt;
      entry.docFetchedAt = docTimes;
      state.quotaBackoffUntil = 0;
      state.warnedCollections.delete(collectionName);
      scheduleDiskPersist(state);
      return buildCollectionArray<RawDoc>(entry);
    } catch (err) {
      if (isFirestoreQuotaError(err)) {
        state.quotaBackoffUntil = Date.now() + QUOTA_BACKOFF_MS;
        entry.fullFetchedAt = Date.now();
        if (!state.warnedCollections.has(collectionName)) {
          state.warnedCollections.add(collectionName);
          console.warn(
            `[localdb] Firestore quota/transient error on "${collectionName}"; serving local snapshot (${entry.docs.size} docs).`
          );
        }
        return buildCollectionArray<RawDoc>(entry);
      }
      throw err;
    }
  })();

  state.inflightCollections.set(collectionName, fetchPromise);
  try {
    const docs = await fetchPromise;
    return sortDocs(clonePlain(docs) as Array<T & { id: string }>, orderByField);
  } finally {
    state.inflightCollections.delete(collectionName);
  }
}

/** Return documents in a collection where field === value */
export async function queryCollection<T extends DocData>(
  collectionName: string,
  field: string,
  value: unknown,
  orderByField?: string
): Promise<Array<T & { id: string }>> {
  const all = await getCollection<T>(collectionName, orderByField);
  return all.filter((doc) => (doc as Record<string, unknown>)[field] === value);
}

/** Get a single document by ID */
export async function getDoc<T extends DocData>(
  collectionName: string,
  id: string,
  forceRefresh = false
): Promise<(T & { id: string }) | null> {
  const state = getCacheState();
  const entry = getOrCreateCollectionEntry(state, collectionName);
  const now = Date.now();

  const isCollectionFresh = entry.fullFetchedAt > 0 && now - entry.fullFetchedAt < COLLECTION_TTL_MS;
  const docFetchedAt = entry.docFetchedAt.get(id) ?? 0;
  const isDocFresh = docFetchedAt > 0 && now - docFetchedAt < DOC_TTL_MS;

  if (!forceRefresh && (isCollectionFresh || isDocFresh)) {
    const cached = entry.docs.get(id);
    return cached ? ({ id, ...clonePlain(cached) } as T & { id: string }) : null;
  }

  if (now < state.quotaBackoffUntil) {
    const cached = entry.docs.get(id);
    return cached ? ({ id, ...clonePlain(cached) } as T & { id: string }) : null;
  }

  const inflightKey = `${collectionName}/${id}`;
  const inflight = state.inflightDocs.get(inflightKey);
  if (inflight) {
    const shared = await inflight;
    return shared ? (clonePlain(shared) as T & { id: string }) : null;
  }

  const fetchPromise = (async (): Promise<(RawDoc & { id: string }) | null> => {
    try {
      const doc = await getDb().collection(collectionName).doc(id).get();
      const fetchedAt = Date.now();
      state.quotaBackoffUntil = 0;
      if (!doc.exists) {
        entry.docs.delete(id);
        entry.docFetchedAt.set(id, fetchedAt);
        return null;
      }
      const data = clonePlain(doc.data() as RawDoc);
      entry.docs.set(doc.id, data);
      entry.docFetchedAt.set(doc.id, fetchedAt);
      scheduleDiskPersist(state);
      return { id: doc.id, ...clonePlain(data) };
    } catch (err) {
      if (isFirestoreQuotaError(err)) {
        state.quotaBackoffUntil = Date.now() + QUOTA_BACKOFF_MS;
        const fallback = entry.docs.get(id);
        if (fallback) {
          console.warn(
            `[localdb] Firestore quota/transient error on "${collectionName}/${id}"; serving cached doc.`
          );
          return { id, ...clonePlain(fallback) };
        }
        return null;
      }
      throw err;
    }
  })();

  state.inflightDocs.set(inflightKey, fetchPromise);
  try {
    const res = await fetchPromise;
    return res ? (clonePlain(res) as T & { id: string }) : null;
  } finally {
    state.inflightDocs.delete(inflightKey);
  }
}

/** Add a document with an auto-generated ID, return the ID */
export async function addDoc(collectionName: string, data: Record<string, any>): Promise<string> {
  const state = getCacheState();
  const entry = getOrCreateCollectionEntry(state, collectionName);
  const now = Date.now();
  const sanitizedData = stripUndefinedDeep(data);
  let newId: string;
  try {
    const ref = await getDb().collection(collectionName).add(sanitizedData);
    newId = ref.id;
  } catch (err) {
    if (!process.env.VERCEL && isFirestoreQuotaError(err)) {
      state.quotaBackoffUntil = now + QUOTA_BACKOFF_MS;
      newId = `local_${now}_${Math.random().toString(36).slice(2, 8)}`;
      console.warn(`[localdb] Firestore write quota exceeded on "${collectionName}"; cached locally (${newId}).`);
    } else {
      throw err;
    }
  }
  entry.docs.set(newId, clonePlain(sanitizedData as RawDoc));
  entry.docFetchedAt.set(newId, now);
  entry.fullFetchedAt = entry.fullFetchedAt || now;
  writeDiskSnapshot(state);
  return newId;
}

/** Merge/update fields of an existing document */
export async function updateDoc(
  collectionName: string,
  id: string,
  updates: Record<string, any>
): Promise<void> {
  const state = getCacheState();
  const entry = getOrCreateCollectionEntry(state, collectionName);
  const now = Date.now();
  const sanitizedUpdates = stripUndefinedDeep(updates);
  try {
    await getDb().collection(collectionName).doc(id).set(sanitizedUpdates, { merge: true });
  } catch (err) {
    if (!process.env.VERCEL && isFirestoreQuotaError(err)) {
      state.quotaBackoffUntil = now + QUOTA_BACKOFF_MS;
      console.warn(`[localdb] Firestore update quota exceeded on "${collectionName}/${id}"; saved to local cache.`);
    } else {
      throw err;
    }
  }
  const existing = entry.docs.get(id) ?? {};
  entry.docs.set(id, { ...existing, ...clonePlain(sanitizedUpdates as RawDoc) });
  entry.docFetchedAt.set(id, now);
  entry.fullFetchedAt = entry.fullFetchedAt || now;
  writeDiskSnapshot(state);
}

/** Increment a numeric field by a delta (default +1) */
export async function incrementField(
  collectionName: string,
  id: string,
  field: string,
  delta = 1
): Promise<void> {
  const state = getCacheState();
  const entry = getOrCreateCollectionEntry(state, collectionName);
  const now = Date.now();
  try {
    await getDb()
      .collection(collectionName)
      .doc(id)
      .set({ [field]: FieldValue.increment(delta) }, { merge: true });
  } catch (err) {
    if (!process.env.VERCEL && isFirestoreQuotaError(err)) {
      state.quotaBackoffUntil = now + QUOTA_BACKOFF_MS;
      console.warn(`[localdb] Firestore increment quota exceeded on "${collectionName}/${id}"; updated local cache.`);
    } else {
      throw err;
    }
  }

  const existing = entry.docs.get(id) ?? {};
  const currentVal = typeof existing[field] === "number" ? (existing[field] as number) : 0;
  entry.docs.set(id, { ...existing, [field]: currentVal + delta });
  entry.docFetchedAt.set(id, now);
  writeDiskSnapshot(state);
}

/** Delete a document */
export async function deleteDoc(collectionName: string, id: string): Promise<void> {
  const state = getCacheState();
  const entry = getOrCreateCollectionEntry(state, collectionName);
  try {
    await getDb().collection(collectionName).doc(id).delete();
  } catch (err) {
    if (!process.env.VERCEL && isFirestoreQuotaError(err)) {
      state.quotaBackoffUntil = Date.now() + QUOTA_BACKOFF_MS;
      console.warn(`[localdb] Firestore delete quota exceeded on "${collectionName}/${id}"; removed from local cache.`);
    } else {
      throw err;
    }
  }
  entry.docs.delete(id);
  entry.docFetchedAt.delete(id);
  writeDiskSnapshot(state);
}
