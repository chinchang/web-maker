const DB_NAME = 'webmaker-local-assets';
const STORE_NAME = 'assets';
const DB_VERSION = 1;
const MAX_FILE_SIZE = 10 * 1024 * 1024; // 10MB

// Single DB connection, reused across calls.
let dbPromise = null;

// Bumped whenever an asset is added or removed in this tab, so callers can tell
// whether the assets they last used are stale.
let assetsVersion = 0;

// Data URLs of assets by name, so they don't get re-encoded on every preview.
const dataUrlCache = new Map();

function openDB() {
	if (dbPromise) {
		return dbPromise;
	}
	dbPromise = new Promise((resolve, reject) => {
		const request = indexedDB.open(DB_NAME, DB_VERSION);
		request.onupgradeneeded = e => {
			const db = e.target.result;
			if (!db.objectStoreNames.contains(STORE_NAME)) {
				db.createObjectStore(STORE_NAME, { keyPath: 'name' });
			}
		};
		request.onsuccess = e => {
			const db = e.target.result;
			// Let a newer version of the DB (eg. from another tab) take over.
			db.onversionchange = () => {
				db.close();
				dbPromise = null;
			};
			resolve(db);
		};
		request.onerror = e => {
			dbPromise = null;
			reject(e.target.error);
		};
	});
	return dbPromise;
}

function onAssetsChange() {
	assetsVersion++;
	dataUrlCache.clear();
}

export function getAssetsVersion() {
	return assetsVersion;
}

export async function getAllAssets() {
	const db = await openDB();
	return new Promise((resolve, reject) => {
		const tx = db.transaction(STORE_NAME, 'readonly');
		const store = tx.objectStore(STORE_NAME);
		const request = store.getAll();
		request.onsuccess = () => resolve(request.result);
		request.onerror = e => reject(e.target.error);
	});
}

export async function addAsset(file) {
	if (file.size > MAX_FILE_SIZE) {
		throw new Error(`File size exceeds 10MB limit`);
	}

	const db = await openDB();

	// Check for duplicate name
	const existing = await new Promise((resolve, reject) => {
		const tx = db.transaction(STORE_NAME, 'readonly');
		const request = tx.objectStore(STORE_NAME).get(file.name);
		request.onsuccess = () => resolve(request.result);
		request.onerror = e => reject(e.target.error);
	});

	let name = file.name;
	if (existing) {
		const ext = name.lastIndexOf('.');
		const base = ext !== -1 ? name.slice(0, ext) : name;
		const extStr = ext !== -1 ? name.slice(ext) : '';
		let counter = 2;
		name = `${base}-${counter}${extStr}`;
		// Keep incrementing until we find a unique name
		const allAssets = await getAllAssets();
		const names = new Set(allAssets.map(a => a.name));
		while (names.has(name)) {
			counter++;
			name = `${base}-${counter}${extStr}`;
		}
	}

	const blob = file.slice(0, file.size, file.type);

	return new Promise((resolve, reject) => {
		const tx = db.transaction(STORE_NAME, 'readwrite');
		const store = tx.objectStore(STORE_NAME);
		const asset = { name, blob, type: file.type };
		const request = store.put(asset);
		request.onsuccess = () => {
			onAssetsChange();
			resolve(asset);
		};
		request.onerror = e => reject(e.target.error);
	});
}

export async function removeAsset(name) {
	const db = await openDB();
	return new Promise((resolve, reject) => {
		const tx = db.transaction(STORE_NAME, 'readwrite');
		const request = tx.objectStore(STORE_NAME).delete(name);
		request.onsuccess = () => {
			onAssetsChange();
			resolve();
		};
		request.onerror = e => reject(e.target.error);
	});
}

export const LOCAL_ASSET_PREFIX = '/local/';

function blobToDataUrl(blob) {
	return new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onloadend = () => resolve(reader.result);
		reader.onerror = reject;
		reader.readAsDataURL(blob);
	});
}

export async function replaceLocalAssetsWithDataUrls(html) {
	if (!html.includes(LOCAL_ASSET_PREFIX)) return html;

	const assets = await getAllAssets();
	if (!assets.length) return html;

	let result = html;
	for (const asset of assets) {
		const localUrl = LOCAL_ASSET_PREFIX + asset.name;
		if (result.includes(localUrl)) {
			// Size is part of the key in case the asset got replaced from another tab.
			const cacheKey = `${asset.name}:${asset.blob.size}`;
			if (!dataUrlCache.has(cacheKey)) {
				dataUrlCache.set(cacheKey, await blobToDataUrl(asset.blob));
			}
			result = result.split(localUrl).join(dataUrlCache.get(cacheKey));
		}
	}
	return result;
}
