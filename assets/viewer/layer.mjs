import { createPdfViewer } from './app.mjs';

const template = `<div id="app">
    <div id="header">
        <input id="fileInput" type="file" accept="application/pdf" />
        <button id="sidebarToggle" title="Toggle sidebar" aria-label="Toggle sidebar" aria-expanded="false"><svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="2.5" width="12" height="11" rx="1.5"/><path d="M6.5 2.5v11"/></svg></button>
        <div id="pdfTopModes" class="pdf-glass">
            <button id="selectTool" title="Select and pan">Select</button>
            <button id="drawTool" title="Draw annotations">Draw</button>
            <button id="eraserTool" title="Erase strokes" aria-label="Erase strokes"><svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.5 2.5 14 7 8 13H4l-1.5-1.5L9.5 2.5z"/><path d="M6 13h8"/></svg></button>
            <button id="textTool" title="Free text">Text</button>
            <button id="signTool" title="Create/sign with your signature">Sign</button>
        </div>
        <div id="pdfBottomBar" class="pdf-glass">
            <button id="zoomOut" title="Zoom out">−</button>
            <span id="zoomLabel">125%</span>
            <button id="zoomIn" title="Zoom in">+</button>
            <span class="pdf-sep"></span>
            <button id="rotate" title="Rotate">⟳</button>
            <button id="spreadToggle" title="Two-page view" aria-label="Toggle two-page view" aria-pressed="false"><svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" aria-hidden="true"><rect x="1.5" y="2.5" width="5.6" height="11" rx="1"/><rect x="8.9" y="2.5" width="5.6" height="11" rx="1"/></svg></button>
            <button id="scrollToggle" title="Continuous scroll" aria-label="Toggle continuous scroll" aria-pressed="false"><svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="1.5" width="9" height="5.4" rx="1"/><rect x="3.5" y="9.1" width="9" height="5.4" rx="1"/></svg></button>
            <span class="pdf-sep"></span>
            <button id="previousPage" title="Previous page">‹</button>
            <span id="pagesContainer" title="Page"><span id="page">1</span><span class="pdf-page-sep">|</span><span id="pages">0</span></span>
            <button id="nextPage" title="Next page">›</button>
            <span class="pdf-sep"></span>
            <span id="status">Ready</span>
            <span id="fileInfo">No PDF loaded</span>
        </div>
        <button id="bookmark" title="Bookmark page" aria-label="Bookmark page"><svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="M6 3.5h12a1 1 0 0 1 1 1V21l-7-4.2L5 21V4.5a1 1 0 0 1 1-1z"/></svg></button>
        <button id="saveCopy" title="Save a copy" aria-label="Save a copy"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v11"/><path d="M7 9.5 12 14.5 17 9.5"/><path d="M5 19.5h14"/></svg></button>
        <div id="selectionPopover" class="selection-popover" hidden>
            <div class="selection-colors">
                <button data-color="yellow" data-hex="#ffd84d" style="--swatch:#ffd84d" aria-label="Highlight yellow">●</button>
                <button data-color="green" data-hex="#5edc9a" style="--swatch:#5edc9a" aria-label="Highlight green">●</button>
                <button data-color="blue" data-hex="#6cb8ff" style="--swatch:#6cb8ff" aria-label="Highlight blue">●</button>
                <button data-color="pink" data-hex="#ff8fc7" style="--swatch:#ff8fc7" aria-label="Highlight pink">●</button>
                <button data-color="red" data-hex="#ff5a4e" style="--swatch:#ff5a4e" aria-label="Highlight red">●</button>
            </div>
            <input id="popoverNote" type="text" placeholder="Note…" aria-label="Note for highlight" />
        </div>
        <div id="signDialog" class="signature-dialog" hidden>
            <h3>Create signature</h3>
            <canvas id="signatureCanvas" width="370" height="110"></canvas>
            <div class="signature-actions">
                <button id="clearSignature">Clear</button>
                <button id="cancelSignature">Cancel</button>
                <button id="saveSignature">Save</button>
            </div>
        </div>
    </div>
    <div id="main">
        <aside id="sidebar">
            <div id="sidebarTabs">
                <button data-tab="pages" class="active">Pages</button>
                <button data-tab="outline">Outline</button>
            </div>
            <div id="sidebarContent"></div>
        </aside>
        <div id="viewerContainer" class="viewer-container"><div id="viewer" class="pdfViewer"></div></div>
    </div>
    <div id="dropHint">Open a PDF — drop it anywhere</div>
</div>`;

export function mountPdfLayer(host, options = {}) {
    const session = options.session || 'session';
    const instances = new Map();
    const state = { current: null, dispose: null };
    if (!host.firstElementChild) {
        host.classList.add('flooty-pdf');
        host.innerHTML = '<link rel="stylesheet" href="/viewer/pdf_viewer.css" /><link rel="stylesheet" href="/viewer/viewer.css" /><div id="pdfLayerRoot"></div>';
    }
    const root = host.querySelector('#pdfLayerRoot');

    function activate(sessionId) {
        if (state.current === sessionId) return instances.get(sessionId);
        for (const [id, instance] of instances) {
            instance.section.hidden = id !== sessionId;
        }
        let instance = instances.get(sessionId);
        if (instance) {
            state.current = sessionId;
            if (instance.savedState) instance.api.restoreState(instance.savedState);
            return instance;
        }
        const section = document.createElement('section');
        section.dataset.session = sessionId;
        section.innerHTML = template;
        root.appendChild(section);
        const api = createPdfViewer(section, { sessionKey: sessionId, host: section });
        api.loadLast();
        instance = { section, api };
        instances.set(sessionId, instance);
        state.current = sessionId;
        return instance;
    }

    return {
        host,
        mount: activate,
        unmount: (sessionId = null) => {
            const active = state.current ? instances.get(state.current) : null;
            if (active) active.savedState = active.api.getState();
            if (sessionId === null) {
                state.current = null;
                instances.forEach(instance => { instance.section.hidden = true; });
                return;
			}
            const instance = instances.get(String(sessionId));
            if (instance) instance.section.hidden = true;
            if (state.current === String(sessionId)) state.current = null;
        },
        api: () => state.current ? instances.get(state.current)?.api || null : null,
        session: () => state.current,
        clear: (sessionId) => { instances.delete(sessionId); }
    };
}
