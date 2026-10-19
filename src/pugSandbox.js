import { deferred } from './deferred';

// In the extension, Pug can't run on the main page because it uses
// `new Function` (blocked by MV3 CSP). So we compile it inside a sandboxed
// iframe (pug-sandbox.html) and talk to it via postMessage.

let frame;
let loadPromise;
let lastRequestId = 0;
const pendingRequests = {};

window.addEventListener('message', e => {
	if (!frame || e.source !== frame.contentWindow) {
		return;
	}
	const { pugRequestId, html, error } = e.data || {};
	const request = pendingRequests[pugRequestId];
	if (!request) {
		return;
	}
	delete pendingRequests[pugRequestId];
	if (error) {
		request.reject(new Error(error));
	} else {
		request.resolve(html);
	}
});

export function loadPugSandbox() {
	if (loadPromise) {
		return loadPromise;
	}
	const d = deferred();
	frame = document.createElement('iframe');
	frame.src = chrome.runtime.getURL('pug-sandbox.html');
	frame.style.display = 'none';
	frame.onload = () => d.resolve();
	document.body.appendChild(frame);
	loadPromise = d.promise;
	return loadPromise;
}

export function renderPugInSandbox(code) {
	return loadPugSandbox().then(() => {
		const d = deferred();
		const pugRequestId = ++lastRequestId;
		pendingRequests[pugRequestId] = d;
		frame.contentWindow.postMessage({ pugRequestId, code }, '*');
		return d.promise;
	});
}
