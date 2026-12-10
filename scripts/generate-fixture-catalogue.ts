import { writeFileSync } from 'node:fs';
import { renderCatalogueDoc } from '../tests/fixtures/catalogue-doc.js';

writeFileSync('docs/FIXTURE_CATALOGUE.md', renderCatalogueDoc());
console.log('Wrote docs/FIXTURE_CATALOGUE.md');
