/* NGD — Naldo Grafic Design (Motor Gráfico Offline para Android APK / PWA) */
(() => {
  'use strict';

  // ===== ESTADO GLOBAL =====
  const state = {
    img: null,
    fileName: 'NGD_diseno',
    aspectRatio: 1,
    zoom: 1,
    compareMode: 'split',
    splitPos: 50,
    canvasBg: 'checker',
    eyedropper: false,

    palette: [],              // [{ r, g, b, hex }]
    removedColors: [],        // [{ r, g, b, hex }]
    colorTolerance: 28,
    softColorEdge: false,

    halftoneEnabled: false,
    halftoneMode: 'multicolor', // multicolor | cmyk | custom
    halftoneCustomColor: '#00aaff',
    halftoneShape: 'circle',    // circle | diamond | square | line
    halftoneSize: 10,
    halftoneScale: 105,
    halftoneAngle: 45,
    halftoneDarkGarment: false,
    halftoneAllowedHex: new Set(),

    alphaCleanEnabled: false,
    alphaThreshold: 128,
    alphaMode: 'hard',

    widthCm: 20.0,
    heightCm: 20.0,
    dpi: 300,
    lockRatio: true,
    exportTransparent: true,
  };

  // Referencias DOM
  const $ = (id) => document.getElementById(id);
  const fileInput = $('fileInput');
  const themeSelect = $('themeSelect');
  const canvasContainer = $('canvasContainer');
  const emptyState = $('emptyState');
  const stageWrapper = $('stageWrapper');
  const canvasBefore = $('canvasBefore');
  const canvasAfter = $('canvasAfter');
  const splitHandle = $('splitHandle');
  const tagBefore = $('tagBefore');
  const tagAfter = $('tagAfter');
  const imageMeta = $('imageMeta');
  const loadingOverlay = $('loadingOverlay');
  const loadingText = $('loadingText');

  const ctxBefore = canvasBefore.getContext('2d', { willReadFrequently: true });
  const ctxAfter = canvasAfter.getContext('2d', { willReadFrequently: true });

  // Canvas fuente para vista previa rápida en móviles
  const previewSource = document.createElement('canvas');
  const ctxPreviewSource = previewSource.getContext('2d', { willReadFrequently: true });
  const MAX_PREVIEW_DIM = 820;

  let renderTimer = null;

  // ===== INICIALIZACIÓN PWA =====
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    });
  }

  // Cargar tema guardado
  const savedTheme = localStorage.getItem('ngd-theme');
  if (savedTheme) {
    document.documentElement.setAttribute('data-theme', savedTheme);
    themeSelect.value = savedTheme;
  }

  themeSelect.addEventListener('change', (e) => {
    document.documentElement.setAttribute('data-theme', e.target.value);
    localStorage.setItem('ngd-theme', e.target.value);
  });

  // ===== PESTAÑAS =====
  document.querySelectorAll('.tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tab').forEach((b) => b.classList.remove('active'));
      document.querySelectorAll('.tab-content').forEach((c) => c.classList.remove('active'));
      btn.classList.add('active');
      $(`tab-${btn.dataset.tab}`).classList.add('active');
    });
  });

  // ===== CARGA DE IMAGEN =====
  fileInput.addEventListener('change', (e) => {
    const file = e.target.files[0];
    if (!file) return;
    state.fileName = file.name.replace(/\.[^.]+$/, '') || 'NGD_diseno';

    const reader = new FileReader();
    reader.onload = (ev) => {
      const img = new Image();
      img.onload = () => {
        state.img = img;
        state.aspectRatio = img.width / img.height;
        state.removedColors = [];
        state.zoom = 1;
        updateZoomUI();

        // Calcular dimensiones iniciales en cm a 300 DPI
        const initW = Number(((img.width / state.dpi) * 2.54).toFixed(1));
        const initH = Number(((img.height / state.dpi) * 2.54).toFixed(1));
        state.widthCm = Math.max(1, Math.min(100, initW || 20));
        state.heightCm = Number((state.widthCm / state.aspectRatio).toFixed(1));
        $('widthCm').value = state.widthCm;
        $('heightCm').value = state.heightCm;
        updatePxSummary();

        // Preparar canvas de vista previa
        const scale = Math.min(1, MAX_PREVIEW_DIM / Math.max(img.width, img.height));
        const pw = Math.max(1, Math.round(img.width * scale));
        const ph = Math.max(1, Math.round(img.height * scale));
        previewSource.width = pw;
        previewSource.height = ph;
        ctxPreviewSource.clearRect(0, 0, pw, ph);
        ctxPreviewSource.drawImage(img, 0, 0, pw, ph);

        canvasBefore.width = pw;
        canvasBefore.height = ph;
        ctxBefore.clearRect(0, 0, pw, ph);
        ctxBefore.drawImage(previewSource, 0, 0);

        canvasAfter.width = pw;
        canvasAfter.height = ph;

        emptyState.classList.add('hidden');
        stageWrapper.classList.remove('hidden');
        imageMeta.textContent = `${img.width}×${img.height} px`;

        extractPalette(ctxPreviewSource.getImageData(0, 0, pw, ph));
        renderRemovedPills();
        scheduleRender();
      };
      img.src = ev.target.result;
    };
    reader.readAsDataURL(file);
  });

  // ===== EXTRACCIÓN DE PALETA DE COLORES =====
  function rgbToHex(r, g, b) {
    return '#' + [r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('');
  }

  function hexToRgb(hex) {
    const clean = hex.replace('#', '');
    return {
      r: parseInt(clean.slice(0, 2), 16),
      g: parseInt(clean.slice(2, 4), 16),
      b: parseInt(clean.slice(4, 6), 16),
    };
  }

  function colorDist(c1, c2) {
    const dr = c1.r - c2.r;
    const dg = c1.g - c2.g;
    const db = c1.b - c2.b;
    return Math.sqrt(dr * dr + dg * dg + db * db);
  }

  function extractPalette(imgData) {
    const data = imgData.data;
    const buckets = new Map();
    const step = Math.max(4, Math.floor((data.length / 4) / 25000) * 4);

    for (let i = 0; i < data.length; i += step) {
      if (data[i + 3] < 40) continue;
      const qr = Math.round(data[i] / 24) * 24;
      const qg = Math.round(data[i + 1] / 24) * 24;
      const qb = Math.round(data[i + 2] / 24) * 24;
      const key = `${qr},${qg},${qb}`;
      const entry = buckets.get(key) || { count: 0, r: 0, g: 0, b: 0 };
      entry.count++;
      entry.r += data[i];
      entry.g += data[i + 1];
      entry.b += data[i + 2];
      buckets.set(key, entry);
    }

    const sorted = [...buckets.values()]
      .sort((a, b) => b.count - a.count)
      .map((e) => {
        const r = Math.round(e.r / e.count);
        const g = Math.round(e.g / e.count);
        const b = Math.round(e.b / e.count);
        return { r, g, b, hex: rgbToHex(r, g, b) };
      });

    const distinct = [];
    for (const c of sorted) {
      if (distinct.every((d) => colorDist(c, d) > 34)) {
        distinct.push(c);
        if (distinct.length >= 16) break;
      }
    }

    state.palette = distinct;
    state.halftoneAllowedHex = new Set(distinct.map((c) => c.hex));
    renderPaletteUI();
  }

  function renderPaletteUI() {
    const grid = $('paletteGrid');
    const htGrid = $('htPaletteGrid');
    grid.innerHTML = '';
    htGrid.innerHTML = '';

    if (!state.palette.length) {
      grid.innerHTML = '<span class="muted">Carga una imagen para extraer su paleta.</span>';
      return;
    }

    state.palette.forEach((c) => {
      // Botón para eliminar color
      const sw = document.createElement('button');
      sw.className = 'swatch';
      sw.style.background = c.hex;
      sw.title = `Eliminar ${c.hex}`;
      if (state.removedColors.some((rc) => rc.hex === c.hex)) {
        sw.classList.add('removed');
      }
      sw.addEventListener('click', () => toggleRemoveColor(c));
      grid.appendChild(sw);

      // Botón para activar/desactivar semitono en este color
      const hsw = document.createElement('button');
      hsw.className = 'swatch ' + (state.halftoneAllowedHex.has(c.hex) ? 'ht-active' : 'ht-inactive');
      hsw.style.background = c.hex;
      hsw.title = `Semitono en ${c.hex}`;
      hsw.addEventListener('click', () => {
        if (state.halftoneAllowedHex.has(c.hex)) {
          state.halftoneAllowedHex.delete(c.hex);
        } else {
          state.halftoneAllowedHex.add(c.hex);
        }
        renderPaletteUI();
        scheduleRender();
      });
      htGrid.appendChild(hsw);
    });
  }

  function toggleRemoveColor(colorObj) {
    const idx = state.removedColors.findIndex((c) => c.hex === colorObj.hex);
    if (idx >= 0) {
      state.removedColors.splice(idx, 1);
    } else {
      state.removedColors.push(colorObj);
    }
    renderPaletteUI();
    renderRemovedPills();
    scheduleRender();
  }

  function renderRemovedPills() {
    const wrap = $('removedList');
    wrap.innerHTML = '';
    state.removedColors.forEach((c, idx) => {
      const pill = document.createElement('button');
      pill.className = 'removed-pill';
      pill.innerHTML = `<i style="background:${c.hex}"></i><span>${c.hex}</span><b>✕</b>`;
      pill.addEventListener('click', () => {
        state.removedColors.splice(idx, 1);
        renderPaletteUI();
        renderRemovedPills();
        scheduleRender();
      });
      wrap.appendChild(pill);
    });
  }

  // Cuentagotas sobre el lienzo
  const eyedropperBtn = $('eyedropperBtn');
  eyedropperBtn.addEventListener('click', () => {
    state.eyedropper = !state.eyedropper;
    eyedropperBtn.classList.toggle('active', state.eyedropper);
    stageWrapper.classList.toggle('eyedropper-active', state.eyedropper);
  });

  canvasAfter.addEventListener('click', (e) => {
    if (!state.eyedropper || !state.img) return;
    const rect = canvasAfter.getBoundingClientRect();
    const x = Math.floor(((e.clientX - rect.left) / rect.width) * previewSource.width);
    const y = Math.floor(((e.clientY - rect.top) / rect.height) * previewSource.height);
    const px = ctxPreviewSource.getImageData(x, y, 1, 1).data;
    if (px[3] > 10) {
      const hex = rgbToHex(px[0], px[1], px[2]);
      if (!state.removedColors.some((c) => c.hex === hex)) {
        state.removedColors.push({ r: px[0], g: px[1], b: px[2], hex });
        renderPaletteUI();
        renderRemovedPills();
        scheduleRender();
      }
    }
    state.eyedropper = false;
    eyedropperBtn.classList.remove('active');
    stageWrapper.classList.remove('eyedropper-active');
  });

  $('manualRemoveColor').addEventListener('change', (e) => {
    const hex = e.target.value;
    const rgb = hexToRgb(hex);
    if (!state.removedColors.some((c) => c.hex === hex)) {
      state.removedColors.push({ ...rgb, hex });
      renderPaletteUI();
      renderRemovedPills();
      scheduleRender();
    }
  });

  $('clearRemovedColors').addEventListener('click', () => {
    state.removedColors = [];
    renderPaletteUI();
    renderRemovedPills();
    scheduleRender();
  });

  $('selectAllHtColors').addEventListener('click', () => {
    state.halftoneAllowedHex = new Set(state.palette.map((c) => c.hex));
    renderPaletteUI();
    scheduleRender();
  });

  // ===== CONTROLES DE COLOR, SEMITONO Y TRANSPARENCIA =====
  $('colorTolerance').addEventListener('input', (e) => {
    state.colorTolerance = Number(e.target.value);
    $('colorToleranceVal').textContent = state.colorTolerance;
    scheduleRender();
  });

  $('softColorEdge').addEventListener('change', (e) => {
    state.softColorEdge = e.target.checked;
    scheduleRender();
  });

  $('halftoneEnabled').addEventListener('change', (e) => {
    state.halftoneEnabled = e.target.checked;
    scheduleRender();
  });

  $('halftoneMode').addEventListener('change', (e) => {
    state.halftoneMode = e.target.value;
    $('customHalftoneColorRow').classList.toggle('hidden', state.halftoneMode !== 'custom');
    $('halftonePaletteFilterWrap').classList.toggle('hidden', state.halftoneMode !== 'multicolor');
    scheduleRender();
  });

  $('halftoneCustomColor').addEventListener('input', (e) => {
    state.halftoneCustomColor = e.target.value;
    scheduleRender();
  });

  $('halftoneShape').addEventListener('change', (e) => {
    state.halftoneShape = e.target.value;
    scheduleRender();
  });

  $('halftoneSize').addEventListener('input', (e) => {
    state.halftoneSize = Number(e.target.value);
    $('halftoneSizeVal').textContent = `${state.halftoneSize} px`;
    scheduleRender();
  });

  $('halftoneScale').addEventListener('input', (e) => {
    state.halftoneScale = Number(e.target.value);
    $('halftoneScaleVal').textContent = `${state.halftoneScale}%`;
    scheduleRender();
  });

  $('halftoneAngle').addEventListener('input', (e) => {
    state.halftoneAngle = Number(e.target.value);
    $('halftoneAngleVal').textContent = `${state.halftoneAngle}°`;
    scheduleRender();
  });

  $('halftoneDarkGarment').addEventListener('change', (e) => {
    state.halftoneDarkGarment = e.target.checked;
    scheduleRender();
  });

  $('alphaCleanEnabled').addEventListener('change', (e) => {
    state.alphaCleanEnabled = e.target.checked;
    scheduleRender();
  });

  $('alphaThreshold').addEventListener('input', (e) => {
    state.alphaThreshold = Number(e.target.value);
    const pct = Math.round((state.alphaThreshold / 255) * 100);
    $('alphaThresholdVal').textContent = `${state.alphaThreshold} (${pct}%)`;
    scheduleRender();
  });

  $('alphaMode').addEventListener('change', (e) => {
    state.alphaMode = e.target.value;
    scheduleRender();
  });

  // ===== MEDIDAS EN CENTÍMETROS =====
  function updatePxSummary() {
    const pxW = Math.max(1, Math.round((state.widthCm / 2.54) * state.dpi));
    const pxH = Math.max(1, Math.round((state.heightCm / 2.54) * state.dpi));
    $('pxSummary').textContent = `Salida: ${pxW} × ${pxH} px (${state.dpi} DPI)`;
  }

  $('widthCm').addEventListener('input', (e) => {
    const v = parseFloat(e.target.value);
    if (!v || v <= 0) return;
    state.widthCm = v;
    if (state.lockRatio && state.img) {
      state.heightCm = Number((v / state.aspectRatio).toFixed(2));
      $('heightCm').value = state.heightCm;
    }
    updatePxSummary();
  });

  $('heightCm').addEventListener('input', (e) => {
    const v = parseFloat(e.target.value);
    if (!v || v <= 0) return;
    state.heightCm = v;
    if (state.lockRatio && state.img) {
      state.widthCm = Number((v * state.aspectRatio).toFixed(2));
      $('widthCm').value = state.widthCm;
    }
    updatePxSummary();
  });

  $('exportDpi').addEventListener('change', (e) => {
    state.dpi = Number(e.target.value);
    updatePxSummary();
  });

  $('lockRatio').addEventListener('change', (e) => {
    state.lockRatio = e.target.checked;
  });

  $('exportTransparent').addEventListener('change', (e) => {
    state.exportTransparent = e.target.checked;
  });

  // ===== COLOR DEL LIENZO (SOLO VISTA PREVIA) =====
  document.querySelectorAll('.bg-dot').forEach((dot) => {
    dot.addEventListener('click', () => {
      document.querySelectorAll('.bg-dot').forEach((d) => d.classList.remove('active'));
      dot.classList.add('active');
      applyCanvasBg(dot.dataset.bg);
    });
  });

  $('customCanvasBg').addEventListener('input', (e) => {
    document.querySelectorAll('.bg-dot').forEach((d) => d.classList.remove('active'));
    applyCanvasBg(e.target.value);
  });

  function applyCanvasBg(bg) {
    state.canvasBg = bg;
    if (bg === 'checker') {
      canvasContainer.classList.add('bg-checker');
      canvasContainer.style.backgroundColor = '';
    } else {
      canvasContainer.classList.remove('bg-checker');
      canvasContainer.style.backgroundColor = bg;
    }
  }

  // ===== COMPARADOR ANTES / DESPUÉS Y ZOOM =====
  function updateCompareUI() {
    if (state.compareMode === 'split') {
      canvasBefore.style.clipPath = `inset(0 ${100 - state.splitPos}% 0 0)`;
      splitHandle.style.left = `${state.splitPos}%`;
      splitHandle.classList.remove('hidden');
      tagBefore.classList.remove('hidden');
      tagAfter.classList.remove('hidden');
    } else if (state.compareMode === 'before') {
      canvasBefore.style.clipPath = 'inset(0 0 0 0)';
      splitHandle.classList.add('hidden');
      tagBefore.classList.remove('hidden');
      tagAfter.classList.add('hidden');
    } else {
      canvasBefore.style.clipPath = 'inset(0 100% 0 0)';
      splitHandle.classList.add('hidden');
      tagBefore.classList.add('hidden');
      tagAfter.classList.remove('hidden');
    }
  }

  document.querySelectorAll('[data-compare]').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('[data-compare]').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.compareMode = btn.dataset.compare;
      updateCompareUI();
    });
  });

  let draggingSplit = false;
  function moveSplit(clientX) {
    const rect = stageWrapper.getBoundingClientRect();
    const pct = Math.max(0, Math.min(100, ((clientX - rect.left) / rect.width) * 100));
    state.splitPos = pct;
    updateCompareUI();
  }

  splitHandle.addEventListener('pointerdown', (e) => {
    draggingSplit = true;
    splitHandle.setPointerCapture(e.pointerId);
    moveSplit(e.clientX);
  });
  splitHandle.addEventListener('pointermove', (e) => {
    if (draggingSplit) moveSplit(e.clientX);
  });
  splitHandle.addEventListener('pointerup', () => (draggingSplit = false));
  splitHandle.addEventListener('pointercancel', () => (draggingSplit = false));

  function updateZoomUI() {
    stageWrapper.style.transform = `scale(${state.zoom})`;
    $('zoomLabel').textContent = `${Math.round(state.zoom * 100)}%`;
  }
  $('zoomIn').addEventListener('click', () => {
    state.zoom = Math.min(3, Number((state.zoom + 0.25).toFixed(2)));
    updateZoomUI();
  });
  $('zoomOut').addEventListener('click', () => {
    state.zoom = Math.max(0.5, Number((state.zoom - 0.25).toFixed(2)));
    updateZoomUI();
  });

  // ===== MOTOR DE PROCESAMIENTO DE IMAGEN =====
  function scheduleRender() {
    if (!state.img) return;
    clearTimeout(renderTimer);
    renderTimer = setTimeout(() => {
      processPipeline(previewSource, canvasAfter, 1, false);
    }, 60);
  }

  /**
   * Ejecuta todo el pipeline (eliminación de color -> semitransparencias -> semitonos)
   * sobre un canvas origen hacia un canvas destino.
   * Si collectVectors = true y halftone está activo, retorna lista de vectores para SVG/EPS/PDF.
   */
  function processPipeline(srcCanvas, dstCanvas, scaleFactor, collectVectors) {
    const w = srcCanvas.width;
    const h = srcCanvas.height;
    dstCanvas.width = w;
    dstCanvas.height = h;
    const dstCtx = dstCanvas.getContext('2d', { willReadFrequently: true });
    dstCtx.clearRect(0, 0, w, h);

    const srcCtx = srcCanvas.getContext('2d', { willReadFrequently: true });
    const imgData = srcCtx.getImageData(0, 0, w, h);
    const data = imgData.data;

    // 1. Eliminación de colores seleccionados
    if (state.removedColors.length > 0) {
      const maxDist = (state.colorTolerance / 100) * 230;
      const feather = state.softColorEdge ? maxDist * 0.28 : 0;

      for (let i = 0; i < data.length; i += 4) {
        const a = data[i + 3];
        if (a === 0) continue;
        const r = data[i], g = data[i + 1], b = data[i + 2];

        for (let c = 0; c < state.removedColors.length; c++) {
          const rc = state.removedColors[c];
          const dr = r - rc.r;
          const dg = g - rc.g;
          const db = b - rc.b;
          const dist = Math.sqrt(dr * dr + dg * dg + db * db);

          if (dist <= maxDist) {
            data[i + 3] = 0;
            break;
          } else if (feather > 0 && dist <= maxDist + feather) {
            const factor = (dist - maxDist) / feather;
            data[i + 3] = Math.round(a * factor);
          }
        }
      }
    }

    // 2. Eliminación / graduación de semitransparencias
    if (state.alphaCleanEnabled) {
      const thr = state.alphaThreshold;
      for (let i = 0; i < data.length; i += 4) {
        const a = data[i + 3];
        if (state.alphaMode === 'hard') {
          data[i + 3] = a < thr ? 0 : 255;
        } else {
          if (a < thr) {
            data[i + 3] = 0;
          } else {
            data[i + 3] = Math.min(255, Math.round(((a - thr) / (255 - thr)) * 255));
          }
        }
      }
    }

    if (!state.halftoneEnabled) {
      dstCtx.putImageData(imgData, 0, 0);
      return null;
    }

    // 3. Generador de Semitonos (Multicolor, CMYK o Color Personalizado)
    const vectors = collectVectors ? [] : null;
    const cellSize = Math.max(3, state.halftoneSize * scaleFactor);
    const scaleMult = state.halftoneScale / 100;
    const shape = state.halftoneShape;

    // Helper para dibujar una forma en Canvas y opcionalmente guardarla como vector
    function drawDot(x, y, radius, r, g, b, angleRad) {
      if (radius < 0.45) return;
      const colorCss = `rgb(${r},${g},${b})`;
      dstCtx.fillStyle = colorCss;
      dstCtx.save();
      dstCtx.translate(x, y);
      dstCtx.rotate(angleRad);

      if (shape === 'circle') {
        dstCtx.beginPath();
        dstCtx.arc(0, 0, radius, 0, Math.PI * 2);
        dstCtx.fill();
      } else if (shape === 'square') {
        dstCtx.fillRect(-radius, -radius, radius * 2, radius * 2);
      } else if (shape === 'diamond') {
        dstCtx.beginPath();
        dstCtx.moveTo(0, -radius * 1.2);
        dstCtx.lineTo(radius * 1.2, 0);
        dstCtx.lineTo(0, radius * 1.2);
        dstCtx.lineTo(-radius * 1.2, 0);
        dstCtx.closePath();
        dstCtx.fill();
      } else if (shape === 'line') {
        dstCtx.fillRect(-cellSize * 0.52, -radius * 0.65, cellSize * 1.04, radius * 1.3);
      }
      dstCtx.restore();

      if (vectors) {
        vectors.push({ x, y, r: radius, color: { r, g, b, hex: rgbToHex(r, g, b) }, shape, angleRad, cellSize });
      }
    }

    // Si hay colores excluidos del semitono en modo multicolor, primero dibujamos los píxeles excluidos como sólidos
    const hasExcludedPalette =
      state.halftoneMode === 'multicolor' &&
      state.palette.length > 0 &&
      state.halftoneAllowedHex.size < state.palette.length;

    const allowedPaletteList = state.palette.filter((p) => state.halftoneAllowedHex.has(p.hex));

    function isColorAllowedForHalftone(r, g, b) {
      if (!hasExcludedPalette) return true;
      let nearest = state.palette[0];
      let minD = Infinity;
      for (const p of state.palette) {
        const d = Math.hypot(r - p.r, g - p.g, b - p.b);
        if (d < minD) {
          minD = d;
          nearest = p;
        }
      }
      return state.halftoneAllowedHex.has(nearest.hex);
    }

    if (hasExcludedPalette) {
      const solidData = new ImageData(new Uint8ClampedArray(data), w, h);
      const sd = solidData.data;
      for (let i = 0; i < sd.length; i += 4) {
        if (sd[i + 3] === 0) continue;
        if (isColorAllowedForHalftone(sd[i], sd[i + 1], sd[i + 2])) {
          sd[i + 3] = 0;
        }
      }
      dstCtx.putImageData(solidData, 0, 0);
    }

    // Función para recorrer una rejilla rotada
    function runScreen(angleDeg, channelHandler) {
      const rad = (angleDeg * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      const cx = w / 2;
      const cy = h / 2;
      const diag = Math.hypot(w, h) / 2 + cellSize;

      for (let gy = -diag; gy <= diag; gy += cellSize) {
        for (let gx = -diag; gx <= diag; gx += cellSize) {
          const x = cx + gx * cos - gy * sin;
          const y = cy + gx * sin + gy * cos;
          const ix = Math.round(x);
          const iy = Math.round(y);
          if (ix < 0 || ix >= w || iy < 0 || iy >= h) continue;

          // Muestrear promedio local (3x3 alrededor del centro)
          let sr = 0, sg = 0, sb = 0, sa = 0, count = 0;
          const stepSample = Math.max(1, Math.floor(cellSize / 4));
          for (let oy = -stepSample; oy <= stepSample; oy += stepSample) {
            for (let ox = -stepSample; ox <= stepSample; ox += stepSample) {
              const sx = ix + ox;
              const sy = iy + oy;
              if (sx < 0 || sx >= w || sy < 0 || sy >= h) continue;
              const idx = (sy * w + sx) * 4;
              if (data[idx + 3] > 20) {
                sr += data[idx];
                sg += data[idx + 1];
                sb += data[idx + 2];
                sa += data[idx + 3];
                count++;
              }
            }
          }
          if (count === 0) continue;
          const r = Math.round(sr / count);
          const g = Math.round(sg / count);
          const b = Math.round(sb / count);
          const a = (sa / count) / 255;

          channelHandler(x, y, r, g, b, a, rad);
        }
      }
    }

    if (state.halftoneMode === 'cmyk') {
      dstCtx.globalCompositeOperation = 'multiply';
      const screens = [
        { angle: 15, color: [0, 174, 239], key: 'c' },
        { angle: 75, color: [236, 0, 140], key: 'm' },
        { angle: 0,  color: [255, 242, 0], key: 'y' },
        { angle: 45, color: [20, 20, 20],  key: 'k' },
      ];
      screens.forEach((sc) => {
        runScreen(sc.angle, (x, y, r, g, b, a, rad) => {
          const rn = r / 255, gn = g / 255, bn = b / 255;
          const k = 1 - Math.max(rn, gn, bn);
          let val = 0;
          if (sc.key === 'k') val = k;
          else if (k < 1) {
            if (sc.key === 'c') val = (1 - rn - k) / (1 - k);
            if (sc.key === 'm') val = (1 - gn - k) / (1 - k);
            if (sc.key === 'y') val = (1 - bn - k) / (1 - k);
          }
          const radius = (cellSize * 0.52) * Math.sqrt(val * a) * scaleMult;
          drawDot(x, y, radius, sc.color[0], sc.color[1], sc.color[2], rad);
        });
      });
      dstCtx.globalCompositeOperation = 'source-over';
    } else {
      const customRgb = hexToRgb(state.halftoneCustomColor);
      runScreen(state.halftoneAngle, (x, y, r, g, b, a, rad) => {
        if (state.halftoneMode === 'multicolor' && !isColorAllowedForHalftone(r, g, b)) {
          return;
        }
        const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
        const intensity = state.halftoneDarkGarment ? lum : (1 - lum * 0.85);
        const radius = (cellSize * 0.52) * Math.sqrt(Math.max(0, intensity) * a) * scaleMult;
        if (state.halftoneMode === 'custom') {
          drawDot(x, y, radius, customRgb.r, customRgb.g, customRgb.b, rad);
        } else {
          drawDot(x, y, radius, r, g, b, rad);
        }
      });
    }

    // Reaplicar limpieza alfa dura al final si está activada (bordes limpios en DTF)
    if (state.alphaCleanEnabled && state.alphaMode === 'hard') {
      const finalImg = dstCtx.getImageData(0, 0, w, h);
      const fd = finalImg.data;
      for (let i = 0; i < fd.length; i += 4) {
        fd[i + 3] = fd[i + 3] < state.alphaThreshold ? 0 : 255;
      }
      dstCtx.putImageData(finalImg, 0, 0);
    }

    return vectors;
  }

  // ===== EXPORTADORES REALES EN ALTA RESOLUCIÓN (CM @ DPI) =====
  document.querySelectorAll('.btn-export').forEach((btn) => {
    btn.addEventListener('click', () => handleExport(btn.dataset.format));
  });

  async function handleExport(format) {
    if (!state.img) {
      alert('Primero carga una imagen en el lienzo.');
      return;
    }

    showLoading(`Generando ${format.toUpperCase()} (${state.widthCm}×${state.heightCm} cm a ${state.dpi} DPI)...`);
    await new Promise((r) => setTimeout(r, 60));

    try {
      const targetW = Math.max(1, Math.round((state.widthCm / 2.54) * state.dpi));
      const targetH = Math.max(1, Math.round((state.heightCm / 2.54) * state.dpi));

      // Escalar imagen original a medidas exactas en cm @ DPI
      const hiSrc = document.createElement('canvas');
      hiSrc.width = targetW;
      hiSrc.height = targetH;
      const hiSrcCtx = hiSrc.getContext('2d', { willReadFrequently: true });
      hiSrcCtx.imageSmoothingEnabled = true;
      hiSrcCtx.imageSmoothingQuality = 'high';
      hiSrcCtx.drawImage(state.img, 0, 0, targetW, targetH);

      const hiOut = document.createElement('canvas');
      const scaleRatio = targetW / previewSource.width;
      const wantVectors = (format === 'svg' || format === 'eps' || format === 'pdf') && state.halftoneEnabled;
      const vectors = processPipeline(hiSrc, hiOut, scaleRatio, wantVectors);

      // Si el usuario desmarcó "Descargar sin fondo", rellenar detrás con el color de lienzo
      if (!state.exportTransparent && state.canvasBg !== 'checker') {
        const bgCanvas = document.createElement('canvas');
        bgCanvas.width = targetW;
        bgCanvas.height = targetH;
        const bctx = bgCanvas.getContext('2d');
        bctx.fillStyle = state.canvasBg;
        bctx.fillRect(0, 0, targetW, targetH);
        bctx.drawImage(hiOut, 0, 0);
        const octx = hiOut.getContext('2d');
        octx.clearRect(0, 0, targetW, targetH);
        octx.drawImage(bgCanvas, 0, 0);
      }

      const baseName = `${state.fileName}_NGD_${state.widthCm}x${state.heightCm}cm`;

      if (format === 'png') {
        const blob = await canvasToPngWithDpi(hiOut, state.dpi);
        downloadBlob(blob, `${baseName}.png`);
      } else if (format === 'psd') {
        const blob = buildPsdBlob(hiOut, state.dpi);
        downloadBlob(blob, `${baseName}.psd`);
      } else if (format === 'svg') {
        const blob = await buildSvgBlob(hiOut, vectors, state.widthCm, state.heightCm);
        downloadBlob(blob, `${baseName}.svg`);
      } else if (format === 'eps') {
        const blob = buildEpsBlob(hiOut, vectors, state.widthCm, state.heightCm);
        downloadBlob(blob, `${baseName}.eps`);
      } else if (format === 'pdf') {
        const blob = buildPdfBlob(hiOut, vectors, state.widthCm, state.heightCm);
        downloadBlob(blob, `${baseName}.pdf`);
      }
    } catch (err) {
      alert('Error al exportar: ' + err.message);
    } finally {
      hideLoading();
    }
  }

  function showLoading(msg) {
    loadingText.textContent = msg;
    loadingOverlay.classList.remove('hidden');
  }
  function hideLoading() {
    loadingOverlay.classList.add('hidden');
  }

  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  // --- 1) PNG CON METADATA REAL DE 300 DPI (CHUNK pHYs) ---
  const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      t[n] = c >>> 0;
    }
    return t;
  })();

  function crc32(bytes) {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }

  async function canvasToPngWithDpi(canvas, dpi) {
    const rawBlob = await new Promise((res) => canvas.toBlob(res, 'image/png'));
    const buf = new Uint8Array(await rawBlob.arrayBuffer());
    const ppm = Math.round(dpi / 0.0254);

    // Chunk pHYs: 4 len + 4 type + 9 data + 4 crc = 21 bytes
    const phys = new Uint8Array(21);
    const dv = new DataView(phys.buffer);
    dv.setUint32(0, 9);
    phys.set([112, 72, 89, 115], 4); // "pHYs"
    dv.setUint32(8, ppm);
    dv.setUint32(12, ppm);
    phys[16] = 1; // metros
    dv.setUint32(17, crc32(phys.subarray(4, 17)));

    const out = new Uint8Array(buf.length + 21);
    out.set(buf.subarray(0, 33), 0); // Firma PNG + IHDR
    out.set(phys, 33);
    out.set(buf.subarray(33), 54);
    return new Blob([out], { type: 'image/png' });
  }

  // --- 2) GENERADOR BINARIO REAL DE ADOBE PHOTOSHOP (.PSD CON CAPA TRANSPARENTE Y DPI) ---
  function buildPsdBlob(canvas, dpi) {
    const w = canvas.width;
    const h = canvas.height;
    const pixels = canvas.getContext('2d').getImageData(0, 0, w, h).data;
    const planeSize = w * h;

    // Bloque de recursos de imagen: Resolución DPI + unidad en cm (ID 1005)
    const resSectionLen = 28; // '8BIM'(4) + 1005(2) + name(2) + size=16(4) + data(16)
    // Sección de capas: 1 capa transparente llamada "NGD"
    const layerInfoLen = 80 + 4 * planeSize;
    const layerMaskSectionLen = 4 + layerInfoLen + 4;
    const mergedDataLen = 2 + 4 * planeSize;

    const totalSize = 26 + 4 + (4 + resSectionLen) + (4 + layerMaskSectionLen) + mergedDataLen;
    const buffer = new ArrayBuffer(totalSize);
    const view = new DataView(buffer);
    const u8 = new Uint8Array(buffer);
    let pos = 0;

    const writeStr = (s) => { for (let i = 0; i < s.length; i++) u8[pos++] = s.charCodeAt(i); };
    const writeU16 = (v) => { view.setUint16(pos, v); pos += 2; };
    const writeI16 = (v) => { view.setInt16(pos, v); pos += 2; };
    const writeU32 = (v) => { view.setUint32(pos, v); pos += 4; };

    // Header (26 bytes)
    writeStr('8BPS');
    writeU16(1);
    pos += 6;
    writeU16(4); // RGBA
    writeU32(h);
    writeU32(w);
    writeU16(8);
    writeU16(3); // RGB

    // Color Mode Data (0)
    writeU32(0);

    // Image Resources (Resolución DPI en cm)
    writeU32(resSectionLen);
    writeStr('8BIM');
    writeU16(1005);
    writeU16(0);
    writeU32(16);
    writeU32(Math.round(dpi * 65536));
    writeU16(1); // px/inch
    writeU16(2); // cm
    writeU32(Math.round(dpi * 65536));
    writeU16(1);
    writeU16(2);

    // Layer and Mask Info
    writeU32(layerMaskSectionLen);
    writeU32(layerInfoLen);
    writeI16(-1); // -1 indica que el canal alfa fusionado es transparencia real

    // Rectángulo de la capa
    writeU32(0); writeU32(0); writeU32(h); writeU32(w);
    writeU16(4); // 4 canales
    const chIds = [-1, 0, 1, 2]; // A, R, G, B
    chIds.forEach((id) => {
      writeI16(id);
      writeU32(2 + planeSize);
    });
    writeStr('8BIM');
    writeStr('norm');
    u8[pos++] = 255; // Opacidad
    u8[pos++] = 0;   // Clipping
    u8[pos++] = 0;   // Flags
    u8[pos++] = 0;   // Padding
    writeU32(12);    // Extra data length
    writeU32(0);     // Layer mask len
    writeU32(0);     // Blending ranges len
    u8[pos++] = 3;   // Nombre Pascal "NGD" (4 bytes exactos)
    writeStr('NGD');

    // Planos de la capa: A, R, G, B
    const channelOffsets = [3, 0, 1, 2];
    for (const off of channelOffsets) {
      writeU16(0); // Sin compresión
      for (let i = 0; i < planeSize; i++) {
        u8[pos++] = pixels[i * 4 + off];
      }
    }

    // Global Layer Mask Info (0)
    writeU32(0);

    // Merged Image Data: R, G, B, A
    writeU16(0);
    for (const off of [0, 1, 2, 3]) {
      for (let i = 0; i < planeSize; i++) {
        u8[pos++] = pixels[i * 4 + off];
      }
    }

    return new Blob([buffer], { type: 'application/octet-stream' });
  }

  // --- 3) SVG EDITABLE EN CM REALES (VECTORIAL PARA SEMITONOS) ---
  async function buildSvgBlob(canvas, vectors, cmW, cmH) {
    const w = canvas.width;
    const h = canvas.height;
    let body = '';

    if (!state.exportTransparent && state.canvasBg !== 'checker') {
      body += `<rect width="${w}" height="${h}" fill="${state.canvasBg}"/>\n`;
    }

    if (vectors && vectors.length > 0) {
      body += '<g id="NGD_Semitono_Vectorial">\n';
      for (const d of vectors) {
        const x = d.x.toFixed(2);
        const y = d.y.toFixed(2);
        const r = d.r.toFixed(2);
        const deg = ((d.angleRad * 180) / Math.PI).toFixed(1);
        if (d.shape === 'circle') {
          body += `<circle cx="${x}" cy="${y}" r="${r}" fill="${d.color.hex}"/>\n`;
        } else if (d.shape === 'square') {
          body += `<rect x="${(d.x - d.r).toFixed(2)}" y="${(d.y - d.r).toFixed(2)}" width="${(d.r * 2).toFixed(2)}" height="${(d.r * 2).toFixed(2)}" transform="rotate(${deg} ${x} ${y})" fill="${d.color.hex}"/>\n`;
        } else if (d.shape === 'diamond') {
          const s = d.r * 1.2;
          const pts = `0,${(-s).toFixed(2)} ${s.toFixed(2)},0 0,${s.toFixed(2)} ${(-s).toFixed(2)},0`;
          body += `<polygon points="${pts}" transform="translate(${x} ${y}) rotate(${deg})" fill="${d.color.hex}"/>\n`;
        } else {
          const lw = (d.cellSize * 1.04).toFixed(2);
          const lh = (d.r * 1.3).toFixed(2);
          body += `<rect x="${(-d.cellSize * 0.52).toFixed(2)}" y="${(-d.r * 0.65).toFixed(2)}" width="${lw}" height="${lh}" transform="translate(${x} ${y}) rotate(${deg})" fill="${d.color.hex}"/>\n`;
        }
      }
      body += '</g>';
    } else {
      const dataUrl = canvas.toDataURL('image/png');
      body += `<image width="${w}" height="${h}" href="${dataUrl}"/>`;
    }

    const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${cmW}cm" height="${cmH}cm" viewBox="0 0 ${w} ${h}">
${body}
</svg>`;
    return new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
  }

  // --- 4) EPS EDITABLE (CORELDRAW / ILLUSTRATOR) ---
  function buildEpsBlob(canvas, vectors, cmW, cmH) {
    const ptW = (cmW * 72) / 2.54;
    const ptH = (cmH * 72) / 2.54;
    const w = canvas.width;
    const h = canvas.height;
    const sx = ptW / w;
    const sy = ptH / h;

    const lines = [
      '%!PS-Adobe-3.0 EPSF-3.0',
      `%%Creator: NGD - Naldo Grafic Design`,
      `%%BoundingBox: 0 0 ${Math.ceil(ptW)} ${Math.ceil(ptH)}`,
      `%%HiResBoundingBox: 0 0 ${ptW.toFixed(2)} ${ptH.toFixed(2)}`,
      '%%EndComments',
      'gsave',
    ];

    if (vectors && vectors.length > 0) {
      lines.push('/c { newpath 0 360 arc closepath fill } bind def');
      for (const d of vectors) {
        const px = (d.x * sx).toFixed(2);
        const py = (ptH - d.y * sy).toFixed(2);
        const pr = (d.r * sx).toFixed(2);
        const r = (d.color.r / 255).toFixed(3);
        const g = (d.color.g / 255).toFixed(3);
        const b = (d.color.b / 255).toFixed(3);
        lines.push(`${r} ${g} ${b} setrgbcolor ${px} ${py} ${pr} c`);
      }
    } else {
      // Incrustar imagen RGB limpia en PostScript (fondo blanco si es transparente en EPS estándar)
      const data = canvas.getContext('2d').getImageData(0, 0, w, h).data;
      lines.push(`0 0 translate ${ptW.toFixed(2)} ${ptH.toFixed(2)} scale`);
      lines.push(`/picstr ${w * 3} string def`);
      lines.push(`${w} ${h} 8 [${w} 0 0 -${h} 0 ${h}]`);
      lines.push('{ currentfile picstr readhexstring pop } false 3 colorimage');
      let hexRow = '';
      for (let i = 0; i < data.length; i += 4) {
        const a = data[i + 3] / 255;
        const r = Math.round(data[i] * a + 255 * (1 - a));
        const g = Math.round(data[i + 1] * a + 255 * (1 - a));
        const b = Math.round(data[i + 2] * a + 255 * (1 - a));
        hexRow += r.toString(16).padStart(2, '0') + g.toString(16).padStart(2, '0') + b.toString(16).padStart(2, '0');
        if (hexRow.length >= 78) {
          lines.push(hexRow);
          hexRow = '';
        }
      }
      if (hexRow) lines.push(hexRow);
    }

    lines.push('grestore', 'showpage', '%%EOF');
    return new Blob([lines.join('\n')], { type: 'application/postscript' });
  }

  // --- 5) PDF EDITABLE EN CM REALES (CON VECTOR O TRANSPARENCIA SMASK) ---
  function buildPdfBlob(canvas, vectors, cmW, cmH) {
    const ptW = Number(((cmW * 72) / 2.54).toFixed(2));
    const ptH = Number(((cmH * 72) / 2.54).toFixed(2));
    const w = canvas.width;
    const h = canvas.height;
    const enc = new TextEncoder();

    const parts = [];
    const offsets = [0];
    let byteLen = 0;

    function pushBytes(u8) {
      parts.push(u8);
      byteLen += u8.length;
    }
    function pushText(str) {
      pushBytes(enc.encode(str));
    }
    function startObj(id) {
      offsets[id] = byteLen;
      pushText(`${id} 0 obj\n`);
    }

    pushText('%PDF-1.4\n%\xFF\xFF\xFF\xFF\n');

    if (vectors && vectors.length > 0) {
      const sx = ptW / w;
      const sy = ptH / h;
      const k = 0.55228475;
      const cmds = [];
      for (const d of vectors) {
        const cx = d.x * sx;
        const cy = ptH - d.y * sy;
        const r = d.r * sx;
        const rk = r * k;
        cmds.push(`${(d.color.r / 255).toFixed(3)} ${(d.color.g / 255).toFixed(3)} ${(d.color.b / 255).toFixed(3)} rg`);
        cmds.push(
          `${(cx + r).toFixed(2)} ${cy.toFixed(2)} m ` +
          `${(cx + r).toFixed(2)} ${(cy + rk).toFixed(2)} ${(cx + rk).toFixed(2)} ${(cy + r).toFixed(2)} ${cx.toFixed(2)} ${(cy + r).toFixed(2)} c ` +
          `${(cx - rk).toFixed(2)} ${(cy + r).toFixed(2)} ${(cx - r).toFixed(2)} ${(cy + rk).toFixed(2)} ${(cx - r).toFixed(2)} ${cy.toFixed(2)} c ` +
          `${(cx - r).toFixed(2)} ${(cy - rk).toFixed(2)} ${(cx - rk).toFixed(2)} ${(cy - r).toFixed(2)} ${cx.toFixed(2)} ${(cy - r).toFixed(2)} c ` +
          `${(cx + rk).toFixed(2)} ${(cy - r).toFixed(2)} ${(cx + r).toFixed(2)} ${(cy - rk).toFixed(2)} ${(cx + r).toFixed(2)} ${cy.toFixed(2)} c f`
        );
      }
      const streamBytes = enc.encode(cmds.join('\n'));

      startObj(1); pushText('<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');
      startObj(2); pushText('<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n');
      startObj(3); pushText(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${ptW} ${ptH}] /Contents 4 0 R >>\nendobj\n`);
      startObj(4);
      pushText(`<< /Length ${streamBytes.length} >>\nstream\n`);
      pushBytes(streamBytes);
      pushText('\nendstream\nendobj\n');
    } else {
      // PDF con imagen RGB + Máscara Alfa (/SMask) para conservar transparencia real
      const pixels = canvas.getContext('2d').getImageData(0, 0, w, h).data;
      const rgb = new Uint8Array(w * h * 3);
      const alpha = new Uint8Array(w * h);
      for (let i = 0, j = 0, a = 0; i < pixels.length; i += 4) {
        rgb[j++] = pixels[i];
        rgb[j++] = pixels[i + 1];
        rgb[j++] = pixels[i + 2];
        alpha[a++] = pixels[i + 3];
      }
      const drawStream = enc.encode(`q ${ptW} 0 0 ${ptH} 0 0 cm /Im0 Do Q`);

      startObj(1); pushText('<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');
      startObj(2); pushText('<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n');
      startObj(3); pushText(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${ptW} ${ptH}] /Resources << /XObject << /Im0 5 0 R >> >> /Contents 4 0 R >>\nendobj\n`);
      startObj(4);
      pushText(`<< /Length ${drawStream.length} >>\nstream\n`);
      pushBytes(drawStream);
      pushText('\nendstream\nendobj\n');

      startObj(5);
      pushText(`<< /Type /XObject /Subtype /Image /Width ${w} /Height ${h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /SMask 6 0 R /Length ${rgb.length} >>\nstream\n`);
      pushBytes(rgb);
      pushText('\nendstream\nendobj\n');

      startObj(6);
      pushText(`<< /Type /XObject /Subtype /Image /Width ${w} /Height ${h} /ColorSpace /DeviceGray /BitsPerComponent 8 /Length ${alpha.length} >>\nstream\n`);
      pushBytes(alpha);
      pushText('\nendstream\nendobj\n');
    }

    const xrefPos = byteLen;
    pushText(`xref\n0 ${offsets.length}\n0000000000 65535 f \n`);
    for (let i = 1; i < offsets.length; i++) {
      pushText(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
    }
    pushText(`trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF`);
    return new Blob(parts, { type: 'application/pdf' });
  }
})();
