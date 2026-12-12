export const studioDraftFormKey = "dialogue-studio-draft-form";
export const studioDraftClearKey = "dialogue-studio-draft-clear";
const databaseName = "dialogue-studio-draft";
const storeName = "draft";
const imageKey = "images";

let opening: Promise<IDBDatabase> | undefined;

function database() {
  opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(databaseName, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(storeName);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  }).catch((error) => {
    opening = undefined;
    throw error;
  });
  return opening;
}

export async function readDraftImages<T>(): Promise<T | undefined> {
  const db = await database();
  return new Promise((resolve, reject) => {
    const request = db.transaction(storeName).objectStore(storeName).get(imageKey);
    request.onsuccess = () => resolve(request.result as T | undefined);
    request.onerror = () => reject(request.error);
  });
}

export async function saveDraftImages<T>(images: T) {
  const db = await database();
  return new Promise<void>((resolve, reject) => {
    const transaction = db.transaction(storeName, "readwrite");
    transaction.objectStore(storeName).put(images, imageKey);
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error);
  });
}


export function markDraftImagesCleared(scope: "all" | "attachments") {
  try {
    const pending = localStorage.getItem(studioDraftClearKey);
    const target = pending?.startsWith("all:") ? "all" : scope;
    localStorage.setItem(studioDraftClearKey, `${target}:${crypto.randomUUID()}`);
  } catch {}
}
