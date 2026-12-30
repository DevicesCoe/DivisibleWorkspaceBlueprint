import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

GlobalWorkerOptions.workerSrc = workerUrl;

export async function renderWiringPdf(canvas, url, { renderWidth = 1800, signal } = {}) {
  const task = getDocument({ url, isEvalSupported: false });
  let destruction;
  const destroy = () => destruction ??= task.destroy().catch(() => {});
  signal?.addEventListener('abort', destroy, { once: true });
  try {
    const pdf = await task.promise;
    const page = await pdf.getPage(1);
    const { width } = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: renderWidth / width });
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    await page.render({ canvas, viewport }).promise;
  } finally {
    signal?.removeEventListener('abort', destroy);
    await destroy();
  }
}

export async function openWiringPdf(url, name, trigger) {
  const dialog = document.createElement('dialog');
  dialog.className = 'wiring-pdf-viewer';
  dialog.setAttribute('aria-labelledby', 'wiring-pdf-viewer-title');
  dialog.innerHTML = `
    <header class="wiring-pdf-toolbar">
      <h2 id="wiring-pdf-viewer-title"></h2>
      <div class="wiring-pdf-controls" role="group" aria-label="Diagram controls">
        <button type="button" data-action="fit" disabled>Fit to screen</button>
        <button type="button" data-action="out" aria-label="Zoom out" disabled>−</button>
        <output aria-label="Zoom level">100%</output>
        <button type="button" data-action="in" aria-label="Zoom in" disabled>+</button>
        <button type="button" data-action="close" autofocus>Close</button>
      </div>
    </header>
    <div class="wiring-pdf-viewport" role="region" aria-label="Scrollable wiring diagram" tabindex="0">
      <div class="wiring-pdf-page">
        <p role="status">Loading wiring PDF…</p>
        <canvas role="img" hidden></canvas>
      </div>
    </div>`;

  const title = dialog.querySelector('h2');
  const viewport = dialog.querySelector('.wiring-pdf-viewport');
  const canvas = dialog.querySelector('canvas');
  const status = dialog.querySelector('[role="status"]');
  const fit = dialog.querySelector('[data-action="fit"]');
  const zoomOut = dialog.querySelector('[data-action="out"]');
  const zoomIn = dialog.querySelector('[data-action="in"]');
  const close = dialog.querySelector('[data-action="close"]');
  const zoomLevel = dialog.querySelector('output');
  title.textContent = name;
  canvas.setAttribute('aria-label', 'Wiring PDF for ' + name);

  const minimumZoom = 100;
  const maximumZoom = 400;
  const zoomStep = 50;
  let zoom = minimumZoom;

  function sizePage() {
    const fitScale = Math.min(
      (viewport.offsetWidth - 32) / canvas.width,
      (viewport.offsetHeight - 32) / canvas.height,
    );
    const scale = Math.max(0, fitScale) * zoom / 100;
    canvas.style.width = `${canvas.width * scale}px`;
    canvas.style.height = `${canvas.height * scale}px`;
  }

  function setZoom(value, pointer) {
    const nextZoom = Math.min(maximumZoom, Math.max(minimumZoom, value));
    if (nextZoom === zoom) return;

    const viewportBounds = viewport.getBoundingClientRect();
    const anchorX = pointer?.clientX ?? (viewportBounds.left + viewport.clientWidth / 2);
    const anchorY = pointer?.clientY ?? (viewportBounds.top + viewport.clientHeight / 2);
    const before = canvas.getBoundingClientRect();
    const pageX = (anchorX - before.left) / before.width;
    const pageY = (anchorY - before.top) / before.height;

    zoom = nextZoom;
    sizePage();
    const after = canvas.getBoundingClientRect();
    viewport.scrollBy(
      after.left + pageX * after.width - anchorX,
      after.top + pageY * after.height - anchorY,
    );
    zoomLevel.value = `${Math.round(zoom)}%`;
    const focused = document.activeElement;
    fit.disabled = zoom === minimumZoom;
    zoomOut.disabled = zoom === minimumZoom;
    zoomIn.disabled = zoom === maximumZoom;
    if (focused?.disabled && dialog.contains(focused)) viewport.focus({ preventScroll: true });
    viewport.classList.toggle('is-zoomed', zoom > minimumZoom);
  }

  fit.addEventListener('click', () => setZoom(minimumZoom));
  zoomOut.addEventListener('click', () => setZoom(zoom - zoomStep));
  zoomIn.addEventListener('click', () => setZoom(zoom + zoomStep));
  close.addEventListener('click', () => dialog.close());

  viewport.addEventListener('wheel', (event) => {
    const { deltaMode, deltaY } = event;
    if (canvas.hidden || event.shiftKey || !deltaY) return;
    event.preventDefault();
    const pixelsPerUnit = [1, 16, viewport.clientHeight][deltaMode];
    const zoomFactor = Math.exp(-deltaY * pixelsPerUnit / 500);
    setZoom(zoom * zoomFactor, event);
  }, { passive: false });

  let pan;
  canvas.addEventListener('pointerdown', (event) => {
    if (event.pointerType !== 'mouse' || event.button !== 0 || zoom === minimumZoom) return;
    event.preventDefault();
    pan = [event.clientX + viewport.scrollLeft, event.clientY + viewport.scrollTop];
    canvas.setPointerCapture(event.pointerId);
  });
  canvas.addEventListener('pointermove', (event) => {
    if (pan && canvas.hasPointerCapture(event.pointerId)) {
      viewport.scrollTo(pan[0] - event.clientX, pan[1] - event.clientY);
    }
  });
  canvas.addEventListener('lostpointercapture', () => { pan = undefined; });

  const rendering = new AbortController();
  const resize = new ResizeObserver(sizePage);
  dialog.addEventListener('close', () => {
    rendering.abort();
    resize.disconnect();
    dialog.remove();
    trigger.focus({ preventScroll: true });
  }, { once: true });

  document.body.append(dialog);
  dialog.showModal();
  try {
    await renderWiringPdf(canvas, url, { renderWidth: 4800, signal: rendering.signal });
    if (!dialog.open) return;
    sizePage();
    status.hidden = true;
    canvas.hidden = false;
    zoomIn.disabled = false;
    resize.observe(viewport);
  } catch {
    if (dialog.open) status.textContent = 'The full-screen preview could not load. Close the viewer to open the original PDF from Installation Readiness.';
  }
}
