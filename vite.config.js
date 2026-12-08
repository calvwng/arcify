import { defineConfig } from 'vite';
import { createArcifyConfig } from './vite-plugins/vite-plugin-arcify-extension.js';

// Compile away the failure-only reader entirely in the ordinary package.
const groupingReceiptDiagnostic = process.env.ARCIFY_GROUPING_RECEIPT_DIAGNOSTIC === 'true';
export default defineConfig({ ...createArcifyConfig({ isDev: false, groupingReceiptDiagnostic }),
    define: { __ARCIFY_GROUPING_RECEIPT_DIAGNOSTIC__: groupingReceiptDiagnostic ? 'true' : 'false' }
});