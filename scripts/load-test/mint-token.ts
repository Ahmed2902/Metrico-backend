// Prints an access token for the load-test owner, valid for a day, so benchmark.mjs can call the API.
//   JWT_ACCESS_SECRET=... DATABASE_URL=... npx tsx scripts/load-test/mint-token.ts <userId> <storeId>
// Run it with the same JWT_* settings as the API under test.
import { issueAccessToken } from '../../src/modules/auth/auth.utils.js';

const [userId, storeId] = process.argv.slice(2);
if (!userId || !storeId) throw new Error('usage: mint-token.ts <userId> <storeId>');
process.stdout.write(await issueAccessToken(userId, [{ storeId, role: 'OWNER' }]));
