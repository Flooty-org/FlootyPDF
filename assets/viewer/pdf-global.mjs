import * as pdfjsLib from './pdf.mjs';
if (typeof globalThis !== 'undefined') {
  globalThis.pdfjsLib = pdfjsLib;
}
export { pdfjsLib };
