import { launchBrowserWithExtension } from './helpers/extension-helper.js';
import { NUMBER_INPUT_ARMS, runNumberInputArm } from '../../scripts/archive-number-datalist-control.mjs';

test('observe exact real keyboard results across four isolated numeric-input controls', async () => {
    const { browser } = await launchBrowserWithExtension();
    try {
        const results = [];
        for (const arm of NUMBER_INPUT_ARMS) {
            const page = await browser.newPage();
            try { results.push(await runNumberInputArm(page, arm)); }
            finally { await page.close(); }
        }
        console.info('SYNTHETIC_NUMBER_INPUT_CONTROL', JSON.stringify({ browser: await browser.version(), results }));
        expect(results.map(row=>row.arm)).toEqual(NUMBER_INPUT_ARMS.map(row=>row.name));
        // The classification is an observation, not a product acceptance pass.
        // Lost focus or missing trusted keys are incomplete diagnostic evidence.
        expect(results.every(row=>!row.classification.startsWith('inconclusive'))).toBe(true);
    } finally { await browser.close(); }
},60000);
